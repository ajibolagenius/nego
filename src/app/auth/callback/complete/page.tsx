'use client'

import { SpinnerGap } from '@phosphor-icons/react'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

type ResolvedRole = 'client' | 'talent' | 'admin'

function isValidResolvedRole(value: string | null): value is ResolvedRole {
    return value === 'client' || value === 'talent' || value === 'admin'
}

export default function AuthCallbackPage() {
    const router = useRouter()
    const [status, setStatus] = useState('Completing sign in...')
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        const handleCallback = async () => {
            try {
                const supabase = createClient()

                setStatus('Loading your profile...')

                // Get the current session (Supabase handles the code exchange automatically)
                const { data: { session }, error: sessionError } = await supabase.auth.getSession()

                if (sessionError) {
                    console.error('[Auth Callback] Session error:', sessionError)
                    throw new Error('Failed to retrieve session. Please try signing in again.')
                }

                if (!session?.user) {
                    router.push('/login?error=' + encodeURIComponent('No active session found. Please sign in again.'))
                    return
                }

                setStatus('Setting up your account...')

                const searchParams = new URLSearchParams(window.location.search)
                const roleApplied = searchParams.get('role_applied') === '1'
                const appliedRole = searchParams.get('role')

                const pendingRole = localStorage.getItem('pending_oauth_role')
                localStorage.removeItem('pending_oauth_role')
                document.cookie = 'pending_oauth_role=; Path=/; Max-Age=0; SameSite=Lax'

                let resolvedRole: ResolvedRole = 'client'

                if (roleApplied && isValidResolvedRole(appliedRole)) {
                    resolvedRole = appliedRole
                } else if (pendingRole) {
                    if (pendingRole !== 'client' && pendingRole !== 'talent') {
                        console.error('[Auth Callback] Invalid role:', pendingRole)
                        throw new Error('Invalid account type. Please try again.')
                    }

                    const response = await fetch('/api/auth/create-profile', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({
                            role: pendingRole,
                            source: 'oauth',
                        }),
                    })

                    const payload = (await response.json().catch(() => ({}))) as {
                        role?: string
                        error?: string
                    }

                    if (!response.ok) {
                        throw new Error(payload.error || 'Failed to configure your account type. Please try again.')
                    }

                    resolvedRole = isValidResolvedRole(payload.role ?? null) ? payload.role! : pendingRole
                } else {
                    setStatus('Loading your profile...')

                    const { data: existingProfile, error: profileError } = await supabase
                        .from('profiles')
                        .select('role')
                        .eq('id', session.user.id)
                        .maybeSingle()

                    if (profileError) {
                        console.error('[Auth Callback] Profile fetch error:', profileError)
                    }

                    if (!existingProfile) {
                        const response = await fetch('/api/auth/create-profile', {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                            },
                            body: JSON.stringify({
                                role: 'client',
                                source: 'oauth',
                            }),
                        })

                        const payload = (await response.json().catch(() => ({}))) as {
                            role?: string
                            error?: string
                        }

                        if (!response.ok) {
                            throw new Error(payload.error || 'Failed to set up your profile. Please try again.')
                        }

                        resolvedRole = isValidResolvedRole(payload.role ?? null) ? payload.role! : 'client'
                    } else if (isValidResolvedRole(existingProfile.role)) {
                        resolvedRole = existingProfile.role
                    }
                }

                setStatus('Redirecting...')

                if ('Notification' in window && Notification.permission === 'default') {
                    Notification.requestPermission().catch(() => {})
                }

                if (resolvedRole === 'admin') {
                    router.push('/admin')
                } else if (resolvedRole === 'talent') {
                    router.push('/dashboard/talent')
                } else {
                    router.push('/dashboard')
                }
                router.refresh()
            } catch (err) {
                console.error('[Auth Callback] Error:', err)
                const errorMessage = err instanceof Error ? err.message : 'Authentication failed. Please try again.'
                setError(errorMessage)

                setTimeout(() => {
                    router.push('/login?error=' + encodeURIComponent(errorMessage))
                }, 3000)
            }
        }

        const timer = setTimeout(handleCallback, 500)
        return () => clearTimeout(timer)
    }, [router])

    if (error) {
        return (
            <main className="min-h-screen bg-black flex items-center justify-center p-4">
                <div className="text-center animate-fade-in-up max-w-md">
                    <div className="w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-4">
                        <span className="text-red-400 text-2xl font-bold">!</span>
                    </div>
                    <h1 className="text-xl font-bold text-white mb-2">Authentication Failed</h1>
                    <p className="text-white/60 mb-2 leading-relaxed">{error}</p>
                    <p className="text-white/40 text-sm mb-6">Redirecting to login page...</p>
                    <button
                        onClick={() => router.push('/login')}
                        className="px-6 py-3 bg-[#df2531] text-white rounded-xl hover:bg-[#c41f2a] transition-colors font-medium"
                        aria-label="Go to login page"
                    >
                        Go to Login
                    </button>
                </div>
            </main>
        )
    }

    return (
        <main className="min-h-screen bg-black flex items-center justify-center p-4">
            <div className="text-center animate-fade-in-up">
                <SpinnerGap size={48} weight="duotone" className="text-[#df2531] animate-spin mx-auto mb-4" aria-label="Loading" />
                <h1 className="text-xl font-bold text-white mb-2">{status}</h1>
                <p className="text-white/60 text-sm">Please wait while we set up your account...</p>
            </div>
        </main>
    )
}
