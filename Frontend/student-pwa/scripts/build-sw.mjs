// Writes out/sw.js with Workbox after `next build`: precaches every file of the static export, so the app
// opens offline, and serves index.html for any page address. /api and the Teacher Dashboard are never cached.
import { generateSW } from 'workbox-build';

const { count, size, warnings } = await generateSW({
    globDirectory: 'out',
    globPatterns: ['**/*.{html,js,css,json,png,svg,ico,txt,woff2}'],
    swDest: 'out/sw.js',
    // Next.js puts a content hash in every /_next/static file name: no need to revision them again.
    dontCacheBustURLsMatching: /^_next\/static\//,
    navigateFallback: '/index.html',
    navigateFallbackDenylist: [/^\/api\//, /^\/teacher(\/|$)/],
    // A new version takes over at once; ServiceWorker.jsx reloads open pages once when it does.
    skipWaiting: true,
    clientsClaim: true,
    cleanupOutdatedCaches: true,
    inlineWorkboxRuntime: true,
    // Deletes the caches of the hand-written service worker this one replaces.
    importScripts: ['sw-legacy-cleanup.js'],
    mode: 'production'
});

warnings.forEach(warning => console.warn('[build-sw]', warning));
console.log(`[build-sw] out/sw.js precaches ${count} files, ${(size / 1024).toFixed(0)} KiB`);
