// Thai text and formatting. Pure functions, so they run under node --test too.
export const STATUS_TEXT = { PASSED: 'ผ่าน', FLAGGED: '⚠ ความเสี่ยงสูง', REJECTED: '✕ ไม่ผ่าน' };
export const REASON_TEXT = {
    QR: 'QR ไม่ถูกต้อง/หมดอายุ', GEOFENCE: 'อยู่นอกพื้นที่ห้อง', NETWORK: 'ไม่ได้ใช้เครือข่ายสถาบัน',
    BIOMETRIC: 'ไม่ได้ยืนยันลายนิ้วมือ/ใบหน้า', DEVICE_KEY: 'อุปกรณ์ไม่ตรงกับที่ลงทะเบียน',
    TIME: 'สแกนนอกเวลา/ส่งช้า', TRAVEL: 'ตำแหน่งเปลี่ยนเร็วผิดปกติ'
};
export const FACTOR_TEXT = {
    GEOFENCE: 'อยู่ในพื้นที่ห้องเรียน (Geofence)', NETWORK: 'ใช้เครือข่ายสถาบัน (Campus IP)',
    BIOMETRIC: 'ยืนยันลายนิ้วมือ/ใบหน้า', DEVICE_KEY: 'อุปกรณ์ตรงกับที่ลงทะเบียน',
    TIME: 'สแกนในเวลาและส่งทันที', TRAVEL: 'ไม่เปลี่ยนตำแหน่งเร็วผิดปกติ (Impossible travel)'
};
export const ACTION_TEXT = {
    ADMIN_LOGIN: 'ผู้ดูแลเข้าสู่ระบบ', GEOFENCE_SET: 'กำหนดขอบเขตห้อง', GEOFENCE_CLEAR: 'ใช้ขอบเขตเริ่มต้น',
    RISK_UPDATE: 'แก้เกณฑ์ความเสี่ยง', DEVICE_RESET: 'รีเซ็ตอุปกรณ์', SESSION_OPEN: 'เปิดรอบเช็คชื่อ',
    SESSION_CLOSE: 'ปิดรอบเช็คชื่อ', CHECKIN_REVIEW: 'ตรวจการเช็คชื่อ'
};
const ADMIN_ERROR_TEXT = {
    INVALID_EMAIL: 'อีเมลไม่ถูกต้อง', OTP_COOLDOWN: 'ขอรหัสใหม่ได้หลัง 60 วินาที', OTP_EXPIRED: 'รหัสหมดอายุหรือยังไม่ได้ขอรหัส',
    OTP_INCORRECT: 'รหัส OTP ไม่ถูกต้อง', OTP_TOO_MANY_ATTEMPTS: 'กรอกผิดหลายครั้ง ขอรหัสใหม่',
    EMAIL_SEND_FAILED: 'ส่งอีเมลไม่สำเร็จ', INVALID_GEOJSON: 'ไม่พบ Polygon ที่ถูกต้อง (ต้องเป็นกรอบปิดอย่างน้อย 3 จุด)',
    INVALID_POLYGON: 'กรอบตัดกันเอง วาดใหม่ให้เส้นไม่ไขว้กัน', REQUEST_TOO_LARGE: 'GeoJSON ใหญ่เกินไป วาดกรอบให้มีจุดน้อยลง',
    INVALID_RISK_CONFIG: 'น้ำหนักต้องอยู่ระหว่าง 0–1 ทศนิยมไม่เกิน 2 ตำแหน่ง', DEVICE_NOT_FOUND: 'ไม่พบอุปกรณ์ที่ใช้งานอยู่'
};
export const adminError = error => ADMIN_ERROR_TEXT[error.message] ?? error.message;

export const timeText = value => new Date(value).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
export const dateTimeText = value => new Date(value).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
export const areaText = m2 => `${Math.round(m2).toLocaleString('th-TH')} ตร.ม.`;
export const reasonsText = reasons => (reasons ?? []).map(reason => REASON_TEXT[reason] ?? reason).join(', ');

// A scan saved offline and sent on a later day: say both days, so a late check-in is not read as today's.
export const lateText = row => (row.synced_at && new Date(row.synced_at).toDateString() !== new Date(row.scanned_at).toDateString()
    ? `ส่งย้อนหลัง ${dateTimeText(row.synced_at)}` : '');

// One option per session: date, open-close time, check-in count.
export function sessionLabel(session) {
    const day = new Date(session.opens_at).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
    const state = session.active ? ' · เปิดอยู่' : '';
    return `${day} ${timeText(session.opens_at)}-${timeText(session.closes_at)} (${session.checked_in} คน)${state}`;
}

// Opens the polygon on geojson.io's map, so the admin sees where it is.
export const mapUrl = polygon => `https://geojson.io/#data=data:application/json,${encodeURIComponent(JSON.stringify(polygon))}`;
