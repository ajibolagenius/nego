import { generateSlug, isValidUsername } from '@/lib/talent-url'
import type { SupabaseClient } from '@supabase/supabase-js'

export type SignupRole = 'client' | 'talent'
export type AccountRole = SignupRole | 'admin'
export type GenderOption = 'male' | 'female' | 'other'

export const OAUTH_ROLE_COOKIE = 'pending_oauth_role'
export const NEW_ACCOUNT_ROLE_WINDOW_MS = 10 * 60 * 1000

const USERNAME_TAKEN_CODE = '23505'
const VALID_GENDERS: ReadonlySet<string> = new Set(['male', 'female', 'other'])

export interface AuthUserInput {
    id: string
    email?: string | null
    created_at?: string | null
    user_metadata?: Record<string, unknown> | null
}

export interface EnsureUserProfileRoleParams {
    user: AuthUserInput
    requestedRole: SignupRole
    displayName?: string | null
    fullName?: string | null
    username?: string | null
    gender?: GenderOption | null
    allowAutoUsernameOnSlugConflict?: boolean
}

export type EnsureUserProfileRoleResult =
    | {
          ok: true
          role: AccountRole
          roleChanged: boolean
          existingAccountPreserved: boolean
      }
    | {
          ok: false
          status: number
          error: string
      }

interface ExistingProfileRow {
    id: string
    role: string
    display_name: string | null
    full_name: string | null
    username: string | null
    gender: string | null
    avatar_url: string | null
    email: string | null
}

function asNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
}

export function parseSignupRole(value: unknown): SignupRole | null {
    if (typeof value !== 'string') return null
    const normalized = value.trim().toLowerCase()
    if (normalized === 'client' || normalized === 'talent') {
        return normalized
    }
    return null
}

export function parseGenderOption(value: unknown): GenderOption | null {
    if (typeof value !== 'string') return null
    const normalized = value.trim().toLowerCase()
    if (VALID_GENDERS.has(normalized)) {
        return normalized as GenderOption
    }
    return null
}

export function buildFallbackTalentUsername(
    displayName: string | null | undefined,
    email: string | null | undefined,
    userId: string
): string {
    const emailLocalPart = email ? email.split('@')[0] ?? '' : ''
    const baseSource = asNonEmptyString(displayName) ?? asNonEmptyString(emailLocalPart) ?? 'talent'
    let baseSlug = generateSlug(baseSource)
    if (!baseSlug) {
        baseSlug = 'talent'
    }
    // Keep base <= 23 chars (no trailing hyphen) so base + '-' + 6-char suffix fits 30-char limit
    const trimmedBase = baseSlug.slice(0, 23).replace(/-+$/g, '') || 'talent'
    const cleanSuffix = userId.replace(/-/g, '').slice(0, 6).toLowerCase() || 'user01'
    return `${trimmedBase}-${cleanSuffix}`
}

async function ensureSupportingRows(supabase: SupabaseClient, userId: string): Promise<void> {
    const { data: existingWallet } = await supabase
        .from('wallets')
        .select('user_id')
        .eq('user_id', userId)
        .maybeSingle()

    if (!existingWallet) {
        const { error: walletError } = await supabase.from('wallets').insert({
            user_id: userId,
            balance: 0,
            escrow_balance: 0,
        })
        if (walletError) {
            console.error('[ensureUserProfileRole] Error creating wallet:', walletError)
        }
    }

    const { data: existingPrefs } = await supabase
        .from('notification_preferences')
        .select('user_id')
        .eq('user_id', userId)
        .maybeSingle()

    if (!existingPrefs) {
        const { error: prefsError } = await supabase.from('notification_preferences').insert({
            user_id: userId,
            in_app_enabled: true,
            push_enabled: true,
            email_enabled: true,
            chat_enabled: true,
        })
        if (prefsError) {
            console.error('[ensureUserProfileRole] Error creating notification preferences:', prefsError)
        }
    }
}

export async function ensureUserProfileRole(
    supabase: SupabaseClient,
    params: EnsureUserProfileRoleParams
): Promise<EnsureUserProfileRoleResult> {
    const {
        user,
        requestedRole,
        displayName,
        fullName,
        username,
        gender,
        allowAutoUsernameOnSlugConflict = false,
    } = params

    const normalizedUsername = typeof username === 'string' ? username.trim().toLowerCase() : ''
    if (requestedRole === 'talent' && normalizedUsername && !isValidUsername(normalizedUsername)) {
        return {
            ok: false,
            status: 400,
            error: 'Username must be 3-30 characters, using only lowercase letters, numbers, hyphens and underscores',
        }
    }

    const { data: existingProfileData, error: fetchError } = await supabase
        .from('profiles')
        .select('id, role, display_name, full_name, username, gender, avatar_url, email')
        .eq('id', user.id)
        .maybeSingle()

    if (fetchError) {
        console.error('[ensureUserProfileRole] Error fetching profile:', fetchError)
        return {
            ok: false,
            status: 500,
            error: 'Failed to load profile',
        }
    }

    const existingProfile = existingProfileData as ExistingProfileRow | null
    const meta = user.user_metadata ?? {}

    const createdAtMs = user.created_at ? Date.parse(user.created_at) : Number.NaN
    const isFreshAccount =
        !Number.isNaN(createdAtMs) && Date.now() - createdAtMs <= NEW_ACCOUNT_ROLE_WINDOW_MS

    const metaFullName = asNonEmptyString(meta.full_name) ?? asNonEmptyString(meta.name)
    const metaAvatar = asNonEmptyString(meta.avatar_url) ?? asNonEmptyString(meta.picture)

    const resolvedDisplayName =
        asNonEmptyString(displayName) ??
        asNonEmptyString(fullName) ??
        asNonEmptyString(existingProfile?.display_name) ??
        metaFullName ??
        'User'

    const resolvedFullName =
        asNonEmptyString(fullName) ??
        asNonEmptyString(displayName) ??
        asNonEmptyString(existingProfile?.full_name) ??
        metaFullName

    const resolvedGender = gender ?? parseGenderOption(existingProfile?.gender) ?? parseGenderOption(meta.gender)
    let finalUsername: string | null =
        requestedRole === 'talent'
            ? normalizedUsername || asNonEmptyString(existingProfile?.username)?.toLowerCase() || null
            : null

    if (existingProfile) {
        if (existingProfile.role === 'admin') {
            await ensureSupportingRows(supabase, user.id)
            return {
                ok: true,
                role: 'admin',
                roleChanged: false,
                existingAccountPreserved: true,
            }
        }

        if (!isFreshAccount && existingProfile.role !== requestedRole) {
            const preservedRole: AccountRole =
                existingProfile.role === 'talent' ? 'talent' : 'client'
            await ensureSupportingRows(supabase, user.id)
            return {
                ok: true,
                role: preservedRole,
                roleChanged: false,
                existingAccountPreserved: true,
            }
        }

        const nowIso = new Date().toISOString()
        const updatePayload = {
            role: requestedRole,
            display_name: resolvedDisplayName,
            full_name: resolvedFullName,
            avatar_url: existingProfile.avatar_url || metaAvatar,
            email: existingProfile.email || user.email || null,
            username: finalUsername,
            gender: resolvedGender,
            updated_at: nowIso,
        }

        const { error: updateError } = await supabase
            .from('profiles')
            .update(updatePayload)
            .eq('id', user.id)

        if (updateError) {
            if (updateError.code === USERNAME_TAKEN_CODE) {
                if (requestedRole === 'talent' && !normalizedUsername && allowAutoUsernameOnSlugConflict) {
                    finalUsername = buildFallbackTalentUsername(resolvedDisplayName, user.email, user.id)
                    const { error: retryError } = await supabase
                        .from('profiles')
                        .update({ ...updatePayload, username: finalUsername })
                        .eq('id', user.id)

                    if (retryError) {
                        console.error('[ensureUserProfileRole] Retry update failed:', retryError)
                        return {
                            ok: false,
                            status: 500,
                            error: 'Failed to assign talent account role',
                        }
                    }
                } else {
                    return {
                        ok: false,
                        status: 409,
                        error: 'That username is already taken',
                    }
                }
            } else {
                console.error('[ensureUserProfileRole] Error updating profile:', updateError)
                return {
                    ok: false,
                    status: 500,
                    error: 'Failed to update profile',
                }
            }
        }
    } else {
        const insertPayload = {
            id: user.id,
            role: requestedRole,
            display_name: resolvedDisplayName,
            full_name: resolvedFullName,
            username: finalUsername,
            gender: resolvedGender,
            avatar_url: metaAvatar,
            email: user.email || null,
            is_verified: false,
            status: 'offline',
            email_notifications_enabled: true,
            push_notifications_enabled: true,
        }

        const { error: insertError } = await supabase.from('profiles').insert(insertPayload)

        if (insertError) {
            if (insertError.code === USERNAME_TAKEN_CODE) {
                if (requestedRole === 'talent' && !normalizedUsername && allowAutoUsernameOnSlugConflict) {
                    finalUsername = buildFallbackTalentUsername(resolvedDisplayName, user.email, user.id)
                    const { error: retryError } = await supabase
                        .from('profiles')
                        .insert({ ...insertPayload, username: finalUsername })

                    if (retryError) {
                        console.error('[ensureUserProfileRole] Retry insert failed:', retryError)
                        return {
                            ok: false,
                            status: 500,
                            error: 'Failed to assign talent account role',
                        }
                    }
                } else {
                    return {
                        ok: false,
                        status: 409,
                        error: 'That username is already taken',
                    }
                }
            } else {
                console.error('[ensureUserProfileRole] Error creating profile:', insertError)
                return {
                    ok: false,
                    status: 500,
                    error: 'Failed to create profile',
                }
            }
        }
    }

    // Keep auth.users.user_metadata in sync with the enforced role
    try {
        const nextMeta: Record<string, unknown> = {
            ...meta,
            role: requestedRole,
        }
        if (finalUsername) {
            nextMeta.username = finalUsername
        }
        if (resolvedGender) {
            nextMeta.gender = resolvedGender
        }

        const { error: metaError } = await supabase.auth.admin.updateUserById(user.id, {
            user_metadata: nextMeta,
        })
        if (metaError) {
            console.warn('[ensureUserProfileRole] Failed to sync auth user_metadata:', metaError)
        }
    } catch (metaErr) {
        console.warn('[ensureUserProfileRole] Exception syncing auth user_metadata:', metaErr)
    }

    await ensureSupportingRows(supabase, user.id)

    return {
        ok: true,
        role: requestedRole,
        roleChanged: true,
        existingAccountPreserved: false,
    }
}
