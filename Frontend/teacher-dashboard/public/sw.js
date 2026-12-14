// Teacher Dashboard service worker: lets the dashboard install as an app (scope /teacher/).
// It caches nothing on purpose: the QR and the check-in list come live from the server,
// so an old cached page would only show stale data. Offline, a page load gets a short message instead.
const OFFLINE_PAGE = `<!DOCTYPE html><html lang="th"><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><title>CAMS ผู้สอน</title>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:64px 24px">
<h1>ไม่มีการเชื่อมต่ออินเทอร์เน็ต</h1><p>หน้าผู้สอนต้องออนไลน์เพื่อแสดง QR และรายชื่อ</p>
<button onclick="location.reload()">ลองใหม่</button></body></html>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
    if (event.request.mode !== 'navigate') return;
    event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE_PAGE, {
        status: 503, headers: { 'content-type': 'text/html; charset=utf-8' }
    })));
});
