import { NextResponse } from 'next/server'
import { logAdminAction, getClientIP, getUserAgent } from '@/lib/admin/audit-log'
import { notifyUser } from '@/lib/notifications'
import { createApiClient } from '@/lib/supabase/api'
import { createClient as createServerClient } from '@/lib/supabase/server'

export async function POST(request: Request) {
    try {
        const supabase = await createServerClient()

        const { data: { user } } = await supabase.auth.getUser()
        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const { data: profile } = await supabase
            .from('profiles')
            .select('role')
            .eq('id', user.id)
            .single()

        if (!profile || profile.role !== 'admin') {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }

        const body = (await request.json()) as { requestId?: unknown }
        const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : ''

        if (!requestId) {
            return NextResponse.json({ error: 'Request ID is required' }, { status: 400 })
        }

        const adminSupabase = createApiClient()

        // Prefer atomic Postgres RPC
        const { data: rpcData, error: rpcError } = await adminSupabase.rpc(
            'approve_deposit_request',
            {
                p_request_id: requestId,
                p_admin_id: user.id,
            }
        )

        if (!rpcError && rpcData) {
            const result = (typeof rpcData === 'string' ? JSON.parse(rpcData) : rpcData) as {
                success?: boolean
                status?: number
                error?: string
                user_id?: string
                amount?: number
                coins_added?: number
            }

            if (!result.success || !result.user_id || typeof result.coins_added !== 'number' || typeof result.amount !== 'number') {
                return NextResponse.json(
                    { error: result.error || 'Failed to approve deposit' },
                    { status: result.status || 400 }
                )
            }

            await notifyUser({
                userId: result.user_id,
                type: 'purchase_success',
                title: 'Deposit Approved ✅',
                message: `Your deposit of ₦${result.amount.toLocaleString()} has been approved. ${result.coins_added.toLocaleString()} coins added.`,
                data: {
                    request_id: requestId,
                    amount: result.coins_added,
                },
                url: '/dashboard/wallet',
            })

            await logAdminAction({
                admin_id: user.id,
                action: 'APPROVE_DEPOSIT',
                resource_type: 'deposit',
                resource_id: requestId,
                details: {
                    user_id: result.user_id,
                    amount_ngn: result.amount,
                    coins_added: result.coins_added,
                },
                ip_address: getClientIP(request.headers),
                user_agent: getUserAgent(request.headers),
            })

            return NextResponse.json({ success: true, coinsAdded: result.coins_added })
        }

        if (
            rpcError &&
            rpcError.code !== '42883' &&
            !rpcError.message?.includes('approve_deposit_request')
        ) {
            console.error('[Deposit Approve] RPC error:', rpcError)
            return NextResponse.json({ error: 'Failed to approve deposit' }, { status: 500 })
        }

        // Hardened atomic fallback: claim pending request before crediting wallet
        const { data: depositRequest, error: fetchError } = await adminSupabase
            .from('deposit_requests')
            .select('*')
            .eq('id', requestId)
            .single()

        if (fetchError || !depositRequest) {
            return NextResponse.json({ error: 'Deposit request not found' }, { status: 404 })
        }

        if (depositRequest.status !== 'pending') {
            return NextResponse.json({ error: 'Request is not pending' }, { status: 409 })
        }

        const coinsToAdd = Math.floor(depositRequest.amount / 10)
        if (!Number.isFinite(coinsToAdd) || coinsToAdd <= 0) {
            return NextResponse.json({ error: 'Invalid deposit amount' }, { status: 400 })
        }

        const { data: claimed, error: claimError } = await adminSupabase
            .from('deposit_requests')
            .update({
                status: 'approved',
                admin_notes: 'Approved by admin',
                updated_at: new Date().toISOString(),
            })
            .eq('id', requestId)
            .eq('status', 'pending')
            .select('id')
            .maybeSingle()

        if (claimError || !claimed) {
            return NextResponse.json(
                { error: claimError ? 'Failed to update request status' : 'Deposit request was already processed' },
                { status: claimError ? 500 : 409 }
            )
        }

        const { data: wallet } = await adminSupabase
            .from('wallets')
            .select('balance')
            .eq('user_id', depositRequest.user_id)
            .maybeSingle()

        const currentBalance = wallet?.balance || 0
        const newBalance = currentBalance + coinsToAdd

        if (!wallet) {
            const { error: insertWalletError } = await adminSupabase
                .from('wallets')
                .insert({
                    user_id: depositRequest.user_id,
                    balance: newBalance,
                    escrow_balance: 0,
                })

            if (insertWalletError) {
                await adminSupabase
                    .from('deposit_requests')
                    .update({ status: 'pending', updated_at: new Date().toISOString() })
                    .eq('id', requestId)
                return NextResponse.json({ error: 'Failed to credit wallet' }, { status: 500 })
            }
        } else {
            const { data: updatedWallet, error: walletError } = await adminSupabase
                .from('wallets')
                .update({
                    balance: newBalance,
                    updated_at: new Date().toISOString(),
                })
                .eq('user_id', depositRequest.user_id)
                .eq('balance', currentBalance)
                .select('user_id')
                .maybeSingle()

            if (walletError || !updatedWallet) {
                await adminSupabase
                    .from('deposit_requests')
                    .update({ status: 'pending', updated_at: new Date().toISOString() })
                    .eq('id', requestId)
                return NextResponse.json(
                    { error: 'Concurrent wallet update detected. Please retry.' },
                    { status: 409 }
                )
            }
        }

        const { error: transactionError } = await adminSupabase
            .from('transactions')
            .insert({
                user_id: depositRequest.user_id,
                amount: coinsToAdd,
                type: 'purchase',
                reference_id: requestId,
                description: `Manual Deposit: ${depositRequest.reference || 'Bank Transfer'}`,
                created_at: new Date().toISOString(),
                status: 'completed',
                coins: coinsToAdd,
                metadata: {
                    currency: 'NGN',
                    source: 'manual_deposit',
                    deposit_amount_ngn: depositRequest.amount,
                    approved_by: user.id,
                },
            })

        if (transactionError) {
            console.error('Error creating transaction:', transactionError)
        }

        await notifyUser({
            userId: depositRequest.user_id,
            type: 'purchase_success',
            title: 'Deposit Approved ✅',
            message: `Your deposit of ₦${depositRequest.amount.toLocaleString()} has been approved. ${coinsToAdd.toLocaleString()} coins added.`,
            data: {
                request_id: requestId,
                amount: coinsToAdd,
            },
            url: '/dashboard/wallet',
        })

        await logAdminAction({
            admin_id: user.id,
            action: 'APPROVE_DEPOSIT',
            resource_type: 'deposit',
            resource_id: requestId,
            details: {
                user_id: depositRequest.user_id,
                amount_ngn: depositRequest.amount,
                coins_added: coinsToAdd,
            },
            ip_address: getClientIP(request.headers),
            user_agent: getUserAgent(request.headers),
        })

        return NextResponse.json({ success: true, coinsAdded: coinsToAdd })
    } catch (error) {
        console.error('Admin approval error:', error)
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
}
