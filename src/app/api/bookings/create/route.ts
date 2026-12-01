import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/security'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface CreateBookingBody {
    talentId?: unknown
    serviceIds?: unknown
    scheduledAt?: unknown
    notes?: unknown
}

export async function POST(request: NextRequest) {
    try {
        const sessionSupabase = await createClient()
        const { data: { user }, error: authError } = await sessionSupabase.auth.getUser()

        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const rateLimit = checkRateLimit(`booking-create:${user.id}`, 15, 60_000)
        if (!rateLimit.allowed) {
            return NextResponse.json(
                { error: 'Too many booking attempts. Please wait a moment.' },
                { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } }
            )
        }

        const body = (await request.json()) as CreateBookingBody
        const talentId = typeof body.talentId === 'string' ? body.talentId.trim() : ''
        const rawServiceIds = Array.isArray(body.serviceIds) ? body.serviceIds : []
        const rawScheduledAt = typeof body.scheduledAt === 'string' ? body.scheduledAt.trim() : ''
        const rawNotes = typeof body.notes === 'string' ? body.notes.trim() : null

        if (!UUID_REGEX.test(talentId)) {
            return NextResponse.json({ error: 'Invalid talentId' }, { status: 400 })
        }

        if (talentId === user.id) {
            return NextResponse.json({ error: 'You cannot book yourself' }, { status: 400 })
        }

        const uniqueServiceIds = Array.from(
            new Set(
                rawServiceIds.filter(
                    (id): id is string => typeof id === 'string' && UUID_REGEX.test(id)
                )
            )
        )

        if (uniqueServiceIds.length === 0 || uniqueServiceIds.length !== rawServiceIds.length) {
            return NextResponse.json({ error: 'Invalid service selection' }, { status: 400 })
        }

        const parsedDate = new Date(rawScheduledAt)
        if (!rawScheduledAt || Number.isNaN(parsedDate.getTime())) {
            return NextResponse.json({ error: 'Invalid scheduled date and time' }, { status: 400 })
        }

        const normalizedNotes = rawNotes ? rawNotes.slice(0, 1000) : null
        const apiClient = createApiClient()

        // Prefer atomic Postgres RPC when available
        const { data: rpcData, error: rpcError } = await apiClient.rpc('create_booking_with_escrow', {
            p_client_id: user.id,
            p_talent_id: talentId,
            p_service_ids: uniqueServiceIds,
            p_scheduled_at: parsedDate.toISOString(),
            p_notes: normalizedNotes,
        })

        if (!rpcError && rpcData) {
            const rpcResult = (typeof rpcData === 'string' ? JSON.parse(rpcData) : rpcData) as {
                success?: boolean
                status?: number
                error?: string
                booking_id?: string
                total_price?: number
                new_balance?: number
            }

            if (!rpcResult.success) {
                return NextResponse.json(
                    { error: rpcResult.error || 'Failed to create booking' },
                    { status: rpcResult.status || 400 }
                )
            }

            return NextResponse.json({
                success: true,
                booking: {
                    id: rpcResult.booking_id,
                    total_price: rpcResult.total_price,
                },
                newBalance: rpcResult.new_balance,
            })
        }

        if (
            rpcError &&
            rpcError.code !== '42883' &&
            !rpcError.message?.includes('create_booking_with_escrow')
        ) {
            console.error('[Booking Create] RPC error:', rpcError)
            return NextResponse.json({ error: 'Failed to create booking' }, { status: 500 })
        }

        // Hardened server-side fallback: compute prices from DB and update wallet atomically
        const { data: talentProfile, error: talentError } = await apiClient
            .from('profiles')
            .select('id, role, display_name')
            .eq('id', talentId)
            .maybeSingle()

        if (talentError || !talentProfile || talentProfile.role !== 'talent') {
            return NextResponse.json({ error: 'Talent not found' }, { status: 404 })
        }

        const { data: menus, error: menuError } = await apiClient
            .from('talent_menus')
            .select('id, price, service_type:service_types(name)')
            .eq('talent_id', talentId)
            .eq('is_active', true)
            .in('id', uniqueServiceIds)

        if (menuError || !menus || menus.length !== uniqueServiceIds.length) {
            return NextResponse.json(
                { error: 'One or more selected services are invalid or inactive' },
                { status: 400 }
            )
        }

        const servicesSnapshot = menus.map((menu) => {
            const serviceType = Array.isArray(menu.service_type)
                ? menu.service_type[0]
                : menu.service_type
            return {
                service_id: menu.id,
                service_name: (serviceType as { name?: string } | null)?.name ?? null,
                price: menu.price,
            }
        })

        const totalPrice = menus.reduce((sum, menu) => sum + Number(menu.price || 0), 0)
        if (!Number.isFinite(totalPrice) || totalPrice <= 0) {
            return NextResponse.json({ error: 'Invalid service pricing' }, { status: 400 })
        }

        const { data: wallet, error: walletError } = await apiClient
            .from('wallets')
            .select('balance, escrow_balance')
            .eq('user_id', user.id)
            .single()

        if (walletError || !wallet) {
            return NextResponse.json({ error: 'Client wallet not found' }, { status: 404 })
        }

        const currentBalance = wallet.balance || 0
        const currentEscrow = wallet.escrow_balance || 0

        if (currentBalance < totalPrice) {
            return NextResponse.json(
                { error: `Insufficient balance. You need ${totalPrice} coins but have ${currentBalance} coins.` },
                { status: 400 }
            )
        }

        const newBalance = currentBalance - totalPrice
        const newEscrow = currentEscrow + totalPrice

        const { data: updatedWallet, error: deductError } = await apiClient
            .from('wallets')
            .update({
                balance: newBalance,
                escrow_balance: newEscrow,
                updated_at: new Date().toISOString(),
            })
            .eq('user_id', user.id)
            .eq('balance', currentBalance)
            .select('user_id')
            .maybeSingle()

        if (deductError || !updatedWallet) {
            return NextResponse.json(
                { error: 'Wallet balance changed concurrently. Please try again.' },
                { status: 409 }
            )
        }

        const { data: booking, error: bookingError } = await apiClient
            .from('bookings')
            .insert({
                client_id: user.id,
                talent_id: talentId,
                total_price: totalPrice,
                services_snapshot: servicesSnapshot,
                status: 'verification_pending',
                scheduled_at: parsedDate.toISOString(),
                notes: normalizedNotes,
            })
            .select('id, total_price')
            .single()

        if (bookingError || !booking) {
            await apiClient
                .from('wallets')
                .update({
                    balance: currentBalance,
                    escrow_balance: currentEscrow,
                    updated_at: new Date().toISOString(),
                })
                .eq('user_id', user.id)

            return NextResponse.json({ error: 'Failed to create booking' }, { status: 500 })
        }

        const { error: txError } = await apiClient.from('transactions').insert({
            user_id: user.id,
            amount: -totalPrice,
            coins: -totalPrice,
            type: 'booking',
            status: 'completed',
            reference_id: booking.id,
            description: `Booking with ${talentProfile.display_name || 'Talent'}`,
        })

        if (txError) {
            console.error('[Booking Create] Transaction log failed:', txError)
        }

        return NextResponse.json({
            success: true,
            booking,
            newBalance,
        })
    } catch (error) {
        console.error('[Booking Create] Unexpected error:', error)
        return NextResponse.json({ error: 'Failed to create booking' }, { status: 500 })
    }
}
