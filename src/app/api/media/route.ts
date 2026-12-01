import { NextRequest, NextResponse } from 'next/server'
import { createApiClient } from '@/lib/supabase/api'
import { createClient } from '@/lib/supabase/server'

export async function GET(request: NextRequest) {
    try {
        const apiClient = createApiClient()
        const sessionSupabase = await createClient()

        const { searchParams } = new URL(request.url)
        const talentId = searchParams.get('talentId')

        if (!talentId) {
            return NextResponse.json(
                { error: 'Missing talentId parameter' },
                { status: 400 }
            )
        }

        const { data: { user } } = await sessionSupabase.auth.getUser()

        // Fetch all media for the talent (excluding rejected)
        const { data: media, error } = await apiClient
            .from('media')
            .select('id, talent_id, url, type, is_premium, unlock_price, created_at')
            .eq('talent_id', talentId)
            .or('moderation_status.is.null,moderation_status.eq.approved,moderation_status.eq.pending')
            .order('created_at', { ascending: false })

        if (error) {
            console.error('Media fetch error:', error)
            return NextResponse.json(
                { error: 'Failed to fetch media' },
                { status: 500 }
            )
        }

        const items = media || []
        const premiumIds = items.filter((item) => item.is_premium).map((item) => item.id as string)

        let isPrivilegedViewer = Boolean(user && user.id === talentId)
        const unlockedIds = new Set<string>()

        if (user && premiumIds.length > 0 && !isPrivilegedViewer) {
            const [{ data: profile }, { data: unlocks }] = await Promise.all([
                apiClient
                    .from('profiles')
                    .select('role')
                    .eq('id', user.id)
                    .maybeSingle(),
                apiClient
                    .from('user_unlocks')
                    .select('media_id')
                    .eq('user_id', user.id)
                    .in('media_id', premiumIds),
            ])

            if (profile?.role === 'admin') {
                isPrivilegedViewer = true
            }
            for (const row of unlocks || []) {
                unlockedIds.add(row.media_id as string)
            }
        }

        const sanitizedMedia = items.map((item) => {
            const canView = !item.is_premium || isPrivilegedViewer || unlockedIds.has(item.id as string)
            return {
                ...item,
                url: canView ? item.url : '',
            }
        })

        return NextResponse.json(
            { media: sanitizedMedia },
            {
                headers: {
                    'Cache-Control': 'private, no-store',
                },
            }
        )
    } catch (error) {
        console.error('Media API error:', error)
        return NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        )
    }
}
