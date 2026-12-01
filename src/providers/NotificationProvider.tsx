'use client'

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import type { Notification } from '@/types/database'

interface NotificationContextType {
    notifications: Notification[]
    unreadCount: number
    loading: boolean
    error: string | null
    markAsRead: (id: string) => Promise<void>
    markAllAsRead: () => Promise<void>
    refresh: () => Promise<void>
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined)

export function NotificationProvider({ children, userId }: { children: React.ReactNode; userId: string }) {
    const [notifications, setNotifications] = useState<Notification[]>([])
    const [unreadCount, setUnreadCount] = useState(0)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const supabase = createClient()
    const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null)

    const fetchNotifications = useCallback(async () => {
        try {
            const [listResult, unreadResult] = await Promise.all([
                supabase
                    .from('notifications')
                    .select('*')
                    .eq('user_id', userId)
                    .order('created_at', { ascending: false })
                    .limit(20),
                supabase
                    .from('notifications')
                    .select('id', { count: 'exact', head: true })
                    .eq('user_id', userId)
                    .eq('is_read', false),
            ])

            if (listResult.error) throw listResult.error

            if (listResult.data) {
                const rows = listResult.data as Notification[]
                setNotifications(rows)
                setUnreadCount(unreadResult.count ?? rows.filter((n) => !n.is_read).length)
            }
        } catch (err) {
            console.error('[NotificationProvider] Error fetching notifications:', err)
            setError('Failed to load notifications')
        } finally {
            setLoading(false)
        }
    }, [userId, supabase])

    useEffect(() => {
        if (!userId) return

        fetchNotifications()

        if (channelRef.current) {
            supabase.removeChannel(channelRef.current)
        }

        const channel = supabase
            .channel(`notifications-global:${userId}`)
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'notifications',
                    filter: `user_id=eq.${userId}`,
                },
                (payload) => {
                    const newNotification = payload.new as Notification
                    setNotifications((prev) => {
                        if (prev.some((n) => n.id === newNotification.id)) {
                            return prev
                        }
                        if (!newNotification.is_read) {
                            setUnreadCount((count) => count + 1)
                        }
                        return [newNotification, ...prev.slice(0, 19)]
                    })
                }
            )
            .on(
                'postgres_changes',
                {
                    event: 'UPDATE',
                    schema: 'public',
                    table: 'notifications',
                    filter: `user_id=eq.${userId}`,
                },
                (payload) => {
                    const updatedNotification = payload.new as Notification
                    setNotifications((prev) => {
                        const existing = prev.find((n) => n.id === updatedNotification.id)
                        if (existing && existing.is_read !== updatedNotification.is_read) {
                            setUnreadCount((count) =>
                                updatedNotification.is_read ? Math.max(0, count - 1) : count + 1
                            )
                        }
                        return prev.map((n) => (n.id === updatedNotification.id ? updatedNotification : n))
                    })
                }
            )
            .on(
                'postgres_changes',
                {
                    event: 'DELETE',
                    schema: 'public',
                    table: 'notifications',
                    filter: `user_id=eq.${userId}`,
                },
                (payload) => {
                    const deletedId = (payload.old as { id?: string }).id
                    if (!deletedId) return
                    setNotifications((prev) => {
                        const removed = prev.find((n) => n.id === deletedId)
                        if (removed && !removed.is_read) {
                            setUnreadCount((count) => Math.max(0, count - 1))
                        }
                        return prev.filter((n) => n.id !== deletedId)
                    })
                }
            )
            .subscribe()

        channelRef.current = channel

        return () => {
            if (channelRef.current) {
                supabase.removeChannel(channelRef.current)
            }
        }
    }, [userId, supabase, fetchNotifications])

    const markAsRead = async (id: string) => {
        try {
            const { error: updateError } = await supabase
                .from('notifications')
                .update({ is_read: true })
                .eq('id', id)
                .eq('user_id', userId)

            if (updateError) throw updateError

            setNotifications((prev) => {
                const target = prev.find((n) => n.id === id)
                if (target && !target.is_read) {
                    setUnreadCount((count) => Math.max(0, count - 1))
                }
                return prev.map((n) => (n.id === id ? { ...n, is_read: true } : n))
            })
        } catch (err) {
            console.error('[NotificationProvider] Error marking as read:', err)
        }
    }

    const markAllAsRead = async () => {
        if (unreadCount === 0 && notifications.every((n) => n.is_read)) return

        try {
            const { error: updateError } = await supabase
                .from('notifications')
                .update({ is_read: true })
                .eq('user_id', userId)
                .eq('is_read', false)

            if (updateError) throw updateError

            setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })))
            setUnreadCount(0)
        } catch (err) {
            console.error('[NotificationProvider] Error marking all as read:', err)
        }
    }

    const value = {
        notifications,
        unreadCount,
        loading,
        error,
        markAsRead,
        markAllAsRead,
        refresh: fetchNotifications,
    }

    return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>
}

export function useNotifications() {
    const context = useContext(NotificationContext)
    if (context === undefined) {
        throw new Error('useNotifications must be used within a NotificationProvider')
    }
    return context
}
