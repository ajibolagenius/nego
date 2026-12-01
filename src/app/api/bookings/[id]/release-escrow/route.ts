import { NextRequest, NextResponse } from 'next/server'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'

/**
 * Utility endpoint to release escrow for a completed booking
 */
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

        const { data: profile } = await supabase
            .from('profiles')
            .select('role')
            .eq('id', user.id)
            .single()

        const isAdmin = profile?.role === 'admin'

        const { data: booking, error: fetchError } = await supabase
            .from('bookings')
            .select('id, talent_id, client_id, total_price, status, net_amount, platform_fee')
            .eq('id', id)
            .single()

        if (fetchError || !booking) {
            return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
        }

        if (!isAdmin && booking.talent_id !== user.id) {
            return NextResponse.json(
                { error: 'You are not authorized to release escrow for this booking' },
                { status: 403 }
            )
        }

        if (booking.status !== 'completed') {
            return NextResponse.json(
                { error: `Booking is not completed. Current status: ${booking.status}` },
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
                p_is_admin: isAdmin,
                p_only_release_escrow: true,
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
                    { error: settlement.error || 'Failed to release escrow' },
                    { status: settlement.status || 400 }
                )
            }

            if (settlement.already_released) {
                return NextResponse.json({
                    success: true,
                    message: 'Escrow has already been released for this booking',
                    alreadyReleased: true,
                })
            }

            return NextResponse.json({
                success: true,
                message: 'Escrow released successfully',
                releasedAmount: settlement.released_amount,
                platformFee: settlement.platform_fee || 0,
            })
        }

        if (
            rpcError &&
            rpcError.code !== '42883' &&
            !rpcError.message?.includes('complete_booking_and_release_escrow')
        ) {
            console.error('[Release Escrow] RPC error:', rpcError)
            return NextResponse.json({ error: 'Failed to release escrow' }, { status: 500 })
        }

        // Hardened fallback with optimistic locking
        const { data: existingTransaction } = await apiClient
            .from('transactions')
            .select('id')
            .eq('reference_id', booking.id)
            .eq('type', 'booking')
            .eq('user_id', booking.talent_id)
            .maybeSingle()

        if (existingTransaction) {
            return NextResponse.json({
                success: true,
                message: 'Escrow has already been released for this booking',
                alreadyReleased: true,
            })
        }

        const { data: clientWallet, error: clientWalletError } = await apiClient
            .from('wallets')
            .select('escrow_balance')
            .eq('user_id', booking.client_id)
            .single()

        if (clientWalletError || !clientWallet) {
            return NextResponse.json({ error: 'Client wallet not found' }, { status: 404 })
        }

        const currentEscrow = clientWallet.escrow_balance || 0
        if (currentEscrow < booking.total_price) {
            return NextResponse.json(
                { error: `Insufficient escrow balance. Expected: ${booking.total_price}, Available: ${currentEscrow}` },
                { status: 400 }
            )
        }

        const platformFee = booking.platform_fee ?? Math.round(booking.total_price * 0.2)
        const amountToTransfer = booking.net_amount ?? (booking.total_price - platformFee)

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
                    balance: amountToTransfer,
                    escrow_balance: 0,
                })

            if (createWalletError) {
                await apiClient
                    .from('wallets')
                    .update({ escrow_balance: currentEscrow })
                    .eq('user_id', booking.client_id)

                return NextResponse.json({ error: 'Failed to create talent wallet' }, { status: 500 })
            }
        } else {
            const currentTalentBalance = talentWallet.balance || 0
            const { data: creditedWallet, error: addBalanceError } = await apiClient
                .from('wallets')
                .update({
                    balance: currentTalentBalance + amountToTransfer,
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

                return NextResponse.json(
                    { error: 'Concurrent talent wallet update detected. Please retry.' },
                    { status: 409 }
                )
            }
        }

        const { error: transactionError } = await apiClient.from('transactions').insert({
            user_id: booking.talent_id,
            amount: amountToTransfer,
            coins: amountToTransfer,
            type: 'booking',
            status: 'completed',
            description: `Earnings from completed booking #${booking.id.slice(0, 8)}`,
            reference_id: booking.id,
        })

        if (transactionError) {
            console.error('[API] Error creating transaction record:', transactionError)
        }

        return NextResponse.json({
            success: true,
            message: 'Escrow released successfully',
            releasedAmount: amountToTransfer,
            platformFee,
        })
    } catch (error) {
        console.error('Error releasing escrow:', error)
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
}
