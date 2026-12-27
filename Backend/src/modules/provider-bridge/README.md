# Student 360 integration

ทุกการติดต่อกับ Student 360 อยู่ในโฟลเดอร์นี้เท่านั้น โค้ดส่วนอื่นของ CAMS เรียกผ่าน `createStudent360()` และไม่รู้ว่าข้างหลังเป็น mock หรือ API จริง

| ไฟล์ | หน้าที่ |
| --- | --- |
| `index.ts` | เลือก mock หรือ live ตาม `STUDENT360_MODE` |
| `client.ts` | เรียก API จริงของ Student 360 (Bearer token, timeout 5 วินาที) |
| `mock.ts` | ตัวแทน Student 360 ระหว่างรอ API จริง คืนค่ารูปแบบเดียวกับ `client.ts` |
| `mock-data.json`, `mock-data.ts` | ข้อมูลนักศึกษาและคาบเรียนสมมุติ |
| `client.test.ts` | ทดสอบรูปแบบ request/response ตาม API.pdf |
| `outbox.ts` | ส่งผลเช็คชื่อ PASSED ไป API 3 ต่อไม่ได้จะลองใหม่รอบถัดไป รายการที่ถูกปฏิเสธ (4xx) ลองใหม่ทุก 1 ชั่วโมงและไม่ขวางรายการอื่น |
| `outbox.service.ts`, `provider-bridge.module.ts` | Nest module ที่รัน outbox ทุก 5 วินาที เฉพาะ `STUDENT360_MODE=live` (โหมด mock ไม่ส่ง รายการจะรอจนเปลี่ยนเป็น live) |
| `outbox.test.ts` | ทดสอบ outbox |
| `face.ts`, `face.controller.ts` | Provider 2 (PoC): เรียก `FaceService/` และ route `/api/face` ไม่เกี่ยวกับ Student 360 |
| `face.test.ts` | ทดสอบ Provider 2 |

## API ตามเอกสาร API.pdf

| API | ฟังก์ชัน | ใช้ที่ | สถานะ |
| --- | --- | --- | --- |
| 1 Student Lookup `GET /v1/students?email=` | `lookupStudent(email)` | `auth.controller.ts` ก่อนส่ง OTP และ `GET /api/auth/me` | ใช้งานแล้ว (mock) |
| 2 Get Active Schedule `GET /v1/schedules/active` | `getActiveSchedule(userId, role, timestamp)` | ยังไม่มีผู้เรียก (Teacher Dashboard / ตรวจสิทธิ์เช็คชื่อ) | รอ |
| 3 Submit Attendance Record `POST /v1/attendance/records` | `submitAttendance(record, idempotencyKey)` | `outbox.ts` (ส่งเฉพาะ PASSED, idempotency key = `log_id`) | ใช้งานแล้ว (mock) |

## สิ่งที่รอ Student 360 ยืนยัน

- Body ของ API 3: โค้ดเดาฟิลด์ไว้ (`student_id, course_code, session_id, status, risk_score, check_in_method, scanned_at`) แก้ที่ `outbox.ts` ที่เดียว
- FLAGGED ยังไม่ส่ง: รออาจารย์อนุมัติใน Teacher Dashboard (ยังไม่มี)

- Path ของ API 1: API.pdf ยังเขียน `/v1/schedules/active` ซ้ำกับ API 2 โค้ดใช้ `/v1/students` แก้ได้ที่ `PATHS` ใน `client.ts`
- Header `Idempotency-Key` ของ API 3: โค้ดส่งไปแล้ว ถ้า Student 360 ไม่รองรับ การส่งซ้ำอาจบันทึกซ้ำ
- รูปแบบ error ของ API 1 (404 ไม่มี `error_code`)

## เปลี่ยนไปใช้ API จริง

```
STUDENT360_MODE=live
STUDENT360_BASE_URL=https://api.student360.ac.th
STUDENT360_API_TOKEN=<token จาก Student 360>
```

Token เก็บใน `.env` หรือ secret ของ Render เท่านั้น ห้าม commit และห้ามส่งไปหน้าเว็บ
