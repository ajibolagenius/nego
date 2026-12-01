import type { NextConfig } from "next";

const nextConfig: NextConfig = {
    // Pin the Turbopack root. A stray ~/package.json makes Next infer the
    // workspace root one level up, so `@import "tailwindcss"` resolves from
    // /Documents/Node/negos (no node_modules there) and Turbopack panics.
    turbopack: {
        root: __dirname,
    },

    images: {
        loader: 'custom',
        loaderFile: './src/lib/image-loader.ts',
        remotePatterns: [
            {
                protocol: 'https',
                hostname: 'images.unsplash.com',
            },
            {
                protocol: 'https',
                hostname: 'customer-assets.emergentagent.com',
            },
            {
                protocol: 'https',
                hostname: 'rmaqeotgpfvdtnvcfpox.supabase.co',
            },
            {
                protocol: 'https',
                hostname: '*.supabase.co',
            },
            {
                protocol: 'https',
                hostname: '*.r2.dev',
            },
            {
                protocol: 'https',
                hostname: '*.negoempire.live',
            },
            {
                protocol: 'https',
                hostname: '*.negotivity.com',
            },
            {
                protocol: 'https',
                hostname: 'via.placeholder.com',
            },
        ],
    },

    // Security headers
    async headers() {
        return [
            {
                // The service worker script must never be served from a cache.
                // A cached /sw.js is the classic reason a PWA fix does not reach
                // users: the browser compares the bytes it fetches against the
                // installed worker, so if an intermediary hands back the old
                // file, no update is ever detected and the stale worker keeps
                // running indefinitely. `updateViaCache: 'none'` covers the HTTP
                // cache on the registration side; this covers the CDN.
                source: '/sw.js',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'public, max-age=0, must-revalidate',
                    },
                    {
                        key: 'Service-Worker-Allowed',
                        value: '/',
                    },
                ],
            },
            {
                // Same reasoning: a stale manifest keeps the old icons, name and
                // shortcuts on installed PWAs.
                source: '/manifest.json',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'no-cache, must-revalidate',
                    },
                ],
            },
            {
                source: '/:path*',
                headers: [
                    {
                        key: 'X-Content-Type-Options',
                        value: 'nosniff',
                    },
                    {
                        key: 'X-Frame-Options',
                        value: 'DENY',
                    },
                    {
                        key: 'Strict-Transport-Security',
                        value: 'max-age=31536000; includeSubDomains; preload',
                    },
                    {
                        key: 'Referrer-Policy',
                        value: 'strict-origin-when-cross-origin',
                    },
                    {
                        key: 'Permissions-Policy',
                        value: 'camera=(self), microphone=(), geolocation=(self)',
                    },
                    {
                        key: 'Content-Security-Policy',
                        value: "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.paystack.co; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; font-src 'self' data: https:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.paystack.co https://*.negoempire.live https://*.r2.dev; frame-src 'self' https://checkout.paystack.com https://js.paystack.co; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
                    },
                ],
            },
        ];
    },

    // Optimize package imports for faster builds and smaller bundles
    experimental: {
        optimizePackageImports: [
            '@phosphor-icons/react',
            '@radix-ui/react-accordion',
            '@radix-ui/react-alert-dialog',
            '@radix-ui/react-avatar',
            '@radix-ui/react-checkbox',
            '@radix-ui/react-dialog',
            '@radix-ui/react-dropdown-menu',
            '@radix-ui/react-popover',
            '@radix-ui/react-select',
            '@radix-ui/react-tabs',
            '@radix-ui/react-toast',
            '@radix-ui/react-tooltip',
            'lucide-react',
        ],
    },
};

export default nextConfig;
