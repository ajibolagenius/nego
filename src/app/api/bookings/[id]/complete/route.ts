import { NextRequest, NextResponse } from 'next/server'
import { notifyUser } from '@/lib/notifications'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'

export async function POST(
    _request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params
        const supabase = await createClient()

        const { data: { user }, error: authError } = await supabase.auth.getUser()

        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const { data: booking, error: fetchError } = await supabase
            .from('bookings')
            .select('id, talent_id, client_id, total_price, status, net_amount, platform_fee')
            .eq('id', id)
            .single()

        if (fetchError || !booking) {
            return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
        }

        if (booking.talent_id !== user.id) {
            return NextResponse.json(
                { error: 'You are not authorized to complete this booking' },
                { status: 403 }
            )
        }

        if (booking.status !== 'confirmed') {
            return NextResponse.json(
                { error: `Booking cannot be completed. Current status: ${booking.status}` },
                { status: 400 }
            )
        }

        const apiClient = createApiClient()

        // Prefer atomic Postgres RPC
        const { data: rpcData, error: rpcError } = await apiClient.rpc(
            'complete_booking_and_release_escrow',
            {
                p_booking_id: id,
                p_actor_id: user.id,
                p_is_admin: false,
                p_only_release_escrow: false,
            }
        )

        if (!rpcError && rpcData) {
            const settlement = (typeof rpcData === 'string' ? JSON.parse(rpcData) : rpcData) as {
                success?: boolean
                status?: number
                error?: string
                already_released?: boolean
                released_amount?: number
                platform_fee?: number
            }

            if (!settlement.success) {
                return NextResponse.json(
                    { error: settlement.error || 'Failed to complete booking' },
                    { status: settlement.status || 400 }
                )
            }

            try {
                await notifyUser({
                    userId: booking.client_id,
                    type: 'booking_completed',
                    title: 'Booking Completed! 🎉',
                    message: 'Your booking has been completed. Don\'t forget to leave a review!',
                    data: { booking_id: id },
                    url: `/dashboard/bookings/${id}`,
                })
            } catch (err) {
                console.error('[Booking Complete] Notification failed:', err)
            }

            return NextResponse.json({
                success: true,
                booking: { ...booking, status: 'completed' },
                releasedAmount: settlement.released_amount,
                platformFee: settlement.platform_fee,
                message: 'Booking completed successfully',
            })
        }

        if (
            rpcError &&
            rpcError.code !== '42883' &&
            !rpcError.message?.includes('complete_booking_and_release_escrow')
        ) {
            console.error('[Booking Complete] RPC error:', rpcError)
            return NextResponse.json({ error: 'Failed to complete booking' }, { status: 500 })
        }

        // Hardened atomic fallback: claim status = 'confirmed' -> 'completed'
        const platformFee = booking.platform_fee ?? Math.round(booking.total_price * 0.2)
        const netAmount = booking.net_amount ?? (booking.total_price - platformFee)

        const { data: updatedBooking, error: updateError } = await apiClient
            .from('bookings')
            .update({
                status: 'completed',
                platform_fee: platformFee,
                net_amount: netAmount,
                updated_at: new Date().toISOString(),
            })
            .eq('id', id)
            .eq('status', 'confirmed')
            .select()
            .maybeSingle()

        if (updateError) {
            console.error('[API] Error completing booking:', updateError)
            return NextResponse.json({ error: 'Failed to update booking' }, { status: 500 })
        }

        if (!updatedBooking) {
            return NextResponse.json(
                { error: 'Booking has already been completed or modified' },
                { status: 409 }
            )
        }

        // Check idempotency against existing booking payout transaction
        const { data: existingTransaction } = await apiClient
            .from('transactions')
            .select('id')
            .eq('reference_id', booking.id)
            .eq('type', 'booking')
            .eq('user_id', booking.talent_id)
            .maybeSingle()

        if (!existingTransaction) {
            const { data: clientWallet, error: clientWalletError } = await apiClient
                .from('wallets')
                .select('escrow_balance')
                .eq('user_id', booking.client_id)
                .single()

            if (
                clientWalletError ||
                !clientWallet ||
                (clientWallet.escrow_balance || 0) < booking.total_price
            ) {
                await apiClient
                    .from('bookings')
                    .update({ status: 'confirmed', updated_at: new Date().toISOString() })
                    .eq('id', id)
                    .eq('status', 'completed')

                return NextResponse.json(
                    { error: 'Insufficient escrow balance to complete booking' },
                    { status: 400 }
                )
            }

            const currentEscrow = clientWallet.escrow_balance || 0
            const { data: releasedWallet, error: releaseEscrowError } = await apiClient
                .from('wallets')
                .update({
                    escrow_balance: currentEscrow - booking.total_price,
                    updated_at: new Date().toISOString(),
                })
                .eq('user_id', booking.client_id)
                .eq('escrow_balance', currentEscrow)
                .select('user_id')
                .maybeSingle()

            if (releaseEscrowError || !releasedWallet) {
                await apiClient
                    .from('bookings')
                    .update({ status: 'confirmed', updated_at: new Date().toISOString() })
                    .eq('id', id)
                    .eq('status', 'completed')

                return NextResponse.json(
                    { error: 'Concurrent wallet update detected. Please retry.' },
                    { status: 409 }
                )
            }

            const { data: talentWallet } = await apiClient
                .from('wallets')
                .select('balance')
                .eq('user_id', booking.talent_id)
                .maybeSingle()

            if (!talentWallet) {
                const { error: createWalletError } = await apiClient
                    .from('wallets')
                    .insert({
                        user_id: booking.talent_id,
                        balance: netAmount,
                        escrow_balance: 0,
                    })

                if (createWalletError) {
                    await apiClient
                        .from('wallets')
                        .update({ escrow_balance: currentEscrow })
                        .eq('user_id', booking.client_id)
                    await apiClient
                        .from('bookings')
                        .update({ status: 'confirmed' })
                        .eq('id', id)

                    return NextResponse.json({ error: 'Failed to credit talent wallet' }, { status: 500 })
                }
            } else {
                const currentTalentBalance = talentWallet.balance || 0
                const { data: creditedWallet, error: addBalanceError } = await apiClient
                    .from('wallets')
                    .update({
                        balance: currentTalentBalance + netAmount,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('user_id', booking.talent_id)
                    .eq('balance', currentTalentBalance)
                    .select('user_id')
                    .maybeSingle()

                if (addBalanceError || !creditedWallet) {
                    await apiClient
                        .from('wallets')
                        .update({ escrow_balance: currentEscrow })
                        .eq('user_id', booking.client_id)
                    await apiClient
                        .from('bookings')
                        .update({ status: 'confirmed' })
                        .eq('id', id)

                    return NextResponse.json(
                        { error: 'Failed to credit talent wallet due to concurrent update' },
                        { status: 409 }
                    )
                }
            }

            const { error: transactionError } = await apiClient.from('transactions').insert({
                user_id: booking.talent_id,
                amount: netAmount,
                coins: netAmount,
                type: 'booking',
                status: 'completed',
                description: `Earnings from completed booking #${booking.id.slice(0, 8)}`,
                reference_id: booking.id,
            })

            if (transactionError) {
                console.error('[API] Error creating transaction record:', transactionError)
            }
        }

        try {
            await notifyUser({
                userId: booking.client_id,
                type: 'booking_completed',
                title: 'Booking Completed! 🎉',
                message: 'Your booking has been completed. Don\'t forget to leave a review!',
                data: { booking_id: id },
                url: `/dashboard/bookings/${id}`,
            })
        } catch (err) {
            console.error('[Booking Complete] Notification failed:', err)
        }

        return NextResponse.json({
            success: true,
            booking: updatedBooking,
            releasedAmount: netAmount,
            platformFee,
            message: 'Booking completed successfully',
        })
    } catch (error) {
        console.error('Error completing booking:', error)
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
}
