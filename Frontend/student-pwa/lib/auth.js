// Login with email OTP; FingerprintJS visitorId tells the server whether this is the usual device.
// WebAuthn API for Biometrics (Fingerprint / FaceID) on the "ยืนยันตัวตน" button and at each check-in.
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { clearConsent, markConsent, PRIVACY_VERSION } from './privacy.js';

export const STUDENT_ID_KEY = 'cams_student_id';
export const LOGOUT_PENDING_KEY = 'cams_logout_pending';
export const STUDENT_EMAIL_DOMAIN = 'cdti.ac.th';

const AUTH_ERROR_MESSAGES = {
    INVALID_STUDENT_ID: 'รหัสนักศึกษาต้องเป็นตัวเลข 10 หลัก',
    OTP_COOLDOWN: 'ขอ OTP ได้ทุก 60 วินาที กรุณารอสักครู่',
    TOO_MANY_REQUESTS: 'ขอ OTP บ่อยเกินไป กรุณาลองใหม่ภายหลัง',
    EMAIL_SEND_FAILED: 'ส่งอีเมลไม่สำเร็จ กรุณาลองใหม่',
    INVALID_OTP_FORMAT: 'OTP ต้องเป็นตัวเลข 6 หลัก',
    OTP_EXPIRED: 'OTP หมดอายุ กรุณาขอรหัสใหม่',
    OTP_INCORRECT: 'OTP ไม่ถูกต้อง',
    OTP_TOO_MANY_ATTEMPTS: 'กรอก OTP ผิดเกินกำหนด กรุณาขอรหัสใหม่',
    INVALID_VISITOR_ID: 'ระบุอุปกรณ์ไม่สำเร็จ กรุณาลองใหม่',
    CONSENT_REQUIRED: 'ประกาศความเป็นส่วนตัวมีฉบับใหม่ กรุณาปิดแล้วเปิดแอปอีกครั้งเพื่ออ่านและให้ความยินยอม',
    LOGIN_REQUIRED: 'กรุณาเข้าสู่ระบบด้วย OTP ก่อน',
    DEVICE_ALREADY_BOUND: 'รหัสนักศึกษานี้ผูกลายนิ้วมือ/ใบหน้ากับอุปกรณ์อื่นแล้ว',
    DEVICE_NOT_BOUND: 'ยังไม่ได้ผูกลายนิ้วมือ/ใบหน้ากับอุปกรณ์นี้',
    CHALLENGE_EXPIRED: 'หมดเวลายืนยัน กรุณาลองใหม่',
    WEBAUTHN_VERIFICATION_FAILED: 'เซิร์ฟเวอร์ตรวจสอบลายนิ้วมือ/ใบหน้าไม่ผ่าน'
};

let fingerprintAgent = null;

// null when the browser blocks FingerprintJS: the login still works, flagged as an unverified device.
async function getVisitorId() {
    try {
        // Monitoring off: otherwise the library reports usage to m1.openfpcdn.io.
        fingerprintAgent ??= import('@fingerprintjs/fingerprintjs')
            .then(({ default: FingerprintJS }) => FingerprintJS.load({ monitoring: false }));
        return (await (await fingerprintAgent).get()).visitorId;
    } catch (error) {
        console.warn('[Auth] FingerprintJS failed:', error);
        fingerprintAgent = null;
        return null;
    }
}

export async function postAuth(path, body) {
    const response = await fetch(`/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
    }).catch(() => {
        throw new Error('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(AUTH_ERROR_MESSAGES[data.error] || data.error || `HTTP ${response.status}`);
        error.code = data.error;
        throw error;
    }
    return data;
}

export const getStudentId = () => localStorage.getItem(STUDENT_ID_KEY);

// Accepts "6610301000@cdti.ac.th" or the bare 10-digit student ID.
export function parseStudentEmail(value) {
    const match = value.trim().toLowerCase().match(/^(\d{10})(@cdti\.ac\.th)?$/);
    return match ? match[1] : null;
}

export const requestOtp = studentId => postAuth('/otp/request',
    { student_id: studentId, privacy_version: PRIVACY_VERSION });

// Login: OTP plus this browser's visitorId. No passkey scan.
export async function verifyOtp(studentId, code) {
    const result = await postAuth('/otp/verify',
        { student_id: studentId, code, visitor_id: await getVisitorId(), privacy_version: PRIVACY_VERSION });
    markConsent(result.student_id);
    localStorage.setItem(STUDENT_ID_KEY, result.student_id);
    return result;
}

// Consent of a student who is already logged in, when the notice is new or changed.
export async function giveConsent() {
    await postAuth('/consent', { privacy_version: PRIVACY_VERSION });
    markConsent(getStudentId());
}

// The server also ends the login.
export async function withdrawConsent() {
    await postAuth('/consent/withdraw', {});
    clearConsent(getStudentId());
}

// ตรวจสอบว่าเครื่อง/เบราว์เซอร์รองรับสแกนนิ้ว/ใบหน้าหรือไม่
async function checkSupport() {
    if (window.PublicKeyCredential === undefined) return false;
    try {
        return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch {
        return false;
    }
}

// ลงทะเบียน Biometrics: ต้องเข้าสู่ระบบด้วย OTP ก่อน server สร้าง challenge และตรวจ attestation ก่อนผูกอุปกรณ์
async function registerBiometrics() {
    const optionsJSON = await postAuth('/webauthn/register/options', {});
    const response = await startRegistration({ optionsJSON });
    return postAuth('/webauthn/register/verify', { response });
}

// ยืนยันตัวตนด้วย Biometrics: server ตรวจ signature กับ public key ที่ผูกไว้
async function loginBiometrics(studentId) {
    const optionsJSON = await postAuth('/webauthn/login/options', { student_id: studentId });
    const response = await startAuthentication({ optionsJSON });
    return postAuth('/webauthn/login/verify', { student_id: studentId, response, visitor_id: await getVisitorId() });
}

export async function verifyBiometrics() {
    if (!await checkSupport()) {
        throw new Error('อุปกรณ์ของคุณไม่รองรับการสแกนนิ้วมือหรือใบหน้า');
    }
    const studentId = getStudentId();
    if (!studentId) {
        const error = new Error(AUTH_ERROR_MESSAGES.LOGIN_REQUIRED);
        error.code = 'LOGIN_REQUIRED';
        throw error;
    }
    try {
        return await loginBiometrics(studentId);
    } catch (error) {
        if (error.code !== 'DEVICE_NOT_BOUND') throw error;
        // No passkey yet: the first scan binds this device to the OTP login.
        return registerBiometrics();
    }
}
