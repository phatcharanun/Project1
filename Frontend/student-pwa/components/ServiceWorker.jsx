'use client';

import { useEffect } from 'react';

// Registers the Workbox service worker that `npm run build` writes to out/sw.js (scripts/build-sw.mjs).
// Not in `next dev`: there is no sw.js, and a cached app would hide code changes.
export default function ServiceWorker() {
    useEffect(() => {
        if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
        // The page loaded from the old cache: reload once so a new version takes effect now.
        if (navigator.serviceWorker.controller) {
            navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
        }
        navigator.serviceWorker.register('/sw.js')
            .then(registration => console.log('Service Worker ลงทะเบียนสำเร็จ:', registration.scope))
            .catch(error => console.error('Service Worker ลงทะเบียนล้มเหลว:', error));
    }, []);
    return null;
}
