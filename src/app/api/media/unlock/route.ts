import { NextRequest, NextResponse } from 'next/server'
import { notifyUser } from '@/lib/notifications'
import { checkRateLimit } from '@/lib/security'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'

export async function POST(request: NextRequest) {
    try {

        const supabase = await createClient() // For user session/auth if needed
        const apiClient = createApiClient() // For wallet operations to bypass RLS

        const { data: { user }, error: authError } = await supabase.auth.getUser()

        if (authError || !user) {
            return NextResponse.json(
                { success: false, error: 'Unauthorized' },
                { status: 401 }
            )
        }

        const userId = user.id

        const rateLimit = checkRateLimit(`media-unlock:${userId}`, 30, 60_000)
        if (!rateLimit.allowed) {
            return NextResponse.json(
                { success: false, error: 'Too many requests. Please try again shortly.' },
                { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } }
            )
        }

        const body = await request.json()
        const { mediaId } = body

        // Validate input
        if (!mediaId) {
            return NextResponse.json(
                { success: false, error: 'Missing required field: mediaId is required' },
                { status: 400 }
            )
        }

        // Validate UUID
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        if (!uuidRegex.test(mediaId)) {
            return NextResponse.json(
                { success: false, error: 'Invalid ID format. mediaId must be a valid UUID' },
                { status: 400 }
            )
        }

        // Look up the media server-side. The price and the owner (who gets paid) are
        // authoritative from the database — never taken from the client. Trusting a
        // client-supplied price/talentId would let a user unlock premium content for
        // any amount (e.g. 1 coin) or redirect the payment to a wallet they control.
        const { data: media, error: mediaError } = await apiClient
            .from('media')
            .select('id, talent_id, url, unlock_price, is_premium')
            .eq('id', mediaId)
            .maybeSingle()

        if (mediaError || !media) {
            return NextResponse.json(
                { success: false, error: 'Content not found' },
                { status: 404 }
            )
        }

        if (!media.is_premium || !media.unlock_price || media.unlock_price <= 0) {
            return NextResponse.json(
                { success: false, error: 'This content is not available for unlock' },
                { status: 400 }
            )
        }

        const talentId = media.talent_id as string
        const unlockPrice = media.unlock_price as number

        // A user cannot unlock their own content — it would be a free self-transfer.
        if (talentId === userId) {
            return NextResponse.json(
                { success: false, error: "You can't unlock your own content" },
                { status: 400 }
            )
        }

        // Try database function first (most reliable).
        // Call via the user session client so the function can enforce p_user_id = auth.uid();
        // the function is SECURITY DEFINER and still bypasses RLS for the wallet updates.
        const { data: rpcData, error: rpcError } = await supabase.rpc('unlock_media', {
            p_user_id: userId,
            p_media_id: mediaId
        })

        // If RPC works, use its result
        if (!rpcError && rpcData) {
            if (!rpcData.success) {
                console.error('[Media Unlock] RPC error:', rpcData.error)

                // Create failure notification if insufficient balance
                if (rpcData.error?.includes('balance') || rpcData.error?.includes('insufficient')) {
                    try {
                        await notifyUser({
                            userId,
                            type: 'low_balance',
                            title: 'Insufficient Balance ⚠️',
                            message: `You don't have enough coins to unlock this content. ${rpcData.error}`,
                            data: {
                                media_id: mediaId,
                                unlock_price: unlockPrice,
                                error: rpcData.error,
                            },
                            url: '/dashboard/wallet',
                        })
                    } catch (notifError) {
                        console.error('[Media Unlock] Failed to create notification:', notifError)
                    }
                }

                return NextResponse.json(
                    { success: false, error: rpcData.error || 'Failed to unlock content' },
                    { status: 400 }
                )
            }

            // Create success notification
            try {
                await notifyUser({
                    userId,
                    type: 'media_unlocked',
                    title: 'Content Unlocked! 🔓',
                    message: `You successfully unlocked premium content. Your new balance is ${rpcData.new_balance?.toLocaleString() || 0} coins.`,
                    data: {
                        media_id: mediaId,
                        unlock_price: unlockPrice,
                        new_balance: rpcData.new_balance,
                    },
                    url: '/dashboard/notifications',
                })

                // Check for low balance warning (below 100 coins)
                if (rpcData.new_balance && rpcData.new_balance < 100) {
                    await notifyUser({
                        userId,
                        type: 'low_balance',
                        title: 'Low Balance Warning ⚠️',
                        message: `Your balance is low (${rpcData.new_balance.toLocaleString()} coins). Consider topping up to continue enjoying our services.`,
                        data: {
                            current_balance: rpcData.new_balance,
                            threshold: 100,
                        },
                        url: '/dashboard/wallet',
                    })
                }
            } catch (notifError) {
                console.error('[Media Unlock] Failed to create notifications:', notifError)
                // Don't fail the unlock if notification fails
            }

            return NextResponse.json({
                success: true,
                message: rpcData.message || 'Content unlocked successfully',
                newUserBalance: rpcData.new_balance,
                mediaUrl: media.url,
            })
        }

        // Log RPC error for debugging
        console.warn('[Media Unlock] RPC unlock_media not available, using fallback:', rpcError?.message)

        // Fallback: Direct operations using API client to bypass RLS
        const { data: userWallet, error: userError } = await apiClient
            .from('wallets')
            .select('balance')
            .eq('user_id', userId)
            .single()

        if (userError || !userWallet) {
            console.error('[Media Unlock] User wallet error:', userError)
            return NextResponse.json(
                { success: false, error: 'User wallet not found. Please contact support if this persists.' },
                { status: 404 }
            )
        }

        if (userWallet.balance < unlockPrice) {
            // Create low balance notification
            await notifyUser({
                userId,
                type: 'low_balance',
                title: 'Insufficient Balance ⚠️',
                message: `You don't have enough coins to unlock this content. You have ${userWallet.balance.toLocaleString()} coins but need ${unlockPrice.toLocaleString()} coins. Please top up your wallet.`,
                data: {
                    current_balance: userWallet.balance,
                    required_amount: unlockPrice,
                    shortfall: unlockPrice - userWallet.balance,
                },
                url: '/dashboard/wallet',
            })

            return NextResponse.json(
                { success: false, error: `Insufficient balance. You need ${unlockPrice} coins but only have ${userWallet.balance} coins.` },
                { status: 400 }
            )
        }

        // Get talent wallet
        const { data: talentWallet, error: talentError } = await apiClient
            .from('wallets')
            .select('balance')
            .eq('user_id', talentId)
            .single()

        if (talentError || !talentWallet) {
            console.error('[Media Unlock] Talent wallet error:', talentError)
            return NextResponse.json(
                { success: false, error: 'Talent wallet not found. Please contact support.' },
                { status: 404 }
            )
        }

        // Deduct from user using API client
        const { error: deductError } = await apiClient
            .from('wallets')
            .update({ balance: userWallet.balance - unlockPrice })
            .eq('user_id', userId)

        if (deductError) {
            console.error('[Media Unlock] Deduct error:', deductError)
            return NextResponse.json(
                { success: false, error: 'Failed to process unlock. Please try again or contact support.' },
                { status: 500 }
            )
        }

        // Add to talent using API client
        const { error: addError } = await apiClient
            .from('wallets')
            .update({ balance: talentWallet.balance + unlockPrice })
            .eq('user_id', talentId)

        if (addError) {
            // Rollback using API client
            await apiClient
                .from('wallets')
                .update({ balance: userWallet.balance })
                .eq('user_id', userId)

            console.error('[Media Unlock] Add to talent error:', addError)
            return NextResponse.json(
                { success: false, error: 'Failed to complete unlock. Your balance has been restored. Please try again.' },
                { status: 500 }
            )
        }

        // Create media unlock record in user_unlocks table
        try {
            await supabase.from('user_unlocks').insert({
                user_id: userId,
                media_id: mediaId
            })
        } catch (err) {
            console.warn('[Media Unlock] Failed to create unlock record (may already exist):', err)
            // Ignore duplicate key errors - content may already be unlocked
        }

        // Create transaction records using API client
        try {
            await apiClient.from('transactions').insert([
                {
                    user_id: userId,
                    amount: -unlockPrice,
                    coins: -unlockPrice,
                    type: 'premium_unlock',
                    status: 'completed',
                    reference_id: mediaId,
                    description: 'Unlocked premium content'
                },
                {
                    user_id: talentId,
                    amount: unlockPrice,
                    coins: unlockPrice,
                    type: 'premium_unlock',
                    status: 'completed',
                    reference_id: mediaId,
                    description: 'Content unlock payment'
                }
            ])
        } catch {
            // Ignore transaction record errors
        }

        const newBalance = userWallet.balance - unlockPrice

        await notifyUser({
            userId,
            type: 'media_unlocked',
            title: 'Content Unlocked! 🔓',
            message: `You successfully unlocked premium content for ${unlockPrice} coins. Your new balance is ${newBalance.toLocaleString()} coins.`,
            data: {
                media_id: mediaId,
                unlock_price: unlockPrice,
                new_balance: newBalance,
            },
            url: '/dashboard/notifications',
        })

        // Check for low balance warning (below 100 coins)
        if (newBalance < 100) {
            await notifyUser({
                userId,
                type: 'low_balance',
                title: 'Low Balance Warning ⚠️',
                message: `Your balance is low (${newBalance.toLocaleString()} coins). Consider topping up to continue enjoying our services.`,
                data: {
                    current_balance: newBalance,
                    threshold: 100,
                },
                url: '/dashboard/wallet',
            })
        }

        return NextResponse.json({
            success: true,
            message: 'Content unlocked successfully',
            newUserBalance: newBalance,
            mediaUrl: media.url,
        })

    } catch (error) {
        console.error('[Media Unlock] Unexpected error:', error)
        const errorMessage = process.env.NODE_ENV === 'development'
            ? (error instanceof Error ? error.message : 'Internal server error')
            : 'An unexpected error occurred. Please try again or contact support.'

        return NextResponse.json(
            { success: false, error: errorMessage },
            { status: 500 }
        )
    }
}

export const runtime = 'nodejs'
