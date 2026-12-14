'use client';

import { useEffect } from 'react';

// Installable as an app (home screen, full screen); public/sw.js caches nothing, see its header.
export default function ServiceWorker() {
    useEffect(() => {
        if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
        navigator.serviceWorker.register('/teacher/sw.js').catch(error => console.error('Service Worker:', error));
    }, []);
    return null;
}
