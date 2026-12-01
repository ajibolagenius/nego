const RATE_LIMIT_MAX_ENTRIES = 2000

interface RateLimitBucket {
    count: number
    resetAt: number
}

const rateLimitStore = new Map<string, RateLimitBucket>()

export function timingSafeEqualString(a: string, b: string): boolean {
    const encoder = new TextEncoder()
    const aBytes = encoder.encode(a)
    const bBytes = encoder.encode(b)
    if (aBytes.length !== bBytes.length) {
        return false
    }
    let diff = 0
    for (let i = 0; i < aBytes.length; i++) {
        diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0)
    }
    return diff === 0
}

export function verifyBearerCronSecret(
    authHeader: string | null
): { ok: true } | { ok: false; status: number; error: string } {
    const cronSecret = process.env.CRON_SECRET?.trim()
    if (!cronSecret) {
        return { ok: false, status: 500, error: 'Server misconfiguration' }
    }
    const expected = `Bearer ${cronSecret}`
    if (!authHeader || !timingSafeEqualString(authHeader, expected)) {
        return { ok: false, status: 401, error: 'Unauthorized' }
    }
    return { ok: true }
}

export function verifyInternalNotificationSecret(headerSecret: string | null): boolean {
    const internalSecret = process.env.NOTIFICATION_DISPATCH_SECRET?.trim()
    if (!internalSecret || !headerSecret) {
        return false
    }
    return timingSafeEqualString(headerSecret, internalSecret)
}

export function escapeHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

export function sanitizeRelativePath(url: string | undefined, fallback: string): string {
    if (!url || typeof url !== 'string') {
        return fallback
    }
    const trimmed = url.trim()
    if (
        !trimmed.startsWith('/') ||
        trimmed.startsWith('//') ||
        trimmed.includes('\\') ||
        /[\x00-\x1f\x7f"'<>]/.test(trimmed)
    ) {
        return fallback
    }
    return trimmed
}

export function sanitizeHttpUrl(url: string): string | null {
    if (!url || typeof url !== 'string') {
        return null
    }
    const trimmed = url.trim()
    if (/[\s"'<>\x00-\x1f\x7f]/.test(trimmed)) {
        return null
    }
    try {
        const parsed = new URL(trimmed)
        const isLocalDev =
            parsed.protocol === 'http:' &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
        if (parsed.protocol !== 'https:' && !isLocalDev) {
            return null
        }
        return parsed.toString()
    } catch {
        return null
    }
}

function getConfiguredHost(rawEnvUrl: string | undefined): string | null {
    if (!rawEnvUrl) return null
    try {
        return new URL(rawEnvUrl.trim()).hostname.toLowerCase()
    } catch {
        return null
    }
}

function isDisallowedHostLiteral(hostname: string): boolean {
    if (
        !hostname ||
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal') ||
        hostname.startsWith('[') ||
        /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) ||
        /^(0x[0-9a-f]+|\d+)$/i.test(hostname)
    ) {
        return true
    }
    return false
}

export function isAllowedMediaHost(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl.trim())
        if (parsed.protocol !== 'https:') {
            return false
        }
        const host = parsed.hostname.toLowerCase()
        if (isDisallowedHostLiteral(host)) {
            return false
        }

        const r2Host = getConfiguredHost(process.env.NEXT_PUBLIC_R2_PUBLIC_URL)
        const supabaseHost = getConfiguredHost(process.env.NEXT_PUBLIC_SUPABASE_URL)

        if (r2Host && host === r2Host) return true
        if (supabaseHost && host === supabaseHost) return true

        if (
            host === 'negoempire.live' ||
            host.endsWith('.negoempire.live') ||
            host === 'negotivity.com' ||
            host.endsWith('.negotivity.com') ||
            host.endsWith('.supabase.co') ||
            host.endsWith('.r2.dev') ||
            host === 'lh3.googleusercontent.com' ||
            host === 'images.unsplash.com'
        ) {
            return true
        }

        return false
    } catch {
        return false
    }
}

export function isAllowedProofUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl.trim())
        if (parsed.protocol !== 'https:') {
            return false
        }
        const host = parsed.hostname.toLowerCase()
        if (isDisallowedHostLiteral(host)) {
            return false
        }

        const supabaseHost = getConfiguredHost(process.env.NEXT_PUBLIC_SUPABASE_URL)
        const r2Host = getConfiguredHost(process.env.NEXT_PUBLIC_R2_PUBLIC_URL)

        if (supabaseHost && host === supabaseHost) return true
        if (r2Host && host === r2Host) return true

        if (!supabaseHost && host.endsWith('.supabase.co')) return true
        if (!r2Host && (host === 'negoempire.live' || host.endsWith('.negoempire.live'))) return true

        return false
    } catch {
        return false
    }
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
    if (offset + length > bytes.length) return ''
    let out = ''
    for (let i = offset; i < offset + length; i++) {
        out += String.fromCharCode(bytes[i] ?? 0)
    }
    return out
}

export function detectAllowedMediaMagicBytes(bytes: Uint8Array, declaredMime: string): boolean {
    const mime = declaredMime.trim().toLowerCase()
    switch (mime) {
        case 'image/jpeg':
        case 'image/jpg':
            return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
        case 'image/png':
            return (
                bytes.length >= 8 &&
                bytes[0] === 0x89 &&
                bytes[1] === 0x50 &&
                bytes[2] === 0x4e &&
                bytes[3] === 0x47 &&
                bytes[4] === 0x0d &&
                bytes[5] === 0x0a &&
                bytes[6] === 0x1a &&
                bytes[7] === 0x0a
            )
        case 'image/gif': {
            const sig = asciiAt(bytes, 0, 6)
            return sig === 'GIF87a' || sig === 'GIF89a'
        }
        case 'image/webp':
            return asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WEBP'
        case 'image/avif': {
            if (bytes.length < 12 || asciiAt(bytes, 4, 4) !== 'ftyp') {
                return false
            }
            const brandWindow = asciiAt(bytes, 8, Math.min(16, bytes.length - 8))
            return (
                brandWindow.includes('avif') ||
                brandWindow.includes('avis') ||
                brandWindow.includes('mif1') ||
                brandWindow.includes('msf1')
            )
        }
        case 'video/mp4':
        case 'video/quicktime': {
            if (bytes.length < 8) return false
            const boxType = asciiAt(bytes, 4, 4)
            return (
                boxType === 'ftyp' ||
                boxType === 'moov' ||
                boxType === 'mdat' ||
                boxType === 'wide' ||
                boxType === 'free'
            )
        }
        case 'video/webm':
            return (
                bytes.length >= 4 &&
                bytes[0] === 0x1a &&
                bytes[1] === 0x45 &&
                bytes[2] === 0xdf &&
                bytes[3] === 0xa3
            )
        default:
            return false
    }
}

export function checkRateLimit(
    key: string,
    limit: number,
    windowMs: number
): { allowed: boolean; retryAfterSeconds: number } {
    const now = Date.now()
    if (rateLimitStore.size > RATE_LIMIT_MAX_ENTRIES) {
        for (const [entryKey, bucket] of rateLimitStore.entries()) {
            if (bucket.resetAt <= now) {
                rateLimitStore.delete(entryKey)
            }
        }
    }

    const existing = rateLimitStore.get(key)
    if (!existing || existing.resetAt <= now) {
        rateLimitStore.set(key, { count: 1, resetAt: now + windowMs })
        return { allowed: true, retryAfterSeconds: 0 }
    }

    if (existing.count >= limit) {
        const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000))
        return { allowed: false, retryAfterSeconds }
    }

    existing.count += 1
    return { allowed: true, retryAfterSeconds: 0 }
}
