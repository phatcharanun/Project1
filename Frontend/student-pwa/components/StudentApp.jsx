'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import FaceSection from './FaceSection';
import LoginScreen from './LoginScreen';
import PrivacyConsent, { PrivacyText } from './PrivacyNotice';
import ScanSection from './ScanSection';
import {
    getStudentId, giveConsent, LOGOUT_PENDING_KEY, STUDENT_EMAIL_DOMAIN, STUDENT_ID_KEY, verifyBiometrics,
    withdrawConsent
} from '@/lib/auth';
import {
    ATTENDANCE_RETRY_MS, attendanceProblemNow, countPendingScans, forgetKeyRegistration, recordAttendance, REVIEWS_SEEN_KEY,
    subscribeAttendance, syncAttendance
} from '@/lib/attendance';
import { deleteFaceTemplate, isFaceEnabled } from '@/lib/face';
import { checkGeofence, DEFAULT_MAP_URL, getPosition, mapUrl } from '@/lib/geofence';
import { dateTime, describeScan, describeTrust, REVIEW_TEXT } from '@/lib/labels';
import { parseAttendanceQr } from '@/lib/qr';

const PAGE_TITLES = {
    home: 'For Students',
    scanner: 'สแกนคิวอาร์โค้ด',
    notifications: 'การแจ้งเตือน',
    profile: 'ข้อมูลส่วนตัว'
};
// A grey panel that fills the screen below the header: the scanner and notifications pages.
const FULL_PANEL = 'mx-auto my-3 w-[calc(100%-24px)] min-h-[calc(100dvh-142px)] rounded-[17px] bg-panel p-[18px]';
const BLACK_BUTTON = 'min-h-12 rounded-lg bg-black px-[1.2rem] py-[0.7rem] text-base text-white hover:bg-[#222]';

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
    const [faceEnabled, setFaceEnabled] = useState(false);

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
        isFaceEnabled().then(setFaceEnabled);
        return () => {
            unsubscribe();
            window.removeEventListener('online', onOnline);
            window.removeEventListener('offline', syncAttendance);
            document.removeEventListener('visibilitychange', onVisible);
            clearInterval(retry);
        };
    }, []);

    // Logged in, but the Privacy Notice is new or changed, or consent was withdrawn on another device.
    const needsConsent = Boolean(loggedIn) && attendance.problem === 'CONSENT';

    // body.logged-out (set before first paint by app/layout.jsx) shows the login or consent screen instead of the app.
    useEffect(() => {
        if (loggedIn !== null) document.body.classList.toggle('logged-out', !loggedIn || needsConsent);
    }, [loggedIn, needsConsent]);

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
        forgetKeyRegistration()
            .catch(error => console.warn('[Attendance] Device key not read:', error))
            .then(syncAttendance);
    }

    async function logout() {
        const pending = await countPendingScans().catch(() => 0);
        const warning = pending ? `มี ${pending} รายการยังไม่ได้ส่ง จะส่งเมื่อกลับมาเข้าสู่ระบบด้วยบัญชีนี้ในเครื่องนี้\n` : '';
        if (confirm(`${warning}ต้องการออกจากระบบใช่หรือไม่?`)) leaveApp();
    }

    function leaveApp() {
        localStorage.removeItem(STUDENT_ID_KEY);
        localStorage.setItem(LOGOUT_PENDING_KEY, '1');
        syncAttendance();
        openPage('home');
        setLoggedIn(false);
    }

    // The OTP login expired: log in again. Queued scans stay and are sent after.
    function loginAgain() {
        const studentId = getStudentId();
        setLogin(current => ({ key: current.key + 1, email: studentId ? `${studentId}@${STUDENT_EMAIL_DOMAIN}` : '' }));
        setLoggedIn(false);
    }

    async function handleConsent() {
        try {
            await giveConsent();
        } catch (error) {
            if (error.code !== 'LOGIN_REQUIRED') throw error;
            loginAgain();
            return;
        }
        setAttendance(current => ({ ...current, problem: null }));
        syncAttendance();
    }

    async function handleWithdraw() {
        if (!confirm('ถอนความยินยอมแล้วจะใช้แอปเช็คชื่อไม่ได้จนกว่าจะยินยอมอีกครั้ง และระบบจะพาคุณออกจากระบบ ข้อมูลที่เก็บไว้ก่อนหน้ายังอยู่\nต้องการถอนความยินยอมใช่หรือไม่?')) return;
        try {
            await withdrawConsent();
            await deleteFaceTemplate(); // The server ended the face consent too.
            leaveApp();
        } catch (error) {
            alert(`ถอนความยินยอมไม่สำเร็จ: ${error.message}`);
        }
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
            if (error.code === 'LOGIN_REQUIRED') {
                loginAgain();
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

    const home = page === 'home';
    const scanner = page === 'scanner';
    const notifications = page === 'notifications';
    const profilePage = page === 'profile';
    const loggedOutHidden = 'in-[.logged-out]:hidden';

    return (
        <>
            <div className={`relative mx-auto min-h-screen w-[min(100%,430px)] bg-white shadow-[0_0_40px_rgb(28_39_34/8%)] in-[.logged-out]:pb-0
                min-[600px]:my-6 min-[600px]:min-h-[min(900px,calc(100vh-48px))] min-[600px]:overflow-hidden min-[600px]:rounded-[18px]
                ${profilePage ? 'pb-0' : 'pb-[calc(74px+env(safe-area-inset-bottom))]'}`}>
                {needsConsent ? (
                    <div className="px-6 py-10 text-center">
                        <PrivacyConsent onAccept={handleConsent}>
                            <button type="button" onClick={logout}
                                className="cursor-pointer px-[1.2rem] py-[0.7rem] text-[0.85rem] text-muted underline">ไม่ยินยอมและออกจากระบบ</button>
                        </PrivacyConsent>
                    </div>
                ) : <LoginScreen key={login.key} initialEmail={login.email} onLoggedIn={enterApp} />}

                <header className={`relative grid h-16 place-items-center bg-white text-ink ${loggedOutHidden}`}>
                    <button id="btn-back-from-scanner" type="button" onClick={goHome} aria-label="กลับหน้าหลัก" hidden={home}
                        className="absolute left-3 top-3.5 grid size-9 cursor-pointer place-items-center rounded-full text-ink hover:bg-[#f0f2f1]">
                        <svg className="icon w-[22px]" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6M9 12h12" /></svg>
                    </button>
                    <h1 className="text-[1.15rem] font-[650]">{PAGE_TITLES[page]}</h1>
                </header>

                <main className={`block w-full ${loggedOutHidden}`}>
                    <p id="network-status" role="status" hidden={!networkMessage}
                        className="mx-3 mb-2 rounded-lg bg-[#fff4d6] px-3 py-2 text-xs text-[#6b4e00]">{networkMessage}</p>
                    {!secure && (
                        <div id="secure-context-warning" className="my-2 rounded-lg border-l-4 border-[#2563eb] bg-white p-2 text-[0.72rem]">
                            การใช้งานกล้องและ GPS ต้องเปิดเว็บไซต์ผ่าน HTTPS หรือ localhost
                        </div>
                    )}

                    <section className="px-3" aria-label="ตำแหน่ง GPS" hidden={!home}>
                        <div className="relative h-[110px] overflow-hidden rounded-[11px] bg-[#e5ece8]">
                            <iframe key={map.reload} id="location-map" title="แผนที่ตำแหน่งปัจจุบัน" loading="lazy" src={map.src}
                                className={`block h-[calc(100%+64px)] w-full border-0 ${online ? '' : 'invisible'}`} />
                            <div className="absolute left-2 top-2 max-w-[calc(100%-56px)] rounded-[5px] bg-white/92 px-[7px] py-[3px] text-[0.67rem] font-[650]">
                                <span className="mr-[3px] inline-block size-[7px] rounded-full bg-[#72c5a2] align-[1px]" /> GPS:{' '}
                                <span id="geofence-status" style={{ color: badge.color, fontWeight: badge.bold ? 'bold' : 'normal' }}>{badge.text}</span>
                            </div>
                            <button id="btn-get-location" onClick={requestGps} disabled={gpsBusy}
                                className="absolute bottom-2 right-2 grid size-[34px] cursor-pointer place-items-center rounded-full bg-white text-mint-deep shadow-[0_2px_8px_rgb(0_0_0/14%)]"
                                aria-label="ตรวจสอบตำแหน่ง GPS หนึ่งครั้ง" title="ตรวจสอบตำแหน่ง GPS หนึ่งครั้ง">
                                <svg className="icon w-5" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v2m0 14v2M3 12h2m14 0h2M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" /></svg>
                            </button>
                        </div>
                        <div className="px-[3px] pt-[3px] text-[0.6rem] text-muted">แผนที่ © <a className="underline" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div>
                    </section>

                    <ScanSection
                        hidden={notifications || profilePage}
                        panelClass={FULL_PANEL}
                        onScannerPage={scanner}
                        onOpenScanner={() => openPage('scanner')}
                        onScanStart={() => setScanResult(null)}
                        onResult={handleQr}
                        onScanError={message => setScanResult({ kind: 'error', message })}
                        result={scanResult}
                        attendanceStatus={attendanceStatus}
                    />

                    <section id="notifications" className={FULL_PANEL} aria-labelledby="notifications-title" hidden={!notifications}>
                        <h2 id="notifications-title" className="text-base">การแจ้งเตือน</h2>
                        <ul id="notification-list" className="mt-3">
                            {reviews.map(review => (
                                <li key={`${review.session_id}-${review.reviewed_at}`} data-status={review.status}
                                    className="mb-2 grid gap-1 rounded-xl border-l-4 border-muted bg-white p-3 data-[status=PASSED]:border-green-600 data-[status=REJECTED]:border-red-600">
                                    <strong>{`${review.course_id} · ${REVIEW_TEXT[review.status] ?? review.status}`}</strong>
                                    <small className="text-muted">
                                        {`เช็คชื่อ ${dateTime(review.scanned_at)}`}
                                        {review.reviewed_at ? ` · ตรวจเมื่อ ${dateTime(review.reviewed_at)}` : ''}
                                    </small>
                                </li>
                            ))}
                        </ul>
                        <p id="notification-empty" className="mt-5 text-center text-muted" hidden={reviews.length > 0}>ยังไม่มีการแจ้งเตือน</p>
                    </section>

                    <section id="biometrics" aria-labelledby="biometrics-title" hidden={!home}
                        className="mx-auto mt-2 w-[min(calc(100%-72px),300px)] rounded-[17px] bg-panel px-[19px] pb-2.5 pt-[11px]">
                        <h2 id="biometrics-title" className="mb-1.5 text-center text-[0.78rem] font-bold italic">Biometrics</h2>
                        <div className="mt-[7px] grid gap-[7px]">
                            <button id="btn-verify-bio" type="button" onClick={handleBiometricVerify}
                                className="flex min-h-[38px] w-full cursor-pointer items-center justify-between gap-[9px] rounded-full bg-white px-[13px] text-[0.74rem] font-[650] text-[#262a28] transition hover:-translate-y-px hover:brightness-97">
                                <span>ยืนยันตัวตน</span>
                                <span className="flex items-center gap-2" aria-hidden="true">
                                    <svg className="icon size-[22px]" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 11a2 2 0 0 0-2 2c0 3.2-.5 5.5-1.5 7M12 7a6 6 0 0 0-6 6c0 2.2-.3 4.1-1 5.8M12 3a10 10 0 0 0-10 10m10-2a2 2 0 0 1 2 2c0 2.8-.2 5.2-.8 7.2M16.8 19.6c.8-2.1 1.2-4.5 1.2-7.6a6 6 0 0 0-6-6" /></svg>
                                    <svg className="icon size-[22px]" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3m8 0h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 10h.01M15 10h.01M9 15c1.7 1.3 4.3 1.3 6 0" /></svg>
                                </span>
                            </button>
                        </div>
                        <p className="mt-1.5 text-[0.62rem]" aria-live="polite">สถานะ: <strong id="biometric-status" className="font-[550]">{biometricStatus}</strong></p>
                    </section>

                    {/* Provider 2 (PoC). Rendered on the home page only: leaving it stops the front camera. */}
                    {faceEnabled && loggedIn && home && <FaceSection onLoginRequired={loginAgain} />}

                    <section id="profile" className="flex min-h-[calc(100dvh-64px)] flex-col text-[0.85rem]" aria-label="ข้อมูลส่วนตัว" hidden={!profilePage}>
                        <dl>
                            <ProfileRow label="ชื่อ" id="profile-name">{profile.name}</ProfileRow>
                            <ProfileRow label="อีเมล" id="profile-email">{profile.studentId ? `${profile.studentId}@${STUDENT_EMAIL_DOMAIN}` : ''}</ProfileRow>
                            <ProfileRow label="รหัสนักศึกษา" id="profile-student-id">{profile.studentId}</ProfileRow>
                        </dl>
                        <div className="border-b border-[#ececec] pb-3">
                            <div className={PROFILE_GRID}><h2 className="text-[0.8rem] font-medium">ประวัติ</h2><span>วันที่</span></div>
                            <ul id="attendance-history">
                                {[...scans].reverse().map(scan => {
                                    // Scanned offline and sent on a later day: show both, so it reads as that day's check-in sent late.
                                    const late = scan.syncedAt && new Date(scan.syncedAt).toDateString() !== new Date(scan.scannedAt).toDateString()
                                        ? ` · ส่งย้อนหลัง ${dateTime(scan.syncedAt)}` : '';
                                    return (
                                        <li key={scan.id} className="grid grid-cols-[96px_1fr] px-4 py-1.5 wrap-anywhere">
                                            <span>{scan.courseId || `รอบ ${scan.sessionId.slice(0, 8)}`}</span>
                                            <span>{`${dateTime(scan.scannedAt)} · ${describeScan(scan)}${late}`}</span>
                                        </li>
                                    );
                                })}
                            </ul>
                            <p id="attendance-empty" className="pl-28 pr-4 pt-1 text-muted" hidden={scans.length > 0}>ยังไม่มีประวัติการเช็คชื่อ</p>
                        </div>
                        <details className="border-b border-[#ececec] p-4">
                            <summary className="cursor-pointer text-[0.8rem] font-medium">ประกาศความเป็นส่วนตัวและความยินยอม</summary>
                            <div className="mt-3"><PrivacyText /></div>
                            <button type="button" onClick={handleWithdraw}
                                className="mt-3 cursor-pointer py-2 text-[0.8rem] text-[#b42318] underline">ถอนความยินยอม</button>
                        </details>
                        <button type="button" onClick={logout}
                            className="mt-auto cursor-pointer self-start p-4 text-[0.8rem] text-ink hover:text-[#b42318]">ออกจากระบบ</button>
                        <button type="button" onClick={goHome}
                            className={`mx-4 mb-[calc(16px+env(safe-area-inset-bottom))] cursor-pointer ${BLACK_BUTTON}`}>Back</button>
                    </section>

                    <p className="mx-3 mb-3 mt-4 text-[0.69rem]" aria-live="polite" hidden={!home}>
                        Trust Score : <span id="trust-score" data-status={latest?.status ?? ''}
                            className="text-muted data-[status=FAILED]:text-red-700 data-[status=FLAGGED]:text-amber-700 data-[status=PASSED]:text-green-700">
                            {latest ? describeTrust(latest) : 'รอข้อมูล'}
                        </span>
                    </p>
                </main>

                <nav aria-label="เมนูหลัก" hidden={profilePage}
                    className={`absolute inset-x-0 bottom-0 flex h-[calc(58px+env(safe-area-inset-bottom))] items-start justify-around border-t border-[#f0f1f0] bg-white/97 px-6 pb-[env(safe-area-inset-bottom)] pt-[9px]
                        max-[599px]:fixed max-[599px]:left-1/2 max-[599px]:right-auto max-[599px]:w-[min(100%,430px)] max-[599px]:-translate-x-1/2 ${loggedOutHidden}`}>
                    <a href="#home" aria-label="หน้าหลัก" className={NAV_ITEM} onClick={e => { e.preventDefault(); goHome(); }}>
                        {/* Filled: the home page is the app's main page. */}
                        <svg className="icon size-[21px] fill-current stroke-[1.3]" viewBox="0 0 24 24" aria-hidden="true"><path d="m3 11 9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" /></svg>
                    </a>
                    <a href="#notifications" id="nav-notifications" aria-label="การแจ้งเตือน"
                        className={`${NAV_ITEM} ${unread ? "relative after:absolute after:right-[calc(50%-14px)] after:top-2 after:size-[9px] after:rounded-full after:bg-red-600 after:content-['']" : ''}`}
                        onClick={e => { e.preventDefault(); openPage('notifications'); }}>
                        <svg className="icon size-[21px]" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" /></svg>
                    </a>
                    <a href="#profile" aria-label="ข้อมูลส่วนตัว" className={NAV_ITEM} onClick={e => { e.preventDefault(); openPage('profile'); }}>
                        <svg className="icon size-[21px]" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
                    </a>
                </nav>
            </div>
            <span id="home" className="absolute top-0" aria-hidden="true" />
        </>
    );
}

const NAV_ITEM = 'grid h-9 w-[42px] place-items-center text-[#333a36]';
const PROFILE_GRID = 'grid min-h-12 grid-cols-[96px_1fr] items-center px-4 text-left';

function ProfileRow({ label, id, children }) {
    return (
        <div className={`${PROFILE_GRID} border-b border-[#ececec]`}>
            <dt className="text-[0.8rem] font-medium">{label}</dt>
            <dd id={id} className="wrap-anywhere">{children}</dd>
        </div>
    );
}
