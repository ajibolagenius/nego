import { getVapidPrivateKey, getVapidPublicKey } from './vapid'

export interface PushNotificationPayload {
    title: string
    body: string
    icon?: string
    badge?: string
    tag?: string
    data?: Record<string, unknown>
    url?: string
    actions?: Array<{ action: string; title: string; icon?: string }>
}

export interface PushSubscription {
    endpoint: string
    keys: {
        p256dh: string
        auth: string
    }
}

const DEFAULT_PUSH_ICON = '/web-app-manifest-192x192.png'
const RECORD_SIZE = 4096
const textEncoder = new TextEncoder()

function toBufferSource(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy.buffer
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
    const out = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
        out.set(chunk, offset)
        offset += chunk.byteLength
    }
    return out
}

export function base64UrlEncode(bytes: Uint8Array): string {
    let binary = ''
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i] ?? 0)
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function base64UrlDecode(input: string): Uint8Array {
    const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/')
    const padding = '='.repeat((4 - (normalized.length % 4)) % 4)
    const raw = atob(normalized + padding)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) {
        bytes[i] = raw.charCodeAt(i)
    }
    return bytes
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    const key = await globalThis.crypto.subtle.importKey(
        'raw',
        toBufferSource(keyBytes),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    )
    const signature = await globalThis.crypto.subtle.sign('HMAC', key, toBufferSource(data))
    return new Uint8Array(signature)
}

export async function buildVapidAuthorizationHeader(
    endpoint: string,
    publicKeyBase64Url: string,
    privateKeyBase64Url: string,
    subject: string
): Promise<string> {
    const pubBytes = base64UrlDecode(publicKeyBase64Url)
    if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
        throw new Error('Invalid VAPID public key format')
    }

    const privBytes = base64UrlDecode(privateKeyBase64Url)
    if (privBytes.length !== 32) {
        throw new Error('Invalid VAPID private key format')
    }

    const formattedSubject =
        subject.startsWith('mailto:') || subject.startsWith('https://')
            ? subject
            : `mailto:${subject}`

    const aud = new URL(endpoint).origin
    const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60

    const headerB64 = base64UrlEncode(textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
    const payloadB64 = base64UrlEncode(
        textEncoder.encode(JSON.stringify({ aud, exp, sub: formattedSubject }))
    )
    const signingInput = `${headerB64}.${payloadB64}`

    const signingKey = await globalThis.crypto.subtle.importKey(
        'jwk',
        {
            kty: 'EC',
            crv: 'P-256',
            x: base64UrlEncode(pubBytes.slice(1, 33)),
            y: base64UrlEncode(pubBytes.slice(33, 65)),
            d: base64UrlEncode(privBytes),
            ext: true,
        },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign']
    )

    const signature = new Uint8Array(
        await globalThis.crypto.subtle.sign(
            { name: 'ECDSA', hash: 'SHA-256' },
            signingKey,
            toBufferSource(textEncoder.encode(signingInput))
        )
    )

    const jwt = `${signingInput}.${base64UrlEncode(signature)}`
    return `vapid t=${jwt}, k=${publicKeyBase64Url}`
}

export async function encryptWebPushPayload(
    plaintext: Uint8Array,
    uaPublicKeyBase64Url: string,
    authSecretBase64Url: string
): Promise<Uint8Array> {
    const uaPublicBytes = base64UrlDecode(uaPublicKeyBase64Url)
    if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04) {
        throw new Error('Invalid subscription p256dh key')
    }

    const authSecretBytes = base64UrlDecode(authSecretBase64Url)
    if (authSecretBytes.length !== 16) {
        throw new Error('Invalid subscription auth secret')
    }

    const ephemeralKeyPair = await globalThis.crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveBits']
    )

    const asPublicBytes = new Uint8Array(
        await globalThis.crypto.subtle.exportKey('raw', ephemeralKeyPair.publicKey)
    )

    const uaKey = await globalThis.crypto.subtle.importKey(
        'raw',
        toBufferSource(uaPublicBytes),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        []
    )

    const ecdhSecret = new Uint8Array(
        await globalThis.crypto.subtle.deriveBits(
            { name: 'ECDH', public: uaKey },
            ephemeralKeyPair.privateKey,
            256
        )
    )

    // RFC 8291 key derivation (aes128gcm)
    const prkKey = await hmacSha256(authSecretBytes, ecdhSecret)
    const keyInfo = concatBytes(
        textEncoder.encode('WebPush: info\0'),
        uaPublicBytes,
        asPublicBytes,
        new Uint8Array([0x01])
    )
    const ikm = await hmacSha256(prkKey, keyInfo)

    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16))
    const prk = await hmacSha256(salt, ikm)

    const cek = (
        await hmacSha256(
            prk,
            concatBytes(textEncoder.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([0x01]))
        )
    ).slice(0, 16)

    const nonce = (
        await hmacSha256(
            prk,
            concatBytes(textEncoder.encode('Content-Encoding: nonce\0'), new Uint8Array([0x01]))
        )
    ).slice(0, 12)

    const paddedPlaintext = concatBytes(plaintext, new Uint8Array([0x02]))
    const aesKey = await globalThis.crypto.subtle.importKey(
        'raw',
        toBufferSource(cek),
        { name: 'AES-GCM' },
        false,
        ['encrypt']
    )

    const ciphertext = new Uint8Array(
        await globalThis.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: toBufferSource(nonce), tagLength: 128 },
            aesKey,
            toBufferSource(paddedPlaintext)
        )
    )

    // RFC 8188 header: salt(16) || rs(4, BE) || idlen(1) || keyid(65)
    const header = new Uint8Array(16 + 4 + 1 + asPublicBytes.length)
    header.set(salt, 0)
    const view = new DataView(header.buffer)
    view.setUint32(16, RECORD_SIZE, false)
    header[20] = asPublicBytes.length
    header.set(asPublicBytes, 21)

    return concatBytes(header, ciphertext)
}

/**
 * Send a push notification to a subscription using Web Crypto + fetch
 * (works on Cloudflare Workers, Edge runtimes, and Node.js).
 */
export async function sendPushNotification(
    subscription: PushSubscription,
    payload: PushNotificationPayload
): Promise<void> {
    if (typeof window !== 'undefined') {
        throw new Error('sendPushNotification can only be used server-side')
    }

    const vapidPublicKey = getVapidPublicKey()
    const vapidPrivateKey = getVapidPrivateKey()
    const vapidSubject = process.env.VAPID_EMAIL || 'notifications@negoempire.live'

    const notificationPayload = JSON.stringify({
        title: payload.title,
        body: payload.body,
        icon: payload.icon || DEFAULT_PUSH_ICON,
        badge: payload.badge || DEFAULT_PUSH_ICON,
        tag: payload.tag || 'nego-notification',
        data: {
            ...payload.data,
            url: payload.url || '/dashboard/notifications',
        },
        actions: payload.actions || [
            { action: 'open', title: 'Open', icon: DEFAULT_PUSH_ICON },
            { action: 'close', title: 'Close' },
        ],
    })

    const [encryptedBody, authorization] = await Promise.all([
        encryptWebPushPayload(
            textEncoder.encode(notificationPayload),
            subscription.keys.p256dh,
            subscription.keys.auth
        ),
        buildVapidAuthorizationHeader(
            subscription.endpoint,
            vapidPublicKey,
            vapidPrivateKey,
            vapidSubject
        ),
    ])

    const response = await fetch(subscription.endpoint, {
        method: 'POST',
        headers: {
            Authorization: authorization,
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: '86400',
            Urgency: 'normal',
        },
        body: toBufferSource(encryptedBody),
    })

    if (response.status === 410 || response.status === 404) {
        throw new Error(`Subscription expired (${response.status})`)
    }

    if (!response.ok) {
        const errorText = await response.text().catch(() => '')
        throw new Error(`Push delivery failed (${response.status}): ${errorText.slice(0, 200)}`)
    }
}
