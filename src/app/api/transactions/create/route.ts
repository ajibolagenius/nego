import { NextRequest, NextResponse } from 'next/server'
import { getCoinPackageByIdFromDB } from '@/lib/coinPackages'
import { checkRateLimit } from '@/lib/security'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'

const REFERENCE_REGEX = /^[a-zA-Z0-9_-]{6,120}$/

export async function POST(request: NextRequest) {
    try {
        const supabase = await createClient()
        const { data: { user }, error: authError } = await supabase.auth.getUser()

        if (authError || !user) {
            return NextResponse.json(
                { success: false, error: 'Unauthorized. Please sign in to continue.' },
                { status: 401 }
            )
        }

        const rateLimit = checkRateLimit(`tx-create:${user.id}`, 15, 60_000)
        if (!rateLimit.allowed) {
            return NextResponse.json(
                { success: false, error: 'Too many requests. Please wait a minute.' },
                { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } }
            )
        }

        const body = (await request.json()) as { packageId?: unknown; reference?: unknown }
        const packageId = typeof body.packageId === 'string' ? body.packageId.trim() : ''
        const reference = typeof body.reference === 'string' ? body.reference.trim() : ''

        if (!packageId || !reference || !REFERENCE_REGEX.test(reference)) {
            return NextResponse.json(
                { success: false, error: 'Missing or invalid packageId/reference' },
                { status: 400 }
            )
        }

        const coinPackage = await getCoinPackageByIdFromDB(supabase, packageId)
        if (!coinPackage) {
            return NextResponse.json(
                { success: false, error: 'Invalid package selected. Please choose a valid coin package.' },
                { status: 400 }
            )
        }

        const apiClient = createApiClient()

        const { data: existing, error: checkError } = await apiClient
            .from('transactions')
            .select('id')
            .eq('reference', reference)
            .maybeSingle()

        if (checkError && checkError.code === '42703') {
            console.warn('[Create Transaction] Reference column not found in schema, will attempt to insert')
        } else if (checkError) {
            console.error('[Create Transaction] Error checking for duplicate:', checkError)
        } else if (existing) {
            return NextResponse.json(
                { success: false, error: 'This transaction has already been processed. Please contact support if you believe this is an error.' },
                { status: 400 }
            )
        }

        const { data: transaction, error: insertError } = await apiClient
            .from('transactions')
            .insert({
                user_id: user.id,
                reference,
                amount: coinPackage.price,
                coins: coinPackage.coins,
                type: 'purchase',
                status: 'pending',
                description: `Purchase ${coinPackage.displayName}`,
            })
            .select()
            .single()

        if (insertError) {
            console.error('[Create Transaction] Database error:', insertError)
            return NextResponse.json(
                {
                    success: false,
                    error: 'Failed to create transaction. Please try again or contact support.',
                },
                { status: 500 }
            )
        }

        return NextResponse.json({
            success: true,
            transaction,
            amount: coinPackage.priceInKobo,
        })
    } catch (error) {
        console.error('[Create Transaction] Unexpected error:', error)
        const errorMessage = process.env.NODE_ENV === 'development'
            ? (error instanceof Error ? error.message : 'Server error')
            : 'An unexpected error occurred. Please try again or contact support.'

        return NextResponse.json(
            {
                success: false,
                error: errorMessage,
            },
            { status: 500 }
        )
    }
}
