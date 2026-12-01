import { NextRequest, NextResponse } from 'next/server'
import {
    ensureUserProfileRole,
    OAUTH_ROLE_COOKIE,
    parseSignupRole,
} from '@/lib/auth/ensure-profile-role'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'

function redirectAndClearRoleCookie(destination: string): NextResponse {
    const response = NextResponse.redirect(destination)
    response.cookies.set(OAUTH_ROLE_COOKIE, '', {
        path: '/',
        maxAge: 0,
        sameSite: 'lax',
    })
    return response
}

export async function GET(request: NextRequest) {
    const requestUrl = new URL(request.url)
    const code = requestUrl.searchParams.get('code')
    const errorParam = requestUrl.searchParams.get('error')
    const errorDescription = requestUrl.searchParams.get('error_description')

    // Use NEXT_PUBLIC_APP_URL if available, otherwise use request origin
    // This ensures production URLs are used even if request comes from wrong origin
    const origin = process.env.NEXT_PUBLIC_APP_URL
        ? new URL(process.env.NEXT_PUBLIC_APP_URL).origin
        : requestUrl.origin

    console.log('[Auth Callback] Request origin:', requestUrl.origin)
    console.log('[Auth Callback] Using redirect origin:', origin)
    console.log('[Auth Callback] Code:', code ? 'present' : 'missing')
    console.log('[Auth Callback] Error:', errorParam || 'none')

    // Handle OAuth errors
    if (errorParam) {
        console.error('[Auth Callback] OAuth error:', errorParam, errorDescription)
        const errorMessage = errorDescription || errorParam === 'access_denied'
            ? 'Authentication was cancelled. Please try again.'
            : 'Authentication failed. Please try again.'
        return redirectAndClearRoleCookie(`${origin}/login?error=${encodeURIComponent(errorMessage)}`)
    }

    if (code) {
        try {
            const supabase = await createClient()
            const { data, error } = await supabase.auth.exchangeCodeForSession(code)

            if (error) {
                console.error('[Auth Callback] Session exchange error:', error)
                return redirectAndClearRoleCookie(
                    `${origin}/login?error=${encodeURIComponent('Failed to complete authentication. Please try again.')}`
                )
            }

            if (data?.session) {
                const pendingRole =
                    parseSignupRole(requestUrl.searchParams.get('role')) ??
                    parseSignupRole(request.cookies.get(OAUTH_ROLE_COOKIE)?.value)

                if (pendingRole && data.user) {
                    const result = await ensureUserProfileRole(createApiClient(), {
                        user: data.user,
                        requestedRole: pendingRole,
                        allowAutoUsernameOnSlugConflict: true,
                    })

                    if (result.ok) {
                        return redirectAndClearRoleCookie(
                            `${origin}/auth/callback/complete?role_applied=1&role=${encodeURIComponent(result.role)}`
                        )
                    }

                    console.error('[Auth Callback] Failed to apply OAuth role:', result.error)
                }

                // Fallback to complete page (which handles localStorage retry or existing login routing)
                return redirectAndClearRoleCookie(`${origin}/auth/callback/complete`)
            }

            // No session after exchange
            console.warn('[Auth Callback] No session after code exchange')
            return redirectAndClearRoleCookie(
                `${origin}/login?error=${encodeURIComponent('Authentication incomplete. Please try again.')}`
            )
        } catch (err) {
            console.error('[Auth Callback] Unexpected error:', err)
            return redirectAndClearRoleCookie(
                `${origin}/login?error=${encodeURIComponent('An unexpected error occurred. Please try again.')}`
            )
        }
    }

    // No code provided
    return redirectAndClearRoleCookie(
        `${origin}/login?error=${encodeURIComponent('Invalid authentication request. Please try again.')}`
    )
}
