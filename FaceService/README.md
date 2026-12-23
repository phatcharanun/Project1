# AI Face Recognition Microservice (Provider 2, PoC)

บริการแยกสำหรับสาธิตสถาปัตยกรรม Pluggable ตาม SRS Feature 5: Python (FastAPI) + InsightFace
ระบบหลักทำงานครบโดยไม่ต้องมีบริการนี้ และผลของบริการนี้ไม่มีผลต่อการเช็คชื่อหรือคะแนนความเสี่ยง

## การทำงาน

1. มือถือส่งภาพไปที่ NestJS (`/api/face`) ซึ่งตรวจ login และความยินยอม แล้วส่งต่อมาที่นี่
2. InsightFace หาใบหน้า (SCRFD) ตรวจว่าเป็นคนจริงไม่ใช่รูปถ่าย (liveness) แล้วสร้าง embedding 512 ค่า (ArcFace ResNet50)
3. ลงทะเบียน: เข้ารหัส embedding ด้วย AES-256-GCM ผูกกับรหัสนักศึกษา แล้วส่งกลับไปเก็บในมือถือ
4. ยืนยัน: ถอดรหัส template ที่มือถือส่งมา แล้วเทียบกับภาพใหม่ด้วย cosine similarity

| Route | รับ | ตอบ |
| --- | --- | --- |
| `GET /health` | - | `{ status, model }` |
| `POST /v1/enroll` | `{ student_id, image }` | `{ template }` |
| `POST /v1/verify` | `{ student_id, image, template }` | `{ match, score }` |

`image` เป็น JPEG/PNG แบบ base64 คำขอที่ใช้ไม่ได้ตอบ 422 `{ error: CODE }`
เปลี่ยนโมเดลได้โดยแก้ class `Engine` ใน `main.py` ที่เดียว

## การไม่เก็บข้อมูล

- ภาพและ embedding อยู่ใน RAM เฉพาะระหว่างประมวลผล ไม่เขียนลง DB, Redis, ไฟล์ หรือ log
- container เป็น read-only ไม่มี volume ปิด swap ออกอินเทอร์เน็ตไม่ได้ และไม่เปิด port ออกภายนอก
- server เก็บเฉพาะบันทึกความยินยอม (`privacy_consent` รุ่น `FACE-*`) ซึ่งไม่ใช่ข้อมูลใบหน้า

## คำสั่ง

```powershell
# ต่อเข้าระบบ (ต้องตั้ง FACE_TEMPLATE_KEY ใน .env ก่อน)
docker compose -f docker-compose.yml -f docker-compose.face.yml up -d --build
# ถอดออก
docker compose -f docker-compose.yml -f docker-compose.face.yml rm -sf face-service
docker compose up -d
# เทสต์ (ไม่ต้องใช้โมเดล)
docker build --target test FaceService
```

## เลือก threshold

ค่าเริ่มต้น 0.4 ยังไม่ได้ปรับเทียบ ให้วางภาพอาสาสมัครที่ `FaceService/photos/<ชื่อคน>/*.jpg` แล้วรัน:

```powershell
docker run --rm --network none -v "${PWD}/FaceService/photos:/photos:ro" project1-face-service python evaluate.py /photos
```

ได้ตาราง FAR/FRR ต่อ threshold นำค่าที่เลือกใส่ `FACE_THRESHOLD` แล้วลบภาพทิ้ง

## เลือก threshold ของ liveness

ค่าเริ่มต้น 0.95 (`standard` ของ InsightFace) ลองถ่ายคนจริง รูปพิมพ์ และรูปบนหน้าจอด้วยมือถือหลายรุ่น แล้วดูคะแนน:

```powershell
docker compose -f docker-compose.yml -f docker-compose.face.yml logs face-service | Select-String "liveness score"
```

ถ้าคนจริงไม่ผ่านบ่อย ให้ลด `FACE_LIVENESS_THRESHOLD` ถ้ารูปผ่าน ให้เพิ่ม

## ข้อจำกัด

- liveness ดูจากภาพเดียว: InsightFace ไม่ระบุอัตราความผิดพลาด และไม่กันวิดีโอที่ป้อนแทนกล้อง
- ไม่รู้ว่าใบหน้าที่ลงทะเบียนครั้งแรกเป็นเจ้าของรหัสจริง และลงทะเบียนใหม่ทับได้
- เปลี่ยนเครื่องหรือล้างข้อมูลเบราว์เซอร์ต้องลงทะเบียนใหม่
- โมเดลสำเร็จรูปของ InsightFace ใช้ได้เฉพาะงานวิจัยที่ไม่ใช่เชิงพาณิชย์ ใช้งานจริงต้องขอสิทธิ์ก่อน
