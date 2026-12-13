'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import LoginScreen from './LoginScreen';
import ScanSection from './ScanSection';
import {
    getStudentId, LOGOUT_PENDING_KEY, STUDENT_EMAIL_DOMAIN, STUDENT_ID_KEY, verifyBiometrics
} from '@/lib/auth';
import {
    ATTENDANCE_RETRY_MS, attendanceProblemNow, countPendingScans, recordAttendance, REVIEWS_SEEN_KEY,
    subscribeAttendance, syncAttendance
} from '@/lib/attendance';
import { checkGeofence, DEFAULT_MAP_URL, getPosition, mapUrl } from '@/lib/geofence';
import { dateTime, describeScan, describeTrust, REVIEW_TEXT } from '@/lib/labels';
import { parseAttendanceQr } from '@/lib/qr';

const PAGE_TITLES = {
    home: 'For Students',
    scanner: 'สแกนคิวอาร์โค้ด',
    notifications: 'การแจ้งเตือน',
    profile: 'ข้อมูลส่วนตัว'
};
// body classes the stylesheet shows each page with.
const PAGE_CLASSES = { scanner: 'qr-scanner-page', notifications: 'notifications-page', profile: 'profile-page' };

const EMPTY_ATTENDANCE = { scans: [], reviews: [], problem: null, online: true };

export default function StudentApp() {
    const [loggedIn, setLoggedIn] = useState(null); // null until read from localStorage after load
    const [login, setLogin] = useState({ key: 0, email: '' });
    const [page, setPage] = useState('home');
    const [secure, setSecure] = useState(true);
    const [attendance, setAttendance] = useState(EMPTY_ATTENDANCE);
    const [unread, setUnread] = useState(false);
    const [badge, setBadge] = useState({ text: 'รอระบุตำแหน่ง', color: '', bold: false });
    const [map, setMap] = useState({ src: DEFAULT_MAP_URL, cell: null, reload: 0 });
    const [gpsBusy, setGpsBusy] = useState(false);
    const [scanResult, setScanResult] = useState(null);
    const [attendanceStatus, setAttendanceStatus] = useState('');
    const [biometricStatus, setBiometricStatus] = useState('พร้อมใช้งาน');
    const [profile, setProfile] = useState({ name: '-', studentId: '' });

    // Mutable scan flow state, read by handlers kept across renders (GPS and camera callbacks).
    const flow = useRef({ session: null, pending: false, gpsBusy: false, geofenceSeq: 0 });

    // ---------- Start-up: login state, attendance sync and the events that trigger it ----------
    useEffect(() => {
        setLoggedIn(Boolean(getStudentId()));
        setSecure(window.isSecureContext);
        const unsubscribe = subscribeAttendance(setAttendance);
        const onOnline = () => {
            setMap(current => ({ ...current, reload: current.reload + 1 })); // Reload the map that failed offline.
            syncAttendance();
        };
        const onVisible = () => {
            if (document.visibilityState === 'visible') syncAttendance();
        };
        window.addEventListener('online', onOnline);
        window.addEventListener('offline', syncAttendance);
        document.addEventListener('visibilitychange', onVisible);
        const retry = setInterval(() => {
            if (attendanceProblemNow() === 'SERVER') syncAttendance();
        }, ATTENDANCE_RETRY_MS);
        syncAttendance();
        return () => {
            unsubscribe();
            window.removeEventListener('online', onOnline);
            window.removeEventListener('offline', syncAttendance);
            document.removeEventListener('visibilitychange', onVisible);
            clearInterval(retry);
        };
    }, []);

    // The stylesheet shows pages and the login screen through body classes.
    useEffect(() => {
        const classes = document.body.classList;
        if (loggedIn !== null) classes.toggle('logged-out', !loggedIn);
        Object.entries(PAGE_CLASSES).forEach(([name, cls]) => classes.toggle(cls, page === name));
        classes.toggle('offline', !attendance.online);
    }, [loggedIn, page, attendance.online]);

    // Unread dot on the bell: a teacher decision newer than the last one seen on the notifications page.
    useEffect(() => {
        const studentId = getStudentId();
        const newest = attendance.reviews[0]?.reviewed_at ?? '';
        const seenKey = REVIEWS_SEEN_KEY + studentId;
        if (page === 'notifications' && newest) localStorage.setItem(seenKey, newest);
        setUnread(page !== 'notifications' && newest > (localStorage.getItem(seenKey) ?? ''));
    }, [attendance.reviews, page]);

    // ---------- GPS and check-in ----------
    const showGpsProblem = useCallback(message => {
        setBadge({ text: message, color: 'red', bold: false });
        if (flow.current.pending) {
            setAttendanceStatus(`ยังไม่ได้เช็คชื่อ: ${message} กลับหน้าหลักแล้วกดปุ่ม GPS เพื่อลองใหม่`);
        }
    }, []);

    const requestGps = useCallback(async () => {
        const state = flow.current;
        if (state.gpsBusy) return;
        state.gpsBusy = true;
        setGpsBusy(true);
        setBadge({ text: 'กำลังระบุตำแหน่ง GPS...', color: '#555', bold: false });
        let position;
        try {
            position = await getPosition();
        } catch (error) {
            showGpsProblem(error.message);
            return;
        } finally {
            state.gpsBusy = false;
            setGpsBusy(false);
        }
        const { lat, lng } = position;
        const cell = `${lat.toFixed(4)},${lng.toFixed(4)}`;
        setMap(current => (current.cell === cell ? current : { ...current, src: mapUrl(lat, lng), cell }));

        if (state.pending) {
            state.pending = false;
            const { sessionId, qrToken, scannedAt } = state.session;
            recordAttendance({ sessionId, qrToken, scannedAt, latitude: lat, longitude: lng }, setAttendanceStatus)
                .then(saved => setScanResult({ kind: 'attendance', scan: saved }))
                .catch(error => {
                    console.error('[Attendance] Could not save the scan:', error);
                    state.pending = true;
                    showGpsProblem('บันทึกข้อมูลในเครื่องไม่ได้');
                });
        }
        // The GPS badge always shows the area check; the check-in result goes to Trust Score.
        const seq = ++state.geofenceSeq;
        setBadge({ text: 'กำลังตรวจสอบพื้นที่กับ PostGIS...', color: '#555', bold: false });
        const result = await checkGeofence(lat, lng, state.session?.sessionId);
        if (seq === state.geofenceSeq) setBadge(result);
    }, [showGpsProblem]);

    const handleQr = useCallback(text => {
        const parsed = parseAttendanceQr(text);
        if (!parsed) {
            console.warn('[Geofence] QR session rejected: expected a UUID or JSON with session_id.');
            setBadge({ text: 'QR ไม่มี session_id ที่ถูกต้อง', color: 'red', bold: false });
            setAttendanceStatus('QR นี้ไม่ใช่ QR เช็คชื่อ');
            setScanResult({ kind: 'raw', text });
            return;
        }
        // The token is checked at the time the QR was read, not after GPS.
        flow.current.session = { ...parsed, scannedAt: Date.now() };
        flow.current.pending = true;
        setScanResult({ kind: 'attendance', scan: { status: 'PENDING' } });
        setAttendanceStatus('กำลังระบุตำแหน่ง GPS...');
        requestGps();
    }, [requestGps]);

    // ---------- Pages ----------
    function openPage(name) {
        setPage(name);
        if (name !== 'scanner') setScanResult(null);
        if (name === 'notifications') syncAttendance(); // Fetches the teacher's latest decisions.
        if (name === 'profile') {
            const studentId = getStudentId() || '';
            setProfile({ name: '-', studentId });
            // Name comes from Student 360 through the backend; offline or not logged in keeps "-".
            fetch('/api/auth/me')
                .then(response => (response.ok ? response.json() : null))
                .then(me => {
                    if (me?.first_name_th) {
                        setProfile({ name: `${me.first_name_th} ${me.last_name_th ?? ''}`.trim(), studentId });
                    }
                })
                .catch(() => {});
        }
    }

    function enterApp() {
        setLoggedIn(true);
        setLogin(current => ({ key: current.key + 1, email: '' }));
        localStorage.removeItem(LOGOUT_PENDING_KEY);
        syncAttendance();
    }

    async function logout() {
        const pending = await countPendingScans().catch(() => 0);
        const warning = pending ? `มี ${pending} รายการยังไม่ได้ส่ง จะส่งเมื่อกลับมาเข้าสู่ระบบด้วยบัญชีนี้ในเครื่องนี้\n` : '';
        if (!confirm(`${warning}ต้องการออกจากระบบใช่หรือไม่?`)) return;
        localStorage.removeItem(STUDENT_ID_KEY);
        localStorage.setItem(LOGOUT_PENDING_KEY, '1');
        syncAttendance();
        openPage('home');
        setLoggedIn(false);
    }

    async function handleBiometricVerify() {
        try {
            setBiometricStatus('กำลังรอการยืนยันลายนิ้วมือ/ใบหน้า...');
            await verifyBiometrics();
            setBiometricStatus('ยืนยันตัวตนสำเร็จ!');
            syncAttendance();
            alert('สแกนลายนิ้วมือผ่านเรียบร้อย! เข้าสู่ระบบสำเร็จ');
        } catch (error) {
            setBiometricStatus('ยืนยันตัวตนไม่สำเร็จ');
            // The OTP login expired: log in again. Queued scans stay and are sent after.
            if (error.code === 'LOGIN_REQUIRED') {
                const studentId = getStudentId();
                setLogin(current => ({ key: current.key + 1, email: studentId ? `${studentId}@${STUDENT_EMAIL_DOMAIN}` : '' }));
                setLoggedIn(false);
                return;
            }
            alert(error.name === 'NotAllowedError' ? 'การสแกนถูกยกเลิก หรือหมดเวลา' : `ยืนยันตัวตนล้มเหลว: ${error.message}`);
        }
    }

    // ---------- Derived view ----------
    const { scans, reviews, problem, online } = attendance;
    const pending = scans.filter(scan => scan.status === 'PENDING').length;
    let networkMessage = '';
    if (!online) {
        networkMessage = pending ? `ออฟไลน์ · รอส่ง ${pending} รายการ` : 'ออฟไลน์ · ยังสแกนเช็คชื่อได้ ระบบจะส่งให้เมื่อมีเน็ต';
    } else if (pending && problem === 'LOGIN') {
        networkMessage = `รอส่ง ${pending} รายการ · กด "ยืนยันตัวตน" ที่หน้าหลักเพื่อส่ง`;
    } else if (pending && problem === 'SERVER') {
        networkMessage = `เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ · รอส่ง ${pending} รายการ ระบบจะลองใหม่อัตโนมัติ`;
    }
    // Trust Score shows this student's latest check-in result; the GPS badge only shows the location.
    const latest = scans.at(-1);
    const goHome = () => openPage('home');

    return (
        <>
            <div className="app-shell">
                <LoginScreen key={login.key} initialEmail={login.email} onLoggedIn={enterApp} />

                <header className="app-header">
                    <button id="btn-back-from-scanner" className="scanner-back-button" type="button" onClick={goHome} aria-label="กลับหน้าหลัก">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6M9 12h12" /></svg>
                    </button>
                    <h1>{PAGE_TITLES[page]}</h1>
                </header>

                <main className="container">
                    <p id="network-status" className="network-status" role="status" hidden={!networkMessage}>{networkMessage}</p>
                    {!secure && (
                        <div id="secure-context-warning" className="info-box">
                            การใช้งานกล้องและ GPS ต้องเปิดเว็บไซต์ผ่าน HTTPS หรือ localhost
                        </div>
                    )}

                    <section className="map-section" aria-label="ตำแหน่ง GPS">
                        <div className="map-frame">
                            <iframe key={map.reload} id="location-map" title="แผนที่ตำแหน่งปัจจุบัน" loading="lazy" src={map.src} />
                            <div className="map-status">
                                <span className="gps-dot" /> GPS:{' '}
                                <span id="geofence-status" style={{ color: badge.color, fontWeight: badge.bold ? 'bold' : 'normal' }}>{badge.text}</span>
                            </div>
                            <button id="btn-get-location" className="map-location-button" onClick={requestGps} disabled={gpsBusy}
                                aria-label="ตรวจสอบตำแหน่ง GPS หนึ่งครั้ง" title="ตรวจสอบตำแหน่ง GPS หนึ่งครั้ง">
                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v2m0 14v2M3 12h2m14 0h2M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" /></svg>
                            </button>
                        </div>
                        <div className="map-attribution">แผนที่ © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div>
                    </section>

                    <ScanSection
                        onScannerPage={page === 'scanner'}
                        onOpenScanner={() => openPage('scanner')}
                        onScanStart={() => setScanResult(null)}
                        onResult={handleQr}
                        onScanError={message => setScanResult({ kind: 'error', message })}
                        result={scanResult}
                        attendanceStatus={attendanceStatus}
                    />

                    <section id="notifications" className="notification-section" aria-labelledby="notifications-title">
                        <h2 id="notifications-title">การแจ้งเตือน</h2>
                        <ul id="notification-list" className="notification-list">
                            {reviews.map(review => (
                                <li key={`${review.session_id}-${review.reviewed_at}`} data-status={review.status}>
                                    <strong>{`${review.course_id} · ${REVIEW_TEXT[review.status] ?? review.status}`}</strong>
                                    <small>
                                        {`เช็คชื่อ ${dateTime(review.scanned_at)}`}
                                        {review.reviewed_at ? ` · ตรวจเมื่อ ${dateTime(review.reviewed_at)}` : ''}
                                    </small>
                                </li>
                            ))}
                        </ul>
                        <p id="notification-empty" hidden={reviews.length > 0}>ยังไม่มีการแจ้งเตือน</p>
                    </section>

                    <section id="biometrics" className="biometrics-section" aria-labelledby="biometrics-title">
                        <h2 id="biometrics-title">Biometrics</h2>
                        <div className="biometric-actions">
                            <button id="btn-verify-bio" className="biometric-button" type="button" onClick={handleBiometricVerify}>
                                <span>ยืนยันตัวตน</span>
                                <span className="biometric-icons" aria-hidden="true">
                                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 11a2 2 0 0 0-2 2c0 3.2-.5 5.5-1.5 7M12 7a6 6 0 0 0-6 6c0 2.2-.3 4.1-1 5.8M12 3a10 10 0 0 0-10 10m10-2a2 2 0 0 1 2 2c0 2.8-.2 5.2-.8 7.2M16.8 19.6c.8-2.1 1.2-4.5 1.2-7.6a6 6 0 0 0-6-6" /></svg>
                                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3m8 0h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 10h.01M15 10h.01M9 15c1.7 1.3 4.3 1.3 6 0" /></svg>
                                </span>
                            </button>
                        </div>
                        <p className="biometric-status" aria-live="polite">สถานะ: <strong id="biometric-status">{biometricStatus}</strong></p>
                    </section>

                    <section id="profile" className="profile-section" aria-label="ข้อมูลส่วนตัว">
                        <dl className="profile-list">
                            <div className="profile-row"><dt>ชื่อ</dt><dd id="profile-name">{profile.name}</dd></div>
                            <div className="profile-row"><dt>อีเมล</dt><dd id="profile-email">{profile.studentId ? `${profile.studentId}@${STUDENT_EMAIL_DOMAIN}` : ''}</dd></div>
                            <div className="profile-row"><dt>รหัสนักศึกษา</dt><dd id="profile-student-id">{profile.studentId}</dd></div>
                        </dl>
                        <div className="profile-history">
                            <div className="profile-history-head"><h2>ประวัติ</h2><span>วันที่</span></div>
                            <ul id="attendance-history" className="attendance-history">
                                {[...scans].reverse().map(scan => {
                                    // Scanned offline and sent on a later day: show both, so it reads as that day's check-in sent late.
                                    const late = scan.syncedAt && new Date(scan.syncedAt).toDateString() !== new Date(scan.scannedAt).toDateString()
                                        ? ` · ส่งย้อนหลัง ${dateTime(scan.syncedAt)}` : '';
                                    return (
                                        <li key={scan.id}>
                                            <span>{scan.courseId || `รอบ ${scan.sessionId.slice(0, 8)}`}</span>
                                            <span>{`${dateTime(scan.scannedAt)} · ${describeScan(scan)}${late}`}</span>
                                        </li>
                                    );
                                })}
                            </ul>
                            <p id="attendance-empty" className="profile-empty" hidden={scans.length > 0}>ยังไม่มีประวัติการเช็คชื่อ</p>
                        </div>
                        <button className="profile-logout" type="button" onClick={logout}>ออกจากระบบ</button>
                        <button className="profile-back" type="button" onClick={goHome}>Back</button>
                    </section>

                    <p className="risk-score" aria-live="polite">
                        Trust Score : <span id="trust-score" data-status={latest?.status ?? ''}>{latest ? describeTrust(latest) : 'รอข้อมูล'}</span>
                    </p>
                </main>

                <nav className="bottom-nav" aria-label="เมนูหลัก">
                    <a href="#home" aria-label="หน้าหลัก" className="nav-item nav-active" onClick={e => { e.preventDefault(); goHome(); }}>
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 11 9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" /></svg>
                    </a>
                    <a href="#notifications" id="nav-notifications" aria-label="การแจ้งเตือน" className={`nav-item${unread ? ' has-unread' : ''}`}
                        onClick={e => { e.preventDefault(); openPage('notifications'); }}>
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" /></svg>
                    </a>
                    <a href="#profile" aria-label="ข้อมูลส่วนตัว" className="nav-item" onClick={e => { e.preventDefault(); openPage('profile'); }}>
                        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
                    </a>
                </nav>
            </div>
            <span id="home" className="home-anchor" aria-hidden="true" />
        </>
    );
}
