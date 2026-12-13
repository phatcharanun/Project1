// Loaded by the Workbox service worker (scripts/build-sw.mjs): removes the caches of the hand-written
// service worker used before Next.js ('camera-gps-app-v1' ... 'camera-gps-app-v36').
self.addEventListener('activate', event => {
    event.waitUntil(caches.keys().then(names => Promise.all(
        names.filter(name => name.startsWith('camera-gps-app-')).map(name => caches.delete(name))
    )));
});
