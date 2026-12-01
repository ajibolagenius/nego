'use client'

import { Bell, BellRinging, BellSlash, Check, X, SpinnerGap } from '@phosphor-icons/react'
import { useState, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { clearPushSyncCache, markPushSyncVerified, syncPushSubscription } from '@/lib/push/sync'
import { urlBase64ToUint8Array } from '@/lib/push/vapid'
import { createClient } from '@/lib/supabase/client'

interface PushNotificationManagerProps {
    userId: string
    presentation?: 'settings' | 'dashboard-modal'
}

type PermissionState = 'default' | 'granted' | 'denied' | 'unsupported'

export function PushNotificationManager({ userId, presentation = 'settings' }: PushNotificationManagerProps) {
    const [permission, setPermission] = useState<PermissionState>('default')
    const [isSubscribed, setIsSubscribed] = useState(false)
    const [loading, setLoading] = useState(false)
    const [testingPush, setTestingPush] = useState(false)
    const [testFeedback, setTestFeedback] = useState<{ ok: boolean; text: string } | null>(null)
    const [showPrompt, setShowPrompt] = useState(false)

    useEffect(() => {
        // Check if push notifications are supported
        if (!('Notification' in window) || !('serviceWorker' in navigator)) {
            setPermission('unsupported')
            return
        }

        setPermission(Notification.permission as PermissionState)

        // Check if already subscribed
        checkSubscription()
    }, [])

    // Auto-open centered prompt on dashboard when push is disabled
    useEffect(() => {
        if (presentation !== 'dashboard-modal') return
        if (permission === 'unsupported') return
        if (permission === 'granted' && isSubscribed) {
            setShowPrompt(false)
            return
        }
        setShowPrompt(true)
    }, [presentation, permission, isSubscribed])

    // Handle Escape key to close modal and body scroll lock
    useEffect(() => {
        if (!showPrompt) return

        // Prevent body scroll when modal is open
        document.body.style.overflow = 'hidden'

        const handleEscape = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !loading) {
                setShowPrompt(false)
            }
        }

        document.addEventListener('keydown', handleEscape)

        return () => {
            document.body.style.overflow = ''
            document.removeEventListener('keydown', handleEscape)
        }
    }, [showPrompt, loading])

    /**
     * Determine whether push is genuinely working, not just whether the browser
     * holds a subscription object.
     *
     * The previous implementation set `isSubscribed` from
     * `pushManager.getSubscription()` alone. A browser subscription the server
     * has no row for — or has a row for but with `push_enabled = false` —
     * delivers nothing, yet rendered the green "Notifications Enabled" panel.
     * That is why users reported notifications as silently broken: the app kept
     * telling them they were on.
     *
     * So: ask the browser, ask the server, and repair the difference.
     */
    const checkSubscription = async () => {
        try {
            const registration = await navigator.serviceWorker.ready
            const subscription = await registration.pushManager.getSubscription()

            if (!subscription) {
                clearPushSyncCache()
                setIsSubscribed(false)
                return
            }

            // Reuses the 12h localStorage cache & in-flight promise on dashboard,
            // while Settings forces a fresh check so users see true server status.
            const result = await syncPushSubscription({
                force: presentation === 'settings',
            })

            if (result.ok) {
                setIsSubscribed(true)
            } else if (result.reason === 'unauthenticated' || result.reason === 'error') {
                // Can't confirm server state (offline, or signed out). Fall back
                // to the browser's view rather than wrongly showing "off".
                setIsSubscribed(true)
            } else {
                clearPushSyncCache()
                setIsSubscribed(false)
            }
        } catch (error) {
            console.error('[PushNotificationManager] Error checking subscription:', error)
        }
    }

    const registerServiceWorker = async () => {
        try {
            const registration = await navigator.serviceWorker.register('/sw.js')
            console.log('[PushNotificationManager] Service Worker registered:', registration)
            return registration
        } catch (error) {
            console.error('[PushNotificationManager] Service Worker registration failed:', error)
            // Continue even if service worker fails - browser notifications will still work
            throw new Error('Service Worker registration failed. Browser notifications may still work.')
        }
    }

    const subscribeToNotifications = async () => {
        setLoading(true)
        try {
            // Request permission
            const result = await Notification.requestPermission()
            setPermission(result as PermissionState)

            if (result !== 'granted') {
                throw new Error('Notification permission was denied. Please enable notifications in your browser settings.')
            }

            // Register service worker (required for push notifications)
            const registration = await registerServiceWorker()
            const installingWorker = registration.installing
            if (installingWorker && installingWorker.state !== 'installed' && installingWorker.state !== 'activated') {
                await new Promise<void>((resolve) => {
                    const onStateChange = () => {
                        if (installingWorker.state === 'installed' || installingWorker.state === 'activated' || installingWorker.state === 'redundant') {
                            installingWorker.removeEventListener('statechange', onStateChange)
                            resolve()
                        }
                    }
                    installingWorker.addEventListener('statechange', onStateChange)
                })
            }

            const readyRegistration = await navigator.serviceWorker.ready

            // Get VAPID public key from server
            const vapidKeyResponse = await fetch('/api/push/vapid-key', { cache: 'no-store' })
            if (!vapidKeyResponse.ok) {
                if (vapidKeyResponse.status === 503) {
                    console.info('[PushNotificationManager] Push notifications are not configured. VAPID keys are optional.')
                    throw new Error('Push notifications are not configured. This is an optional feature.')
                }
                throw new Error('Failed to get VAPID key. Push notifications may not be configured.')
            }

            const { publicKey: vapidPublicKey } = await vapidKeyResponse.json()

            if (!vapidPublicKey) {
                throw new Error('VAPID public key not available')
            }

            // Subscribe to push notifications
            const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey)
            const subscription = await readyRegistration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: applicationServerKey as BufferSource,
            })

            // Save subscription to server
            const saveResponse = await fetch('/api/push/subscribe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subscription: subscription.toJSON() }),
            })

            if (!saveResponse.ok) {
                throw new Error('Failed to save push subscription')
            }

            markPushSyncVerified(userId, subscription.endpoint)
            setIsSubscribed(true)
            setShowPrompt(false)

            try {
                await readyRegistration.showNotification('Notifications Enabled! 🔔', {
                    body: 'You will now receive notifications from Nego',
                    icon: '/web-app-manifest-192x192.png',
                    badge: '/web-app-manifest-192x192.png',
                    tag: 'nego-notification-enabled',
                })
            } catch (notifError) {
                console.warn('[PushNotificationManager] Failed to show test notification:', notifError)
            }

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Failed to enable notifications'

            // Handle different error types appropriately
            if (errorMessage.includes('not configured') || errorMessage.includes('optional')) {
                // VAPID keys not configured - this is expected if push notifications aren't set up
                console.info('[PushNotificationManager] Push notifications are not configured. This is an optional feature.')
                setPermission('unsupported')
            } else if (errorMessage.includes('denied')) {
                // Permission denied is handled by the UI state
                console.warn('[PushNotificationManager] Notification permission denied')
                setPermission('denied')
            } else {
                // Other errors - log for debugging
                console.error('[PushNotificationManager] Subscription error:', error)
            }
        } finally {
            setLoading(false)
        }
    }

    const unsubscribe = async () => {
        setLoading(true)
        try {
            let endpoint: string | null = null

            try {
                const registration = await navigator.serviceWorker.ready
                const subscription = await registration.pushManager.getSubscription()

                if (subscription) {
                    endpoint = subscription.endpoint
                    await subscription.unsubscribe()
                }
            } catch (swError) {
                console.warn('[PushNotificationManager] Service Worker unsubscribe failed:', swError)
            }

            // Remove subscription from server
            if (endpoint) {
                try {
                    await fetch('/api/push/unsubscribe', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ endpoint }),
                    })
                } catch (error) {
                    console.warn('[PushNotificationManager] Failed to remove subscription from server:', error)
                }
            }

            clearPushSyncCache()
            setIsSubscribed(false)

            // Update database (non-blocking)
            try {
                const supabase = createClient()
                const { error } = await supabase
                    .from('notification_preferences')
                    .upsert({ user_id: userId, push_enabled: false }, { onConflict: 'user_id' })

                if (error) {
                    console.warn('[PushNotificationManager] Failed to update database preference:', error)
                }
            } catch (dbError) {
                console.warn('[PushNotificationManager] Database update failed:', dbError)
            }

        } catch (error) {
            console.error('[PushNotificationManager] Unsubscribe error:', error)
        } finally {
            setLoading(false)
        }
    }

    const sendTestPush = async () => {
        setTestingPush(true)
        setTestFeedback(null)
        try {
            const response = await fetch('/api/push/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    userId,
                    title: 'Test Notification 🔔',
                    body: 'Push notifications are working on this device!',
                    url: '/dashboard/settings',
                }),
            })
            const data = (await response.json().catch(() => ({}))) as {
                sent?: number
                error?: string
            }
            if (!response.ok || !data.sent) {
                throw new Error(data.error || 'No push notifications could be delivered')
            }
            setTestFeedback({ ok: true, text: 'Test push sent! Check your notifications.' })
        } catch (err) {
            setTestFeedback({
                ok: false,
                text: err instanceof Error ? err.message : 'Failed to send test push',
            })
        } finally {
            setTestingPush(false)
        }
    }

    // Send a local notification (for testing and immediate feedback)
    // Local notification function removed as unused

    if (permission === 'unsupported') {
        return null // Don't show anything if not supported
    }

    // Dashboard-only prompt mode: show centered modal only when disabled
    if (presentation === 'dashboard-modal') {
        if (permission === 'granted' && isSubscribed) {
            return null
        }

        return (
            <>
                {showPrompt && typeof window !== 'undefined' && createPortal(
                    <div
                        className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
                        onClick={() => !loading && setShowPrompt(false)}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape' && !loading) setShowPrompt(false)
                        }}
                        tabIndex={-1}
                    >
                        <div
                            className="bg-[#0a0a0f] rounded-2xl w-full max-w-sm border border-white/10 p-6 relative"
                            onClick={(e) => e.stopPropagation()}
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="dashboard-push-notification-modal-title"
                            aria-describedby="dashboard-push-notification-modal-description"
                        >
                            <button
                                onClick={() => setShowPrompt(false)}
                                disabled={loading}
                                className="absolute top-4 right-4 text-white/40 hover:text-white transition-colors disabled:opacity-50"
                                aria-label="Close notification prompt"
                            >
                                <X size={20} aria-hidden="true" />
                            </button>

                            <div className="text-center mb-6">
                                <div className="w-16 h-16 rounded-full bg-[#df2531]/20 flex items-center justify-center mx-auto mb-4">
                                    <BellRinging size={32} weight="fill" className="text-[#df2531]" aria-hidden="true" />
                                </div>
                                <h3 id="dashboard-push-notification-modal-title" className="text-xl font-bold text-white mb-2">Enable Push Notifications</h3>
                                <p id="dashboard-push-notification-modal-description" className="text-white/60 text-sm">
                                    Turn on push notifications to get instant booking, message, and gift updates.
                                </p>
                            </div>

                            <div className="flex items-center justify-between p-4 rounded-xl bg-white/5 border border-white/10 mb-4">
                                <div>
                                    <p className="text-white text-sm font-medium">Push Notifications</p>
                                    <p className="text-white/50 text-xs">
                                        This toggle is the same push-notification setting used on your Settings page.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={isSubscribed}
                                    aria-label="Toggle push notifications"
                                    onClick={() => {
                                        if (loading) return
                                        if (isSubscribed) {
                                            unsubscribe()
                                            return
                                        }
                                        subscribeToNotifications()
                                    }}
                                    disabled={loading || permission === 'denied'}
                                    className={`relative w-12 h-7 rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-[#df2531]/50 focus:ring-offset-2 focus:ring-offset-black ${isSubscribed ? 'bg-[#df2531]' : 'bg-white/20'} ${loading || permission === 'denied' ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                                >
                                    <div
                                        className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow-md transition-transform duration-300 ${isSubscribed ? 'left-6' : 'left-1'}`}
                                    />
                                </button>
                            </div>

                            {permission === 'denied' && (
                                <p className="text-xs text-red-400 mb-4">
                                    Notifications are blocked in your browser. Please allow notifications for this site in browser settings.
                                </p>
                            )}

                            <div className="flex gap-3">
                                <button
                                    type="button"
                                    onClick={() => setShowPrompt(false)}
                                    disabled={loading}
                                    className="flex-1 py-3 rounded-xl bg-white/10 text-white font-medium hover:bg-white/20 transition-colors disabled:opacity-50"
                                >
                                    Not Now
                                </button>
                                <button
                                    type="button"
                                    onClick={subscribeToNotifications}
                                    disabled={loading || permission === 'denied'}
                                    className="flex-1 py-3 rounded-xl bg-[#df2531] text-white font-medium hover:bg-[#c41f2a] transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                                >
                                    {loading ? (
                                        <>
                                            <SpinnerGap size={18} className="animate-spin" aria-hidden="true" />
                                            Enabling...
                                        </>
                                    ) : (
                                        'Enable'
                                    )}
                                </button>
                            </div>
                        </div>
                    </div>,
                    document.body
                )}
            </>
        )
    }

    if (permission === 'denied') {
        return (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/20" role="alert">
                <div className="flex items-center gap-3">
                    <BellSlash size={20} className="text-red-400" aria-hidden="true" />
                    <div>
                        <p className="text-red-400 text-sm font-medium">Notifications Blocked</p>
                        <p className="text-red-400/70 text-xs">
                            Notifications are blocked in your browser. To enable them, go to your browser settings and allow notifications for this site.
                        </p>
                    </div>
                </div>
            </div>
        )
    }

    if (isSubscribed) {
        return (
            <div className="p-4 rounded-xl bg-green-500/10 border border-green-500/20 space-y-3">
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <BellRinging size={20} weight="fill" className="text-green-400 shrink-0" />
                        <div>
                            <p className="text-green-400 text-sm font-medium">Notifications Enabled</p>
                            <p className="text-green-400/70 text-xs">
                                You&apos;ll receive updates about gifts, bookings & more
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={sendTestPush}
                            disabled={testingPush || loading}
                            className="px-3 py-1.5 rounded-lg bg-green-500/20 text-green-300 text-xs hover:bg-green-500/30 transition-colors disabled:opacity-50"
                        >
                            {testingPush ? 'Sending...' : 'Test Push'}
                        </button>
                        <button
                            type="button"
                            onClick={unsubscribe}
                            disabled={loading || testingPush}
                            className="px-3 py-1.5 rounded-lg bg-white/10 text-white/60 text-xs hover:bg-white/20 transition-colors disabled:opacity-50"
                        >
                            {loading ? 'Disabling...' : 'Disable'}
                        </button>
                    </div>
                </div>
                {testFeedback && (
                    <p className={`text-xs ${testFeedback.ok ? 'text-green-300' : 'text-red-400'}`}>
                        {testFeedback.text}
                    </p>
                )}
            </div>
        )
    }

    return (
        <>
            {/* Enable Prompt */}
            <button
                onClick={() => setShowPrompt(true)}
                className="w-full p-4 rounded-xl bg-[#df2531]/10 border border-[#df2531]/20 hover:bg-[#df2531]/20 transition-colors"
            >
                <div className="flex items-center gap-3">
                    <Bell size={20} className="text-[#df2531]" />
                    <div className="text-left flex-1">
                        <p className="text-white text-sm font-medium">Enable Push Notifications</p>
                        <p className="text-white/50 text-xs">
                            Get notified about gifts, bookings, and messages
                        </p>
                    </div>
                </div>
            </button>

            {/* Confirmation Modal */}
            {showPrompt && typeof window !== 'undefined' && createPortal(
                <div
                    className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
                    onClick={() => !loading && setShowPrompt(false)}
                    onKeyDown={(e) => {
                        if (e.key === 'Escape' && !loading) setShowPrompt(false)
                    }}
                    tabIndex={-1}
                >
                    <div
                        className="bg-[#0a0a0f] rounded-2xl w-full max-w-sm border border-white/10 p-6 relative"
                        onClick={(e) => e.stopPropagation()}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="push-notification-modal-title"
                        aria-describedby="push-notification-modal-description"
                    >
                        {/* Close Button */}
                        <button
                            onClick={() => setShowPrompt(false)}
                            disabled={loading}
                            className="absolute top-4 right-4 text-white/40 hover:text-white transition-colors disabled:opacity-50"
                            aria-label="Close notification prompt"
                        >
                            <X size={20} aria-hidden="true" />
                        </button>

                        <div className="text-center mb-6">
                            <div className="w-16 h-16 rounded-full bg-[#df2531]/20 flex items-center justify-center mx-auto mb-4">
                                <BellRinging size={32} weight="fill" className="text-[#df2531]" aria-hidden="true" />
                            </div>
                            <h3 id="push-notification-modal-title" className="text-xl font-bold text-white mb-2">Stay Updated</h3>
                            <p id="push-notification-modal-description" className="text-white/60 text-sm">
                                Enable browser notifications to get instant updates about gifts, booking requests, messages, and other important activities on Nego.
                            </p>
                        </div>

                        <div className="space-y-2 mb-6" role="list">
                            <div className="flex items-center gap-2 text-white/50 text-sm" role="listitem">
                                <Check size={16} className="text-green-400 shrink-0" aria-hidden="true" />
                                <span>New gift received</span>
                            </div>
                            <div className="flex items-center gap-2 text-white/50 text-sm" role="listitem">
                                <Check size={16} className="text-green-400 shrink-0" aria-hidden="true" />
                                <span>Booking requests & updates</span>
                            </div>
                            <div className="flex items-center gap-2 text-white/50 text-sm" role="listitem">
                                <Check size={16} className="text-green-400 shrink-0" aria-hidden="true" />
                                <span>New messages</span>
                            </div>
                        </div>

                        <div className="flex gap-3">
                            <button
                                type="button"
                                onClick={() => setShowPrompt(false)}
                                disabled={loading}
                                className="flex-1 py-3 rounded-xl bg-white/10 text-white font-medium hover:bg-white/20 transition-colors disabled:opacity-50"
                                aria-label="Not now, close prompt"
                            >
                                Not Now
                            </button>
                            <button
                                type="button"
                                onClick={subscribeToNotifications}
                                disabled={loading}
                                className="flex-1 py-3 rounded-xl bg-[#df2531] text-white font-medium hover:bg-[#c41f2a] transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                                aria-label="Enable push notifications"
                            >
                                {loading ? (
                                    <>
                                        <SpinnerGap size={18} className="animate-spin" aria-hidden="true" />
                                        <span className="sr-only">Enabling notifications...</span>
                                        Enabling...
                                    </>
                                ) : (
                                    'Enable'
                                )}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </>
    )
}

// Hook to trigger notifications from anywhere in the app
export function usePushNotification() {
    const sendNotification = useCallback((title: string, body: string, options?: NotificationOptions) => {
        if (typeof window === 'undefined') return
        if (!('Notification' in window)) return
        if (Notification.permission !== 'granted') return

        new Notification(title, {
            body,
            icon: '/web-app-manifest-192x192.png',
            ...options
        })
    }, [])

    return { sendNotification }
}
