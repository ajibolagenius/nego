import { NextRequest, NextResponse } from 'next/server'
import {
    ensureUserProfileRole,
    parseGenderOption,
    parseSignupRole,
} from '@/lib/auth/ensure-profile-role'
import { createApiClient } from '@/lib/supabase/api'
import { createClient as createServerClient } from '@/lib/supabase/server'

export async function POST(request: NextRequest) {
    try {
        // Require an authenticated session. The profile is always created/updated for
        // the signed-in user — the userId is taken from the session, never the body.
        const sessionSupabase = await createServerClient()
        const { data: { user }, error: authError } = await sessionSupabase.auth.getUser()
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const body = (await request.json()) as Record<string, unknown>
        const role = parseSignupRole(body.role)

        if (!role) {
            return NextResponse.json(
                { error: 'Invalid role. Must be "client" or "talent"' },
                { status: 400 }
            )
        }

        const gender = parseGenderOption(body.gender)
        const result = await ensureUserProfileRole(createApiClient(), {
            user,
            requestedRole: role,
            displayName: typeof body.displayName === 'string' ? body.displayName : null,
            fullName: typeof body.fullName === 'string' ? body.fullName : null,
            username: typeof body.username === 'string' ? body.username : null,
            gender,
            allowAutoUsernameOnSlugConflict: body.source === 'oauth',
        })

        if (!result.ok) {
            return NextResponse.json({ error: result.error }, { status: result.status })
        }

        return NextResponse.json({
            success: true,
            role: result.role,
            existingAccountPreserved: result.existingAccountPreserved,
        })
    } catch (error) {
        console.error('[Create Profile API] Unexpected error:', error)
        return NextResponse.json(
            {
                error: 'Internal server error',
                details: error instanceof Error ? error.message : 'Unknown error',
            },
            { status: 500 }
        )
    }
}
