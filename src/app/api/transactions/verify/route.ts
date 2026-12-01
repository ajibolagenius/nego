import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/security'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'
import { processSuccessfulTransaction } from '@/services/paymentResponse'

const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY!
const REFERENCE_REGEX = /^[a-zA-Z0-9_-]{6,120}$/

/**
 * Verify payment status with Paystack and update transaction/wallet
 */
export async function POST(request: NextRequest) {
    try {
        const supabase = await createClient()
        const { data: { user }, error: authError } = await supabase.auth.getUser()

        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const rateLimit = checkRateLimit(`tx-verify:${user.id}`, 20, 60_000)
        if (!rateLimit.allowed) {
            return NextResponse.json(
                { error: 'Too many verification attempts. Please wait a minute.' },
                { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } }
            )
        }

        const body = (await request.json()) as { reference?: unknown }
        const reference = typeof body.reference === 'string' ? body.reference.trim() : ''

        if (!reference || !REFERENCE_REGEX.test(reference)) {
            return NextResponse.json({ error: 'Invalid payment reference' }, { status: 400 })
        }

        // Verify transaction exists and belongs to the caller BEFORE querying Paystack
        const apiClient = createApiClient()
        const { data: transaction, error: txFetchError } = await apiClient
            .from('transactions')
            .select('user_id')
            .eq('reference', reference)
            .maybeSingle()

        if (txFetchError || !transaction) {
            return NextResponse.json({ error: 'Transaction not found' }, { status: 404 })
        }

        if (transaction.user_id !== user.id) {
            console.error('[Verify Payment] Transaction ownership mismatch:', {
                expected: user.id,
                actual: transaction.user_id,
            })
            return NextResponse.json({ error: 'Unauthorized transaction verification' }, { status: 403 })
        }

        const paystackResponse = await fetch(
            `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
            {
                headers: {
                    Authorization: `Bearer ${PAYSTACK_SECRET}`,
                    'Content-Type': 'application/json',
                },
            }
        )

        if (!paystackResponse.ok) {
            const errorData = await paystackResponse.json().catch(() => ({}))
            console.error('[Verify Payment] Paystack API error:', errorData)
            return NextResponse.json({ error: 'Failed to verify payment with Paystack' }, { status: 500 })
        }

        const paystackData = (await paystackResponse.json()) as {
            status: boolean
            data?: {
                reference: string
                amount: number
                status: string
                customer?: unknown
            }
            message?: string
        }

        if (!paystackData.status || !paystackData.data || paystackData.data.status !== 'success') {
            return NextResponse.json(
                {
                    error: 'Payment not successful',
                    status: paystackData.data?.status || 'unknown',
                },
                { status: 400 }
            )
        }

        const { reference: verifiedReference, amount } = paystackData.data
        const amountInNaira = amount / 100

        const result = await processSuccessfulTransaction(verifiedReference, amountInNaira, 'paystack')

        if (result.status === 'failed') {
            return NextResponse.json(
                {
                    error: result.error,
                    details: result.message,
                },
                { status: 500 }
            )
        }

        return NextResponse.json({
            success: true,
            newBalance: result.newBalance,
        })
    } catch (error) {
        console.error('[Verify Payment] Error:', error)
        return NextResponse.json({ error: 'Processing failed' }, { status: 500 })
    }
}
