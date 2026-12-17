'use client';

// Page 2: Dynamic QR + live check-ins over the WebSocket /api/teacher/ws (Backend/src/modules/teacher/teacher.gateway.ts).
import { useEffect, useState } from 'react';
import { api, TOKEN_KEY } from '@/lib/api';
import { ui } from '@/lib/ui';
import ExportButton from './ExportButton';
import PersonList from './PersonList';

// The server sends the check-in list every 3 s (ATTENDANCE_PUSH_MS): this long without a message means the
// connection is gone, which the browser itself may not report for minutes.
const SILENCE_MS = 8000;

export default function ClassPage({ course, onSession }) {
    const [sessionId, setSessionId] = useState(course.open_session_id);
    const [open, setOpen] = useState(false);
    const [qr, setQr] = useState(null); // { svg, expiresAt }
    const [attendance, setAttendance] = useState(null);
    const [error, setError] = useState('');
    const [lost, setLost] = useState(false);
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        if (!sessionId) return undefined;
        let socket = null;
        let retry = null;
        let silence = null;
        const detach = () => {
            clearTimeout(retry);
            clearTimeout(silence);
            socket.onmessage = null;
            socket.onclose = null;
            socket.close();
        };
        // Dropped connection (Wi-Fi blip): warn instead of leaving an expired QR on screen, and try again.
        const drop = () => {
            detach();
            setLost(true);
            retry = setTimeout(connect, 3000);
        };
        const connect = () => {
            const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/teacher/ws`);
            socket = ws;
            silence = setTimeout(drop, SILENCE_MS);
            ws.onopen = () => ws.send(JSON.stringify({ token: sessionStorage.getItem(TOKEN_KEY), session_id: sessionId }));
            ws.onmessage = event => {
                const message = JSON.parse(event.data);
                setLost(false);
                clearTimeout(silence);
                silence = setTimeout(drop, SILENCE_MS);
                if (message.type === 'qr') {
                    setError('');
                    setQr({ svg: message.svg, expiresAt: message.expires_at });
                    setOpen(true);
                } else if (message.type === 'attendance') {
                    setAttendance(message.attendance);
                } else if (message.type === 'closed') {
                    setOpen(false);
                } else if (message.type === 'error') {
                    setError(`เชื่อมต่อไม่ได้: ${message.error}`);
                    // Refused (login, session): trying again gives the same answer.
                    if (message.error !== 'INTERNAL_SERVER_ERROR') {
                        detach();
                        setOpen(false);
                    }
                }
            };
            ws.onclose = drop;
        };
        connect();
        window.addEventListener('offline', drop);
        return () => {
            window.removeEventListener('offline', drop);
            detach();
        };
    }, [sessionId]);

    async function start() {
        setError('');
        try {
            const { session_id: id } = await api('/sessions', {
                method: 'POST', body: JSON.stringify({ course_code: course.course_code })
            });
            setSessionId(id);
            onSession(course.course_code, id);
        } catch (err) {
            setError(`เปิดรอบไม่ได้: ${err.message}`);
        }
    }

    async function close() {
        if (!confirm(`ปิดรอบเช็คชื่อ ${course.course_code}? นักศึกษาจะสแกนเพิ่มไม่ได้อีก`)) return;
        try {
            await api(`/sessions/${sessionId}/close`, { method: 'POST' });
            setOpen(false);
            onSession(course.course_code, null);
        } catch (err) {
            setError(`ปิดรอบไม่ได้: ${err.message}`);
        }
    }

    const people = attendance ?? [];
    const present = people.filter(person => person.status !== 'REJECTED').length;
    const flagged = people.filter(person => person.status === 'FLAGGED').length;
    const clock = new Date(now);

    return (
        <main className={`${ui.page} grid gap-8 md:grid-cols-[minmax(280px,420px)_1fr]`}>
            <section>
                <h1 className={ui.h1}>{`รายวิชา ${course.course_code} ${course.course_name}`}</h1>
                <div aria-live="polite"
                    className={`${ui.card} grid aspect-square place-items-center p-2 [&_svg]:size-full [&_svg]:bg-white ${open || lost ? '' : 'opacity-30'}`}>
                    {lost ? (
                        <div role="alert" className="p-4 text-center text-red-700">
                            <p className="text-2xl font-bold">⚠ ไม่มีการเชื่อมต่ออินเทอร์เน็ต</p>
                            <p className="mt-2">ซ่อน QR ไว้เพราะหมดอายุแล้ว กำลังเชื่อมต่อใหม่อัตโนมัติ...</p>
                        </div>
                    ) : qr
                        // SVG made by the server's qrcode library, no user text in it.
                        ? <div className="size-full" dangerouslySetInnerHTML={{ __html: qr.svg }} />
                        : <p className={ui.muted}>กด Start Session เพื่อเปิดเช็คชื่อ</p>}
                </div>
                <p className={`${ui.muted} text-center`}>
                    {open && qr && !lost ? `QR ใหม่ใน ${Math.max(Math.ceil((qr.expiresAt - now) / 1000), 0)} วินาที` : ''}
                </p>
                <div className="flex gap-3">
                    <button type="button" className={ui.button} disabled={open} onClick={start}>Start Session</button>
                    <button type="button" className={ui.danger} disabled={!open} onClick={close}>Close Session</button>
                </div>
                <a href={`#/members/${course.course_code}`} className={`${ui.button} mt-3`}>ข้อมูลสมาชิก</a>
                <p className={ui.error} role="alert">{error}</p>
            </section>
            <section>
                <div className={ui.card}>
                    <h2 className={ui.h2}>Time</h2>
                    <p className="m-0 text-5xl font-bold">{clock.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}</p>
                    <p className={ui.muted}>{clock.toLocaleDateString('th-TH')}</p>
                    <p className={ui.muted}>{open ? 'กำลังเปิดรับเช็คชื่อ' : sessionId ? 'ปิดรอบเช็คชื่อแล้ว' : ''}</p>
                </div>
                <div className={ui.card}>
                    <div className="flex items-start justify-between">
                        <h2 className={ui.h2}>
                            สมาชิก{' '}
                            <span className={ui.muted}>{attendance ? `${present}/${course.total_students}${flagged ? ` · ⚠ ${flagged}` : ''}` : ''}</span>
                        </h2>
                        <ExportButton course={course} people={people} />
                    </div>
                    <PersonList people={people} />
                </div>
            </section>
        </main>
    );
}
