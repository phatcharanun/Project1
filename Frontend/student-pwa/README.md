# Student PWA (Next.js)

แอปเช็คชื่อของนักศึกษา เขียนด้วย Next.js / React + TailwindCSS 4 แล้ว build เป็นไฟล์ static (`output: 'export'`)
ให้ NestJS backend (`Backend/src/app.ts`) เสิร์ฟจากโฟลเดอร์ `out/` บนโดเมนเดียวกับ `/api`

## โครงสร้าง
- `app/` หน้าเดียว (`page.jsx`), `layout.jsx` และ `globals.css` (Tailwind: สี/ฟอนต์ใน `@theme`, `icon` utility, animation)
- สไตล์ทั้งหมดเป็น Tailwind class ใน component ไม่มีไฟล์ CSS แยกต่อหน้า
- `components/` UI: `StudentApp.jsx` (หน้าหลัก, GPS, เมนู), `ScanSection.jsx` (กล้อง + jsQR + การ์ดผลสแกน),
  `FaceSection.jsx` (AI Face แบบทดลอง แสดงเมื่อเปิด Provider 2), `LoginScreen.jsx` (Email OTP), `ServiceWorker.jsx` (ลงทะเบียน `/sw.js`)
- `lib/` logic ที่ไม่ผูกกับ UI: `attendance.js` (คิว IndexedDB, Key Storage, sync), `auth.js` (OTP, WebAuthn,
  FingerprintJS), `geofence.js`, `qr.js`, `labels.js`, `face.js` (template ใบหน้าที่เข้ารหัส)
- `public/pwa/` `manifest.json` และไอคอน
- `scripts/build-sw.mjs` สร้าง Service Worker ด้วย Workbox (`generateSW`)

## คำสั่ง
```powershell
npm ci
npm run dev     # พัฒนา: http://localhost:3000 ไม่มี Service Worker และ /api ใช้ไม่ได้ (ไม่มี backend)
npm run build   # next build + Workbox: ได้ out/ และ out/sw.js
npm test        # เทสต์ lib/
```
Docker (`docker compose up -d --build geofence-api`) build ให้เองใน stage `student-pwa` ของ `Backend/Dockerfile`
ถ้ารัน Backend เองนอก Docker ต้อง `npm run build` ที่นี่ก่อน ไม่งั้นหน้าแรกจะ 404

## Service Worker (Workbox)
- precache ทุกไฟล์ใน `out/` ตอน build: เปิดแอปได้แม้ออฟไลน์ ไม่ต้องเปลี่ยนเลขเวอร์ชัน cache เอง
  (Workbox เทียบ hash ของไฟล์ให้)
- ทุกหน้า (navigation) ตอบด้วย `index.html` ยกเว้น `/api/` และ `/teacher` ซึ่งไม่ถูกแคช
- เวอร์ชันใหม่ทำงานทันที (`skipWaiting` + `clientsClaim`) หน้าที่เปิดอยู่โหลดใหม่หนึ่งครั้ง
- `public/sw-legacy-cleanup.js` ลบ cache `camera-gps-app-*` ของ Service Worker ตัวเก่าที่เขียนมือ

ข้อมูลในเครื่องใช้ชื่อเดิมจากเวอร์ชันก่อน Next.js (IndexedDB `cams-attendance`, localStorage `cams_*`)
สแกนที่ค้างส่งในเครื่องนักศึกษาจึงยังอยู่หลังอัปเดต ห้ามเปลี่ยนชื่อเหล่านี้

## วิธีเปลี่ยนไอคอน
ใส่ไฟล์ใน `public/pwa/icons/` แล้วแก้ `public/pwa/manifest.json` และ `metadata.icons` ใน `app/layout.jsx`
