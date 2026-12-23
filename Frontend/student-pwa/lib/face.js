// AI Face provider (Provider 2, PoC). The server keeps nothing: this phone holds the student's face embedding,
// sealed with a key that only the AI service has, and sends it back with each new photo.
import { withStore } from './attendance.js';
import { getStudentId } from './auth.js';
import { FACE_CONSENT_VERSION } from './privacy.js';

const FACE_TIMEOUT_MS = 15_000;

const FACE_ERROR_MESSAGES = {
    NO_FACE: 'ไม่พบใบหน้าในภาพ กรุณาหันหน้าตรงเข้ากล้องในที่สว่าง',
    MULTIPLE_FACES: 'พบมากกว่าหนึ่งใบหน้า กรุณาถ่ายคนเดียว',
    NOT_LIVE: 'ระบบเห็นว่าเป็นรูปถ่ายหรือภาพจากหน้าจอ กรุณาใช้ใบหน้าจริงในที่สว่าง',
    FACE_TOO_CLOSE: 'ใบหน้าชิดขอบภาพเกินไป กรุณาถอยออกและให้ใบหน้าอยู่กลางภาพ',
    INVALID_IMAGE: 'อ่านภาพไม่ได้ กรุณาถ่ายใหม่',
    INVALID_TEMPLATE: 'ข้อมูลใบหน้าในเครื่องนี้ใช้ไม่ได้แล้ว กรุณาลงทะเบียนใหม่',
    FACE_CONSENT_REQUIRED: 'ต้องให้ความยินยอมใหม่ กรุณาลงทะเบียนใบหน้าอีกครั้ง',
    FACE_TOO_MANY_TRIES: 'ลองบ่อยเกินไป กรุณารอ 1 นาที',
    FACE_SERVICE_UNAVAILABLE: 'บริการยืนยันใบหน้าไม่พร้อมใช้งาน ยังเช็คชื่อได้ตามปกติ',
    CONSENT_REQUIRED: 'กรุณายอมรับประกาศความเป็นส่วนตัวก่อน',
    LOGIN_REQUIRED: 'กรุณาเข้าสู่ระบบด้วย OTP ก่อน'
};

// The template is of no use any more: the student must enroll again.
const ENROLL_AGAIN = new Set(['INVALID_TEMPLATE', 'FACE_CONSENT_REQUIRED']);

// Beside the device key in IndexedDB, one per student: a shared phone may have more than one.
const templateId = () => `face:${getStudentId()}`;

export const hasFaceTemplate = async () =>
    Boolean(await withStore('keys', 'readonly', store => store.get(templateId())));
export const deleteFaceTemplate = () => withStore('keys', 'readwrite', store => store.delete(templateId()));

// False when the provider is unplugged, or offline.
export async function isFaceEnabled() {
    try {
        const response = await fetch('/api/face', { signal: AbortSignal.timeout(FACE_TIMEOUT_MS) });
        return response.ok && (await response.json()).enabled === true;
    } catch {
        return false;
    }
}

async function postFace(path, body) {
    let response;
    let data;
    try {
        response = await fetch(`/api/face${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(FACE_TIMEOUT_MS)
        });
        data = await response.json();
    } catch {
        throw new Error('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
    }
    if (response.ok) return data;
    if (ENROLL_AGAIN.has(data.error)) await deleteFaceTemplate();
    const error = new Error(FACE_ERROR_MESSAGES[data.error] || data.error || `HTTP ${response.status}`);
    error.code = data.error;
    throw error;
}

// Called only after the student ticked the face consent.
export async function enrollFace(image) {
    const id = templateId(); // Read before the request: the student may log out while it runs.
    const { template } = await postFace('/enroll', { image, consent_version: FACE_CONSENT_VERSION });
    await withStore('keys', 'readwrite', store => store.put({ id, template }));
}

// { match, score }: score is the cosine similarity, -1 to 1.
export async function verifyFace(image) {
    const { template } = await withStore('keys', 'readonly', store => store.get(templateId()));
    return postFace('/verify', { image, template });
}

// The server first: if it cannot be reached, the consent is still active and the button must stay.
export async function withdrawFace() {
    await postFace('/withdraw', {});
    await deleteFaceTemplate();
}
