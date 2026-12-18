import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
// The moment this copy of the app was built. Recorded with every app event,
// so the event log shows which copy each device is running.
const APP_VERSION = new Date().toISOString().slice(0, 16) + 'Z';

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  build: {
    // Emit .map files alongside bundled JS so production stack traces
    // can be deminified. Adds ~50% to total build artifact size but
    // costs nothing at runtime (browsers fetch maps only when DevTools
    // is open). Previously off: an ErrorBoundary catch surfaced
    // "Jt (AthletePage-DUg1cPqZ.js:1:37479)" with no way to localize.
    sourcemap: true,
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: [
        'pwa-192x192.svg',
        'pwa-512x512.svg',
        'pwa-maskable-512x512.svg',
        'apple-touch-icon-180x180.svg',
      ],
      manifest: {
        name: 'GAINS',
        short_name: 'GAINS',
        description: 'AI-powered fitness coaching, training programs, and nutrition tracking',
        theme_color: '#09090b',
        background_color: '#09090b',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: 'pwa-192x192.svg',
            sizes: '192x192',
            type: 'image/svg+xml',
          },
          {
            src: 'pwa-512x512.svg',
            sizes: '512x512',
            type: 'image/svg+xml',
          },
          {
            src: 'pwa-maskable-512x512.svg',
            sizes: '512x512',
            type: 'image/svg+xml',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Precache all built assets (JS, CSS, HTML)
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],

        // Runtime caching strategies
        runtimeCaching: [
          {
            // Google Fonts stylesheets
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-stylesheets',
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Google Fonts webfont files
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-webfonts',
              expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Supabase REST API (data queries) - network first, fall back to cache.
            // The cache is an offline fallback, not a speed-up: NetworkFirst only
            // serves it when the network fails or times out. A 24h max age meant a
            // brief connection drop could surface day-old training data as if it
            // were current, so entries now expire after an hour — recent enough to
            // be worth showing offline, stale enough that it can't masquerade.
            // Cache name bumped to -v1 so existing 24h entries are abandoned rather
            // than inherited on upgrade.
            urlPattern: /^https:\/\/hsiqzmbfulmfxbvbsdwz\.supabase\.co\/rest\/.*/i,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'supabase-api-v1',
              expiration: { maxEntries: 50, maxAgeSeconds: 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
              networkTimeoutSeconds: 10,
            },
          },
          {
            // Supabase Auth - network only (never cache auth)
            urlPattern: /^https:\/\/hsiqzmbfulmfxbvbsdwz\.supabase\.co\/auth\/.*/i,
            handler: 'NetworkOnly',
          },
          {
            // Supabase Edge Functions - network only (AI responses, mutations)
            urlPattern: /^https:\/\/hsiqzmbfulmfxbvbsdwz\.supabase\.co\/functions\/.*/i,
            handler: 'NetworkOnly',
          },
          {
            // Static images in public/images
            urlPattern: /\/images\/.+\.(png|jpg|jpeg|webp|svg)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'static-images',
              expiration: { maxEntries: 50, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
})
