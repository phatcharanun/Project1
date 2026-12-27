# Teacher Dashboard (Next.js)

หน้าผู้สอนและผู้ดูแลระบบ เขียนด้วย Next.js / React + TailwindCSS 4 แล้ว build เป็นไฟล์ static
(`output: 'export'`, `basePath: '/teacher'`) ให้ NestJS backend (`Backend/src/app.ts`) เสิร์ฟจาก `out/` ที่ `/teacher/`

## โครงสร้าง
- `app/` `page.jsx`, `layout.jsx`, `globals.css` (Tailwind)
- `components/` `TeacherApp.jsx` (router แบบ hash `#/...`, แถบบน), `LoginPage.jsx`, `HomePage.jsx` (รายวิชา + ตารางสอน),
  `ClassPage.jsx` (Dynamic QR ผ่าน WebSocket), `MembersPage.jsx`, `ReviewPage.jsx`, `admin/AdminPages.jsx`,
  `admin/GeofenceMapPage.jsx` (วางกรอบห้องเรียนบนแผนที่ Leaflet + OpenStreetMap)
- `lib/` `api.js` (Bearer token ใน sessionStorage), `labels.js`, `timetable.js`, `rect.js` (กรอบห้อง ↔ GeoJSON), `ui.js` (ชุด class ที่ใช้ซ้ำ)
- `public/pwa/` `manifest.json` และไอคอน, `public/sw.js` Service Worker

## คำสั่ง
```powershell
npm ci
npm run build   # ได้ out/
npm test        # เทสต์ lib/
```
Docker build ให้เองใน stage `teacher-dashboard` ของ `Backend/Dockerfile`

## PWA
- `manifest.json`: `start_url` กับ `scope` เป็น `"../"` คือ `/teacher/`
- `sw.js` อยู่ที่ `/teacher/sw.js` และ**ไม่แคชไฟล์ใด ๆ** เพราะ QR และรายชื่อต้องมาจาก server แบบสด
  ถ้าเปิดขณะ offline จะเห็นข้อความแจ้งว่าไม่มีการเชื่อมต่อ

## วิธีเปลี่ยนไอคอน
1. ใส่ PNG 512×512 แทน `public/pwa/icons/icon-512.png` และ 192×192 แทน `icon-192.png`
2. Rebuild container: `docker compose up -d --build geofence-api`

ไอคอนที่ติดตั้งไว้แล้วบนโทรศัพท์จะไม่เปลี่ยนตาม ต้องลบแอปแล้วติดตั้งใหม่
