import { NextResponse } from 'next/server'
import { checkRateLimit, isAllowedProofUrl } from '@/lib/security'
import { createClient } from '@/lib/supabase/server'

const MIN_MANUAL_DEPOSIT_NGN = 100
const MAX_MANUAL_DEPOSIT_NGN = 50_000_000

export async function POST(request: Request) {
    try {
        const supabase = await createClient()
        const { data: { user } } = await supabase.auth.getUser()

        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const rateLimit = checkRateLimit(`manual-deposit:${user.id}`, 10, 60_000)
        if (!rateLimit.allowed) {
            return NextResponse.json(
                { error: 'Too many deposit requests. Please wait a minute.' },
                { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } }
            )
        }

        const body = (await request.json()) as {
            amount?: unknown
            proofUrl?: unknown
            reference?: unknown
        }

        const amount = typeof body.amount === 'number' ? body.amount : Number(body.amount)
        const proofUrl = typeof body.proofUrl === 'string' ? body.proofUrl.trim() : ''
        const reference =
            typeof body.reference === 'string' && body.reference.trim().length > 0
                ? body.reference.trim().slice(0, 120)
                : null

        if (!Number.isInteger(amount) || amount < MIN_MANUAL_DEPOSIT_NGN || amount > MAX_MANUAL_DEPOSIT_NGN) {
            return NextResponse.json(
                { error: `Amount must be a whole number between ₦${MIN_MANUAL_DEPOSIT_NGN} and ₦${MAX_MANUAL_DEPOSIT_NGN.toLocaleString()}` },
                { status: 400 }
            )
        }

        if (!proofUrl || !isAllowedProofUrl(proofUrl)) {
            return NextResponse.json(
                { error: 'Invalid proof of payment URL' },
                { status: 400 }
            )
        }

        const { data, error } = await supabase
            .from('deposit_requests')
            .insert({
                user_id: user.id,
                amount,
                proof_url: proofUrl,
                status: 'pending',
                reference,
            })
            .select()
            .single()

        if (error) {
            console.error('Error creating deposit request:', error)
            return NextResponse.json({ error: 'Failed to create deposit request' }, { status: 500 })
        }

        return NextResponse.json(data)
    } catch (error) {
        console.error('Manual payment error:', error)
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
}
