// js/attendance.js - Offline-first attendance: every scan is saved in IndexedDB first, then sent to the server.
// Key Storage: the same database keeps this device's ECDSA P-256 private key (non-extractable), which signs each scan.

const ATTENDANCE_RETRY_MS = 60_000;
const ATTENDANCE_TIMEOUT_MS = 15_000;
const LOGOUT_PENDING_KEY = 'cams_logout_pending';

const ATTENDANCE_LABELS = {
    PENDING: 'รอส่ง',
    PASSED: 'เช็คชื่อสำเร็จ',
    FLAGGED: 'ส่งแล้ว รอตรวจสอบ',
    REJECTED: 'ไม่ผ่าน'
};

// Final answers from the server. Any other failure keeps the scan in the queue.
const ATTENDANCE_REJECTIONS = {
    SESSION_NOT_FOUND: 'ไม่พบรอบเช็คชื่อนี้',
    SESSION_NOT_ACTIVE: 'อยู่นอกเวลาเช็คชื่อหรือเกินเวลาส่งข้อมูล',
    OUTSIDE_GEOFENCE: 'อยู่นอกเขตพื้นที่', // No longer sent; labels scans refused before this changed.
    INVALID_SESSION_ID: 'ข้อมูล QR ไม่ถูกต้อง',
    INVALID_LATITUDE: 'ตำแหน่งไม่ถูกต้อง',
    INVALID_LONGITUDE: 'ตำแหน่งไม่ถูกต้อง',
    INVALID_ELAPSED_MS: 'เกินเวลาส่งข้อมูล'
};

let attendanceDb = null;
let attendanceSync = Promise.resolve();
let attendanceProblem = null; // null | 'LOGIN' | 'SERVER'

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
async function withStore(name, mode, run) {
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

// The exact text the server checks (Backend/modules/attendance/attendance.js scanMessage): change both together.
function scanMessage(scan) {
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

async function getStudentScans() {
    const studentId = biometricAuth.getStudentId();
    const scans = await withScans('readonly', store => store.getAll());
    return scans.filter(scan => scan.studentId === studentId).sort((a, b) => a.scannedAt - b.scannedAt);
}

async function getPendingScans() {
    return (await getStudentScans()).filter(scan => scan.status === 'PENDING');
}

// Thai names for the server's risk factors (Backend/modules/risk/score.js WEIGHTS): change both together.
const RISK_FACTOR_LABELS = {
    GEOFENCE: 'ตำแหน่ง',
    QR: 'QR',
    BIOMETRIC: 'ยืนยันตัวตน',
    DEVICE_KEY: 'อุปกรณ์',
    TIME: 'เวลา'
};

// Trust Score = 100% minus the server's risk score, with the factors that failed; null before the server scored it.
function trustText(scan) {
    if (!Number.isFinite(scan.riskScore)) return null;
    const trust = Math.round((1 - scan.riskScore) * 100);
    const failed = (scan.reasons ?? []).map(name => RISK_FACTOR_LABELS[name] ?? name);
    return `${trust}%${failed.length ? ` (ไม่ผ่าน: ${failed.join(', ')})` : ''}`;
}

function describeTrust(scan) {
    const trust = trustText(scan);
    return trust ? `${trust} · ${describeScan(scan)}` : describeScan(scan);
}

// Scan result card: an attendance QR shows the course and score instead of the raw QR text.
// scan null: not an attendance QR, so the raw text and copy button stay.
function showScanCard(scan) {
    const container = document.getElementById('qr-result-container');
    container.querySelectorAll('.qr-data-label, .qr-data-text, .qr-copy-button, .qr-open-link')
        .forEach(element => { element.hidden = Boolean(scan); });
    document.getElementById('scan-details').hidden = !scan;
    if (!scan) return;
    const course = scan.course;
    const waiting = scan.status === 'PENDING' ? 'รอข้อมูลจากเซิร์ฟเวอร์' : '-';
    document.getElementById('scan-course').textContent = course
        ? [course.course_code, course.course_name].filter(Boolean).join(' ') : waiting;
    document.getElementById('scan-room').textContent = course?.room_name ?? waiting;
    document.getElementById('scan-teacher').textContent = course?.teacher_name ?? waiting;
    const trust = document.getElementById('scan-trust');
    trust.textContent = trustText(scan) ?? waiting;
    trust.dataset.status = scan.status;
}

function describeScan(scan) {
    return scan.status === 'FAILED'
        ? `ไม่สำเร็จ: ${ATTENDANCE_REJECTIONS[scan.error]}`
        : ATTENDANCE_LABELS[scan.status];
}

function setAttendanceStatus(message) {
    document.getElementById('attendance-status').textContent = message;
}

async function recordAttendance(sessionId, qrToken, scannedAt, latitude, longitude) {
    // Risk score factor BIOMETRIC: fingerprint/face now, so the server sees a fresh WebAuthn check.
    // Offline, cancelled or unsupported: the scan is still saved and the server flags it.
    if (navigator.onLine) {
        setAttendanceStatus('กรุณาสแกนนิ้วมือหรือใบหน้าเพื่อยืนยันตัวตน...');
        await biometricAuth.verifyBiometrics()
            .catch(error => console.warn('[Attendance] Biometric check skipped:', error.code || error.message));
    }
    const scan = {
        id: crypto.randomUUID(),
        studentId: biometricAuth.getStudentId(),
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
    setAttendanceStatus('บันทึกในเครื่องแล้ว กำลังส่ง...');
    await syncAttendance();

    const saved = await withScans('readonly', store => store.get(scan.id));
    const message = saved.status === 'PENDING'
        ? 'บันทึกในเครื่องแล้ว จะส่งเมื่อเชื่อมต่อได้'
        : describeScan(saved);
    setAttendanceStatus(message);
    showScanCard(saved);
}

// ---------- Notifications: the teacher's decision on a FLAGGED/REJECTED check-in ----------
const REVIEWS_KEY = 'cams_reviews_';
const REVIEWS_SEEN_KEY = 'cams_reviews_seen_';
const REVIEW_TEXT = { PASSED: 'อาจารย์อนุมัติการเช็คชื่อแล้ว', REJECTED: 'อาจารย์ตัดสินว่าการเช็คชื่อไม่ผ่าน' };

// Kept in localStorage per student, so the list still shows offline.
function storedReviews(studentId) {
    try {
        return JSON.parse(localStorage.getItem(REVIEWS_KEY + studentId)) ?? [];
    } catch {
        return [];
    }
}

async function loadTeacherReviews() {
    const studentId = biometricAuth.getStudentId();
    if (!navigator.onLine || !studentId || attendanceProblem === 'LOGIN') return;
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

function renderNotifications() {
    const studentId = biometricAuth.getStudentId();
    const reviews = studentId ? storedReviews(studentId) : [];
    document.getElementById('notification-empty').hidden = reviews.length > 0;
    document.getElementById('notification-list').replaceChildren(...reviews.map(review => {
        const row = document.createElement('li');
        row.dataset.status = review.status;
        const title = document.createElement('strong');
        title.textContent = `${review.course_id} · ${REVIEW_TEXT[review.status] ?? review.status}`;
        const detail = document.createElement('small');
        const when = value => new Date(value).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
        detail.textContent = `เช็คชื่อ ${when(review.scanned_at)}`
            + (review.reviewed_at ? ` · ตรวจเมื่อ ${when(review.reviewed_at)}` : '');
        row.append(title, detail);
        return row;
    }));
    const newest = reviews[0]?.reviewed_at ?? '';
    const seen = localStorage.getItem(REVIEWS_SEEN_KEY + studentId) ?? '';
    const onPage = document.body.classList.contains('notifications-page');
    if (onPage && newest) localStorage.setItem(REVIEWS_SEEN_KEY + studentId, newest);
    document.getElementById('nav-notifications').classList.toggle('has-unread', !onPage && newest > seen);
}

// Runs are chained, so a scan added during a run is picked up by the next one and never sent twice at once.
function syncAttendance() {
    attendanceSync = attendanceSync
        .then(sendPendingScans)
        .then(loadTeacherReviews)
        .then(renderAttendance)
        .then(renderNotifications)
        .catch(error => console.error('[Attendance] Sync failed:', error));
    return attendanceSync;
}

async function sendPendingScans() {
    attendanceProblem = null;
    if (!navigator.onLine) return;
    if (!biometricAuth.getStudentId()) {
        await finishLogout();
        return;
    }

    await registerDeviceKey(biometricAuth.getStudentId());

    for (const scan of await getPendingScans()) {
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
        } catch (error) {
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
        } else if (ATTENDANCE_REJECTIONS[result.error]) {
            scan.status = 'FAILED';
            scan.error = result.error;
        } else if (['LOGIN_REQUIRED', 'STUDENT_MISMATCH'].includes(result.error)) {
            attendanceProblem = 'LOGIN';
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

async function renderAttendance() {
    const scans = await getStudentScans();
    const pending = scans.filter(scan => scan.status === 'PENDING').length;

    document.body.classList.toggle('offline', !navigator.onLine);
    let message = '';
    if (!navigator.onLine) {
        message = pending ? `ออฟไลน์ · รอส่ง ${pending} รายการ` : 'ออฟไลน์ · ยังสแกนเช็คชื่อได้ ระบบจะส่งให้เมื่อมีเน็ต';
    } else if (pending && attendanceProblem === 'LOGIN') {
        message = `รอส่ง ${pending} รายการ · กด "ยืนยันตัวตน" ที่หน้าหลักเพื่อส่ง`;
    } else if (pending && attendanceProblem === 'SERVER') {
        message = `เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ · รอส่ง ${pending} รายการ ระบบจะลองใหม่อัตโนมัติ`;
    }
    const banner = document.getElementById('network-status');
    banner.textContent = message;
    banner.hidden = !message;

    // Trust Score shows this student's latest check-in result; the GPS badge only shows the location.
    const latest = scans.at(-1);
    const trustScore = document.getElementById('trust-score');
    trustScore.textContent = latest ? describeTrust(latest) : 'รอข้อมูล';
    trustScore.dataset.status = latest?.status ?? '';

    document.getElementById('attendance-empty').hidden = scans.length > 0;
    document.getElementById('attendance-history').replaceChildren(...scans.reverse().map(scan => {
        const row = document.createElement('li');
        const course = document.createElement('span');
        const detail = document.createElement('span');
        course.textContent = scan.courseId || `รอบ ${scan.sessionId.slice(0, 8)}`;
        const dateTime = value => new Date(value).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
        // Scanned offline and sent on a later day: show both, so it reads as that day's check-in sent late.
        const late = scan.syncedAt && new Date(scan.syncedAt).toDateString() !== new Date(scan.scannedAt).toDateString()
            ? ` · ส่งย้อนหลัง ${dateTime(scan.syncedAt)}` : '';
        detail.textContent = `${dateTime(scan.scannedAt)} · ${describeScan(scan)}${late}`;
        row.append(course, detail);
        return row;
    }));
}

window.addEventListener('online', () => {
    const map = document.getElementById('location-map');
    map.src = map.src; // Reload the map that failed to load while offline.
    syncAttendance();
});
window.addEventListener('offline', syncAttendance);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncAttendance();
});
setInterval(() => {
    if (attendanceProblem === 'SERVER') syncAttendance();
}, ATTENDANCE_RETRY_MS);
syncAttendance();
