import { NextResponse } from 'next/server'
import { createApiClient } from '@/lib/supabase/api'
import { createClient as createServerClient } from '@/lib/supabase/server'

interface DepositProfileRow {
    email: string | null
    full_name: string | null
    display_name: string | null
    username: string | null
    avatar_url: string | null
}

interface DepositRow {
    id: string
    user_id: string
    amount: number
    proof_url: string
    status: 'pending' | 'approved' | 'rejected'
    reference: string | null
    admin_notes: string | null
    created_at: string
    updated_at: string | null
    profiles: DepositProfileRow | DepositProfileRow[] | null
}

export async function GET() {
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

        const adminSupabase = createApiClient()

        const { data: deposits, error } = await adminSupabase
            .from('deposit_requests')
            .select(`
                *,
                profiles (
                    email,
                    full_name,
                    display_name,
                    username,
                    avatar_url
                )
            `)
            .order('created_at', { ascending: false })

        if (error) {
            console.error('[Admin Deposits GET] Query error:', error)
            return NextResponse.json({ error: 'Failed to fetch deposit requests' }, { status: 500 })
        }

        const authEmailMap = new Map<string, string>()
        let page = 1
        const perPage = 1000
        while (true) {
            const { data: authData, error: authListError } = await adminSupabase.auth.admin.listUsers({
                page,
                perPage,
            })
            if (authListError) {
                console.warn('[Admin Deposits GET] Failed to list auth users:', authListError.message)
                break
            }
            const users = authData?.users || []
            for (const authUser of users) {
                if (authUser.email) {
                    authEmailMap.set(authUser.id, authUser.email)
                }
            }
            if (users.length < perPage) break
            page += 1
        }

        const enrichedDeposits = ((deposits || []) as DepositRow[]).map((deposit) => {
            const rawProfile = Array.isArray(deposit.profiles)
                ? (deposit.profiles[0] ?? null)
                : deposit.profiles
            const fallbackEmail = authEmailMap.get(deposit.user_id) || null

            return {
                ...deposit,
                profiles: rawProfile
                    ? {
                        ...rawProfile,
                        email: rawProfile.email || fallbackEmail,
                    }
                    : fallbackEmail
                        ? {
                            email: fallbackEmail,
                            full_name: null,
                            display_name: null,
                            username: null,
                            avatar_url: null,
                        }
                        : null,
            }
        })

        return NextResponse.json({ deposits: enrichedDeposits })
    } catch (error) {
        console.error('[Admin Deposits GET] Unexpected error:', error)
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
}
