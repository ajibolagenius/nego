import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getCoinPackageByIdFromDB } from '@/lib/coinPackages'
import { checkRateLimit } from '@/lib/security'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'

const SEGPAY_URL = process.env.SEGPAY_URL || 'https://secure.segpay.com/billing/poset'
const SEGPAY_PACKAGE_ID = process.env.SEGPAY_PACKAGE_ID
const NOWPAYMENTS_API_KEY = process.env.NOWPAYMENTS_API_KEY
const NOWPAYMENTS_API_URL = 'https://api.nowpayments.io/v1/invoice'
const VALID_PROVIDERS = new Set(['paystack', 'segpay', 'nowpayments'])

export async function POST(request: NextRequest) {
    try {
        const supabase = await createClient()
        const { data: { user }, error: authError } = await supabase.auth.getUser()

        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const rateLimit = checkRateLimit(`payment-create:${user.id}`, 15, 60_000)
        if (!rateLimit.allowed) {
            return NextResponse.json(
                { error: 'Too many payment attempts. Please wait a minute.' },
                { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } }
            )
        }

        const body = (await request.json()) as {
            packageId?: unknown
            provider?: unknown
            currency?: unknown
        }
        const packageId = typeof body.packageId === 'string' ? body.packageId.trim() : ''
        const provider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : ''
        const currency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : 'NGN'

        if (!packageId || !provider) {
            return NextResponse.json({ error: 'Missing packageId or provider' }, { status: 400 })
        }

        if (!VALID_PROVIDERS.has(provider)) {
            return NextResponse.json({ error: 'Invalid provider' }, { status: 400 })
        }

        const coinPackage = await getCoinPackageByIdFromDB(supabase, packageId)
        if (!coinPackage) {
            return NextResponse.json({ error: 'Invalid coin package' }, { status: 400 })
        }

        const reference = `${provider}_${crypto.randomUUID().replace(/-/g, '')}`
        const apiClient = createApiClient()

        const { error: dbError } = await apiClient
            .from('transactions')
            .insert({
                user_id: user.id,
                amount: coinPackage.price,
                coins: coinPackage.coins,
                reference,
                status: 'pending',
                type: 'purchase',
                description: `Purchase ${coinPackage.displayName}`,
                metadata: {
                    provider,
                    packageId,
                    currency,
                },
            })

        if (dbError) {
            console.error('[Payment Create] DB Error:', dbError)
            return NextResponse.json({ error: 'Failed to create transaction record' }, { status: 500 })
        }

        if (provider === 'paystack') {
            return NextResponse.json({
                status: 'success',
                reference,
                amount: coinPackage.price,
                provider: 'paystack',
            })
        } else if (provider === 'segpay') {
            const returnUrl = `${process.env.NEXT_PUBLIC_APP_URL}/dashboard/wallet?status=success&ref=${reference}`
            const cancelUrl = `${process.env.NEXT_PUBLIC_APP_URL}/dashboard/wallet?status=cancel&ref=${reference}`

            const params = new URLSearchParams({
                'x-eticketid': SEGPAY_PACKAGE_ID!,
                'x-amount': coinPackage.price.toString(),
                'x-currency': currency,
                'x-description': coinPackage.displayName,
                'x-biller-ref': reference,
                approved_url: returnUrl,
                declined_url: cancelUrl,
            })

            const paymentUrl = `${SEGPAY_URL}?${params.toString()}`

            return NextResponse.json({
                status: 'success',
                url: paymentUrl,
                reference,
                provider: 'segpay',
            })
        } else if (provider === 'nowpayments') {
            if (!NOWPAYMENTS_API_KEY) {
                return NextResponse.json({ error: 'NOWPayments not configured' }, { status: 500 })
            }

            const response = await fetch(NOWPAYMENTS_API_URL, {
                method: 'POST',
                headers: {
                    'x-api-key': NOWPAYMENTS_API_KEY,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    price_amount: coinPackage.price,
                    price_currency: 'ngn',
                    pay_currency: 'btc',
                    ipn_callback_url: `${process.env.NEXT_PUBLIC_APP_URL}/api/webhooks/nowpayments`,
                    order_id: reference,
                    order_description: coinPackage.displayName,
                    success_url: `${process.env.NEXT_PUBLIC_APP_URL}/dashboard/wallet?status=success&ref=${reference}`,
                    cancel_url: `${process.env.NEXT_PUBLIC_APP_URL}/dashboard/wallet?status=cancel`,
                }),
            })

            const data = await response.json()

            if (!response.ok) {
                console.error('[NOWPayments] Error creating invoice:', data)
                return NextResponse.json({ error: 'Failed to create crypto invoice' }, { status: 500 })
            }

            return NextResponse.json({
                status: 'success',
                url: data.invoice_url,
                reference,
                provider: 'nowpayments',
                data,
            })
        }

        return NextResponse.json({ error: 'Invalid provider' }, { status: 400 })
    } catch (error) {
        console.error('[Payment Create] Error:', error)
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 })
    }
}
