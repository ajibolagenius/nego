import { NextRequest, NextResponse } from 'next/server'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'

/**
 * POST /api/push/unsubscribe
 * Remove push subscription for a user and sync preferences when none remain
 */
export async function POST(request: NextRequest) {
    try {
        const supabase = await createClient()
        const { data: { user }, error: authError } = await supabase.auth.getUser()

        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const body = (await request.json()) as { endpoint?: unknown }
        const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : ''

        if (!endpoint) {
            return NextResponse.json({ error: 'Endpoint is required' }, { status: 400 })
        }

        const admin = createApiClient()

        const { error: deleteError } = await admin
            .from('push_subscriptions')
            .delete()
            .eq('user_id', user.id)
            .eq('endpoint', endpoint)

        if (deleteError) {
            throw deleteError
        }

        const { count: remainingCount } = await admin
            .from('push_subscriptions')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', user.id)

        if ((remainingCount ?? 0) === 0) {
            await admin
                .from('notification_preferences')
                .upsert(
                    { user_id: user.id, push_enabled: false, updated_at: new Date().toISOString() },
                    { onConflict: 'user_id' }
                )

            await admin
                .from('profiles')
                .update({ push_notifications_enabled: false })
                .eq('id', user.id)
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        console.error('[Push Unsubscribe] Error:', error)
        return NextResponse.json({ error: 'Failed to remove subscription' }, { status: 500 })
    }
}
