// Offline-first attendance: every scan is saved in IndexedDB first, then sent to the server.
// Key Storage: the same database keeps this device's ECDSA P-256 private key (non-extractable), which signs each scan.
// The database, store and localStorage names are the ones the pre-Next.js app used: changing them loses queued scans.
import { getStudentId, LOGOUT_PENDING_KEY, postAuth, verifyBiometrics } from './auth.js';
import { ATTENDANCE_LABELS, describeScan } from './labels.js';
import { clearConsent, hasConsent } from './privacy.js';

export const ATTENDANCE_RETRY_MS = 60_000;
const ATTENDANCE_TIMEOUT_MS = 15_000;

// Final answers from the server. Any other failure keeps the scan in the queue.
const FINAL_ERRORS = new Set(['SESSION_NOT_FOUND', 'SESSION_NOT_ACTIVE', 'OUTSIDE_GEOFENCE', 'INVALID_SESSION_ID',
    'INVALID_LATITUDE', 'INVALID_LONGITUDE', 'INVALID_ELAPSED_MS']);

const REVIEWS_KEY = 'cams_reviews_';
export const REVIEWS_SEEN_KEY = 'cams_reviews_seen_';

let attendanceDb = null;
let attendanceSync = Promise.resolve();
let attendanceProblem = null; // null | 'LOGIN' | 'SERVER' | 'CONSENT'
const listeners = new Set();

function openAttendanceDb() {
    attendanceDb ??= new Promise((resolve, reject) => {
        const request = indexedDB.open('cams-attendance', 2);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('scans')) db.createObjectStore('scans', { keyPath: 'id' });
            if (!db.objectStoreNames.contains('keys')) db.createObjectStore('keys', { keyPath: 'id' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => {
            attendanceDb = null;
            reject(request.error);
        };
    });
    return attendanceDb;
}

// Resolves on transaction complete, so a saved scan is really stored.
export async function withStore(name, mode, run) {
    const db = await openAttendanceDb();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(name, mode);
        const request = run(transaction.objectStore(name));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error);
    });
}

const withScans = (mode, run) => withStore('scans', mode, run);

const toBase64Url = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// One key per browser. The private key is created non-extractable: scripts can sign with it but never read it,
// so it cannot be copied to another phone. Clearing site data deletes it, and the server then flags new scans.
async function getDeviceKey() {
    const saved = await withStore('keys', 'readonly', store => store.get('device'));
    if (saved) return saved;
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const key = {
        id: 'device',
        privateKey: pair.privateKey,
        publicKey: toBase64Url(await crypto.subtle.exportKey('spki', pair.publicKey)),
        registeredFor: []
    };
    await withStore('keys', 'readwrite', store => store.put(key));
    return key;
}

// The exact text the server checks (Backend/src/modules/attendance/attendance.controller.ts scanMessage): change both together.
export function scanMessage(scan) {
    return ['cams-scan-v2', scan.id, scan.studentId, scan.sessionId, scan.latitude, scan.longitude, scan.scannedAt,
        scan.qrToken ?? ''].join('|');
}

async function signScan(scan) {
    const { privateKey } = await getDeviceKey();
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey,
        new TextEncoder().encode(scanMessage(scan)));
    scan.signature = toBase64Url(signature);
}

// Sends this browser's public key once per student. A refused key (another student's, or not the first one
// this student registered) is retried on later syncs, so it starts working after an admin revokes the old device.
async function registerDeviceKey(studentId) {
    const key = await getDeviceKey();
    if (key.registeredFor.includes(studentId)) return;
    try {
        await postAuth('/device-key', { public_key: key.publicKey });
    } catch (error) {
        console.warn('[Attendance] Device key not registered:', error.code || error.message);
        return;
    }
    key.registeredFor.push(studentId);
    await withStore('keys', 'readwrite', store => store.put(key));
}

// After an OTP login: offers the key again, since an admin reset may have made the server forget it.
export async function forgetKeyRegistration() {
    const key = await getDeviceKey();
    await withStore('keys', 'readwrite', store => store.put({ ...key, registeredFor: [] }));
}

async function getStudentScans() {
    const studentId = getStudentId();
    const scans = await withScans('readonly', store => store.getAll());
    return scans.filter(scan => scan.studentId === studentId).sort((a, b) => a.scannedAt - b.scannedAt);
}

export async function countPendingScans() {
    return (await getStudentScans()).filter(scan => scan.status === 'PENDING').length;
}

// Saves the scan on this phone first, then tries to send it. Returns the scan as stored after that attempt.
export async function recordAttendance({ sessionId, qrToken, scannedAt, latitude, longitude }, onStatus) {
    // Risk score factor BIOMETRIC: fingerprint/face now, so the server sees a fresh WebAuthn check.
    // Offline, cancelled or unsupported: the scan is still saved and the server flags it.
    if (navigator.onLine) {
        onStatus('กรุณาสแกนนิ้วมือหรือใบหน้าเพื่อยืนยันตัวตน...');
        await verifyBiometrics()
            .catch(error => console.warn('[Attendance] Biometric check skipped:', error.code || error.message));
    }
    const scan = {
        id: crypto.randomUUID(),
        studentId: getStudentId(),
        sessionId,
        qrToken,
        latitude,
        longitude,
        scannedAt,
        status: 'PENDING',
        courseId: null,
        error: null
    };
    // Signed right away, so a scan saved offline already carries its signature.
    await signScan(scan).catch(error => console.warn('[Attendance] Scan not signed:', error));
    await withScans('readwrite', store => store.put(scan));
    navigator.storage?.persist?.().catch(() => {}); // Ask the browser not to evict unsent scans.
    onStatus('บันทึกในเครื่องแล้ว กำลังส่ง...');
    await syncAttendance();

    const saved = await withScans('readonly', store => store.get(scan.id));
    onStatus(saved.status === 'PENDING' ? 'บันทึกในเครื่องแล้ว จะส่งเมื่อเชื่อมต่อได้' : describeScan(saved));
    return saved;
}

// ---------- Notifications: the teacher's decision on a FLAGGED/REJECTED check-in ----------
// Kept in localStorage per student, so the list still shows offline.
function storedReviews(studentId) {
    try {
        return JSON.parse(localStorage.getItem(REVIEWS_KEY + studentId)) ?? [];
    } catch {
        return [];
    }
}

async function loadTeacherReviews() {
    const studentId = getStudentId();
    if (!navigator.onLine || !studentId || ['LOGIN', 'CONSENT'].includes(attendanceProblem)) return;
    let reviews;
    try {
        const response = await fetch('/api/attendance/reviews', { signal: AbortSignal.timeout(ATTENDANCE_TIMEOUT_MS) });
        if (!response.ok) return;
        reviews = (await response.json()).reviews;
    } catch {
        return;
    }
    localStorage.setItem(REVIEWS_KEY + studentId, JSON.stringify(reviews));
    // The history on this phone still says "รอตรวจสอบ": show the teacher's decision there too.
    const decided = new Map(reviews.map(review => [review.session_id, review.status]));
    for (const scan of await getStudentScans()) {
        const status = decided.get(scan.sessionId);
        if (status && scan.status !== status && scan.status !== 'PENDING') {
            scan.status = status;
            await withScans('readwrite', store => store.put(scan));
        }
    }
}

// The app's view of this student's attendance, sent to subscribers after each sync run.
async function notify() {
    const studentId = getStudentId();
    const state = {
        scans: studentId ? await getStudentScans() : [],
        reviews: studentId ? storedReviews(studentId) : [],
        problem: attendanceProblem,
        online: navigator.onLine
    };
    listeners.forEach(listener => listener(state));
}

export function subscribeAttendance(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export const attendanceProblemNow = () => attendanceProblem;

// Runs are chained, so a scan added during a run is picked up by the next one and never sent twice at once.
export function syncAttendance() {
    attendanceSync = attendanceSync
        .then(sendPendingScans)
        .then(loadTeacherReviews)
        .then(notify)
        .catch(error => console.error('[Attendance] Sync failed:', error));
    return attendanceSync;
}

async function sendPendingScans() {
    attendanceProblem = null;
    const studentId = getStudentId();
    // Nothing is sent until the student accepts the Privacy Notice; checked offline too, so the app asks first.
    if (studentId && !hasConsent(studentId)) {
        attendanceProblem = 'CONSENT';
        return;
    }
    if (!navigator.onLine) return;
    if (!studentId) {
        await finishLogout();
        return;
    }

    await registerDeviceKey(studentId);

    for (const scan of (await getStudentScans()).filter(item => item.status === 'PENDING')) {
        // Scans queued before Key Storage existed are signed when they are sent.
        if (!scan.signature) await signScan(scan).catch(() => {});
        let response;
        let result;
        try {
            response = await fetch('/api/attendance', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    student_id: scan.studentId,
                    session_id: scan.sessionId,
                    latitude: scan.latitude,
                    longitude: scan.longitude,
                    elapsed_ms: Math.max(0, Date.now() - scan.scannedAt),
                    scan_id: scan.id,
                    scanned_at: scan.scannedAt,
                    signature: scan.signature,
                    qr_token: scan.qrToken
                }),
                signal: AbortSignal.timeout(ATTENDANCE_TIMEOUT_MS)
            });
            result = await response.json();
        } catch {
            attendanceProblem = 'SERVER';
            return;
        }

        if (response.ok && ATTENDANCE_LABELS[result.status]) {
            scan.status = result.status;
            scan.syncedAt ??= Date.now();
            scan.courseId = result.course_id;
            scan.course = result.course ?? scan.course;
            // Older servers answer a repeated scan without a score: keep the one saved from the first answer.
            if (Number.isFinite(result.risk_score)) {
                scan.riskScore = result.risk_score;
                scan.reasons = result.reasons;
            }
        } else if (FINAL_ERRORS.has(result.error)) {
            scan.status = 'FAILED';
            scan.error = result.error;
        } else if (['LOGIN_REQUIRED', 'STUDENT_MISMATCH'].includes(result.error)) {
            attendanceProblem = 'LOGIN';
            return;
        } else if (result.error === 'CONSENT_REQUIRED') {
            // Withdrawn on another device. The scan stays queued until the student accepts again.
            clearConsent(studentId);
            attendanceProblem = 'CONSENT';
            return;
        } else {
            // This scan stays queued for the next retry, but must not hold back the scans after it.
            attendanceProblem = 'SERVER';
            continue;
        }
        await withScans('readwrite', store => store.put(scan));
    }
}

// The login cookie is HttpOnly, so a logout made offline can only clear it once the server is reachable.
async function finishLogout() {
    if (!localStorage.getItem(LOGOUT_PENDING_KEY)) return;
    try {
        await postAuth('/logout', {});
        localStorage.removeItem(LOGOUT_PENDING_KEY);
    } catch (error) {
        console.warn('[Attendance] Logout will be retried:', error.message);
    }
}
