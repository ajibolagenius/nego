import { NextRequest, NextResponse } from 'next/server'
import { logAdminAction, getClientIP, getUserAgent } from '@/lib/admin/audit-log'
import { validateAdmin, validateWithdrawalRequest, validateWalletBalance } from '@/lib/admin/validation'
import { notifyUser } from '@/lib/notifications'
import { createApiClient } from '@/lib/supabase/api'

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const adminCheck = await validateAdmin()
        if (!adminCheck.isValid || !adminCheck.userId) {
            return NextResponse.json(
                { error: adminCheck.error || 'Unauthorized' },
                { status: 401 }
            )
        }

        const { id: requestId } = await params
        const apiClient = createApiClient()

        // Prefer atomic Postgres RPC
        const { data: rpcData, error: rpcError } = await apiClient.rpc(
            'approve_withdrawal_request',
            {
                p_request_id: requestId,
                p_admin_id: adminCheck.userId,
            }
        )

        if (!rpcError && rpcData) {
            const result = (typeof rpcData === 'string' ? JSON.parse(rpcData) : rpcData) as {
                success?: boolean
                status?: number
                error?: string
                talent_id?: string
                amount?: number
                new_balance?: number
            }

            if (!result.success || !result.talent_id || typeof result.amount !== 'number') {
                return NextResponse.json(
                    { error: result.error || 'Failed to approve withdrawal' },
                    { status: result.status || 400 }
                )
            }

            await notifyUser({
                userId: result.talent_id,
                type: 'withdrawal_approved',
                title: 'Withdrawal Approved!',
                message: `Your withdrawal request for ${result.amount.toLocaleString()} coins has been approved.`,
                data: { withdrawal_id: requestId, amount: result.amount },
                url: '/dashboard/talent?tab=withdrawals',
            })

            await logAdminAction({
                admin_id: adminCheck.userId,
                action: 'approve_withdrawal',
                resource_type: 'withdrawal',
                resource_id: requestId,
                details: {
                    withdrawal_id: requestId,
                    talent_id: result.talent_id,
                    amount: result.amount,
                    new_balance: result.new_balance,
                },
                ip_address: getClientIP(request.headers),
                user_agent: getUserAgent(request.headers),
            })

            return NextResponse.json({
                success: true,
                message: 'Withdrawal approved successfully',
                newBalance: result.new_balance,
            })
        }

        if (
            rpcError &&
            rpcError.code !== '42883' &&
            !rpcError.message?.includes('approve_withdrawal_request')
        ) {
            console.error('[Approve Payout] RPC error:', rpcError)
            return NextResponse.json({ error: 'Failed to approve withdrawal' }, { status: 500 })
        }

        // Hardened optimistic-locking fallback
        const requestCheck = await validateWithdrawalRequest(requestId)
        if (!requestCheck.isValid || !requestCheck.request) {
            return NextResponse.json(
                { error: requestCheck.error || 'Withdrawal request not found' },
                { status: requestCheck.error?.includes('already') ? 409 : 404 }
            )
        }

        const withdrawalRequest = requestCheck.request
        const balanceCheck = await validateWalletBalance(
            withdrawalRequest.talent_id,
            withdrawalRequest.amount
        )

        if (!balanceCheck.isValid || typeof balanceCheck.currentBalance !== 'number') {
            return NextResponse.json(
                { error: balanceCheck.error || 'Insufficient balance' },
                { status: 400 }
            )
        }

        const currentBalance = balanceCheck.currentBalance
        const newBalance = currentBalance - withdrawalRequest.amount

        const { data: updatedWallet, error: walletError } = await apiClient
            .from('wallets')
            .update({ balance: newBalance, updated_at: new Date().toISOString() })
            .eq('user_id', withdrawalRequest.talent_id)
            .eq('balance', currentBalance)
            .select('user_id')
            .maybeSingle()

        if (walletError || !updatedWallet) {
            return NextResponse.json(
                { error: 'Failed to update wallet balance. The wallet may have been modified. Please refresh and try again.' },
                { status: 409 }
            )
        }

        const { data: claimedRequest, error: updateError } = await apiClient
            .from('withdrawal_requests')
            .update({
                status: 'approved',
                processed_at: new Date().toISOString(),
            })
            .eq('id', requestId)
            .eq('status', 'pending')
            .select('id')
            .maybeSingle()

        if (updateError || !claimedRequest) {
            await apiClient
                .from('wallets')
                .update({ balance: currentBalance, updated_at: new Date().toISOString() })
                .eq('user_id', withdrawalRequest.talent_id)

            return NextResponse.json(
                { error: updateError ? 'Failed to update withdrawal status' : 'Withdrawal request was already processed' },
                { status: updateError ? 500 : 409 }
            )
        }

        const { error: transactionError } = await apiClient
            .from('transactions')
            .insert({
                user_id: withdrawalRequest.talent_id,
                amount: 0,
                coins: -withdrawalRequest.amount,
                type: 'payout',
                status: 'completed',
                description: `Withdrawal payout - ${withdrawalRequest.amount.toLocaleString()} coins`,
                reference_id: requestId,
            })

        if (transactionError) {
            console.error('[Approve Payout] Error creating transaction record:', transactionError)
        }

        await notifyUser({
            userId: withdrawalRequest.talent_id,
            type: 'withdrawal_approved',
            title: 'Withdrawal Approved!',
            message: `Your withdrawal request for ${withdrawalRequest.amount.toLocaleString()} coins has been approved.`,
            data: { withdrawal_id: requestId, amount: withdrawalRequest.amount },
            url: '/dashboard/talent?tab=withdrawals',
        })

        await logAdminAction({
            admin_id: adminCheck.userId,
            action: 'approve_withdrawal',
            resource_type: 'withdrawal',
            resource_id: requestId,
            details: {
                withdrawal_id: requestId,
                talent_id: withdrawalRequest.talent_id,
                amount: withdrawalRequest.amount,
                new_balance: newBalance,
            },
            ip_address: getClientIP(request.headers),
            user_agent: getUserAgent(request.headers),
        })

        return NextResponse.json({
            success: true,
            message: 'Withdrawal approved successfully',
            newBalance,
        })
    } catch (error) {
        console.error('Error approving withdrawal:', error)
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
}
