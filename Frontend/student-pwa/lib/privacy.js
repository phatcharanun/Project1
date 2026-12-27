// Privacy Notice (PDPA): its text, and whether this device's student accepted the current version.
// The server keeps the real record (privacy_consent); localStorage only decides when to show the notice.

// Same value as PRIVACY_VERSION in Backend/src/modules/auth/auth.util.ts: change both together, whenever the text changes.
export const PRIVACY_VERSION = '2026-12-22';

export const PRIVACY_SECTIONS = [
    {
        title: 'ข้อมูลที่เก็บ',
        items: [
            'พิกัด GPS ขณะสแกนเช็คชื่อ หรือเมื่อกดปุ่มตรวจตำแหน่ง',
            'หมายเลข IP ขณะเข้าสู่ระบบและเช็คชื่อ',
            'รหัสระบุอุปกรณ์ (device fingerprint) และกุญแจสาธารณะของอุปกรณ์',
            'รหัสนักศึกษา อีเมลสถาบัน และประวัติการเข้าเรียน'
        ],
        note: 'ลายนิ้วมือและใบหน้าที่ใช้ปลดล็อกเครื่องอยู่ในเครื่องของคุณเท่านั้น ระบบไม่ได้รับและไม่ได้เก็บ'
            + ' ส่วนการยืนยันใบหน้าด้วย AI (ทดลอง) เป็นทางเลือก และขอความยินยอมแยกต่างหาก'
    },
    {
        title: 'วัตถุประสงค์',
        items: ['ใช้ตรวจสอบการเช็คชื่อเท่านั้น: ยืนยันว่าเป็นตัวคุณ ใช้อุปกรณ์ของคุณ และอยู่ในพื้นที่เรียนจริง']
    },
    {
        title: 'ผู้ที่เห็นหรือได้รับข้อมูล',
        items: [
            'อาจารย์ผู้สอนและผู้ดูแลระบบ CAMS',
            'ระบบ Student 360 ของสถาบัน ได้รับผลการเช็คชื่อที่ผ่าน',
            'OpenStreetMap ได้รับพิกัดและหมายเลข IP เพื่อแสดงแผนที่ในหน้าหลัก'
        ]
    },
    {
        title: 'ระยะเวลาและสิทธิของคุณ',
        items: [
            'เก็บข้อมูลตามระยะเวลาที่สถาบันกำหนดสำหรับประวัติการเข้าเรียน',
            'ขอดู แก้ไข หรือลบข้อมูลได้ที่ผู้ดูแลระบบ CAMS ของสถาบัน',
            'ถอนความยินยอมได้ทุกเมื่อที่หน้าข้อมูลส่วนตัว การถอนไม่กระทบข้อมูลที่เก็บไว้ก่อนหน้า',
            'หากไม่ยินยอม จะใช้แอปนี้เช็คชื่อไม่ได้ กรุณาแจ้งอาจารย์ผู้สอนเพื่อเช็คชื่อด้วยวิธีอื่น'
        ]
    }
];

// Explicit consent for the AI Face provider (PoC), asked before the first photo.
// Same value as FACE_CONSENT_VERSION in Backend/src/modules/provider-bridge/face.controller.ts: change both together,
// whenever the text changes.
export const FACE_CONSENT_VERSION = 'FACE-2026-12-22';

export const FACE_CONSENT_ITEMS = [
    'ภาพใบหน้าของคุณจะถูกส่งไปที่เซิร์ฟเวอร์ CAMS เพื่อเปรียบเทียบด้วย AI แล้วลบทันที ไม่บันทึกลงฐานข้อมูลหรือไฟล์',
    'ข้อมูลจำลองใบหน้า (embedding) ถูกเข้ารหัสและเก็บในเครื่องนี้เท่านั้น',
    'เป็นการทดลอง ไม่มีผลต่อการเช็คชื่อหรือคะแนนประเมิน ไม่ยินยอมก็เช็คชื่อได้ตามปกติ',
    'ลบข้อมูลใบหน้าและถอนความยินยอมได้ทุกเมื่อด้วยปุ่ม "ลบข้อมูลใบหน้า"'
];

const consentKey = studentId => `cams_privacy_${studentId}`;

export const hasConsent = studentId => localStorage.getItem(consentKey(studentId)) === PRIVACY_VERSION;
export const markConsent = studentId => localStorage.setItem(consentKey(studentId), PRIVACY_VERSION);
export const clearConsent = studentId => localStorage.removeItem(consentKey(studentId));
