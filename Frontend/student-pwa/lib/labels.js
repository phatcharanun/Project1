// Thai text for attendance results. Pure functions, so they run under node --test too.

export const ATTENDANCE_LABELS = {
    PENDING: 'รอส่ง',
    PASSED: 'เช็คชื่อสำเร็จ',
    FLAGGED: 'ส่งแล้ว รอตรวจสอบ',
    REJECTED: 'ไม่ผ่าน'
};

export const ATTENDANCE_REJECTIONS = {
    SESSION_NOT_FOUND: 'ไม่พบรอบเช็คชื่อนี้',
    SESSION_NOT_ACTIVE: 'อยู่นอกเวลาเช็คชื่อหรือเกินเวลาส่งข้อมูล',
    OUTSIDE_GEOFENCE: 'อยู่นอกเขตพื้นที่', // No longer sent; labels scans refused before this changed.
    INVALID_SESSION_ID: 'ข้อมูล QR ไม่ถูกต้อง',
    INVALID_LATITUDE: 'ตำแหน่งไม่ถูกต้อง',
    INVALID_LONGITUDE: 'ตำแหน่งไม่ถูกต้อง',
    INVALID_ELAPSED_MS: 'เกินเวลาส่งข้อมูล'
};

// Thai names for the server's risk factors (Backend/src/modules/risk/score.ts WEIGHTS): change both together.
const RISK_FACTOR_LABELS = {
    GEOFENCE: 'ตำแหน่ง',
    QR: 'QR',
    BIOMETRIC: 'ยืนยันตัวตน',
    DEVICE_KEY: 'อุปกรณ์',
    TIME: 'เวลา',
    NETWORK: 'เครือข่าย',
    TRAVEL: 'ตำแหน่งเปลี่ยนเร็ว'
};

export const REVIEW_TEXT = { PASSED: 'อาจารย์อนุมัติการเช็คชื่อแล้ว', REJECTED: 'อาจารย์ตัดสินว่าการเช็คชื่อไม่ผ่าน' };

export function describeScan(scan) {
    return scan.status === 'FAILED'
        ? `ไม่สำเร็จ: ${ATTENDANCE_REJECTIONS[scan.error]}`
        : ATTENDANCE_LABELS[scan.status];
}

// Trust Score = 100% minus the server's risk score, with the factors that failed; null before the server scored it.
export function trustText(scan) {
    if (!Number.isFinite(scan.riskScore)) return null;
    const trust = Math.round((1 - scan.riskScore) * 100);
    const failed = (scan.reasons ?? []).map(name => RISK_FACTOR_LABELS[name] ?? name);
    return `${trust}%${failed.length ? ` (ไม่ผ่าน: ${failed.join(', ')})` : ''}`;
}

export function describeTrust(scan) {
    const trust = trustText(scan);
    return trust ? `${trust} · ${describeScan(scan)}` : describeScan(scan);
}

export const dateTime = value => new Date(value).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
