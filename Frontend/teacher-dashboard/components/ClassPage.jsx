'use client';

// Page 2: Dynamic QR + live check-ins over the WebSocket /api/teacher/ws (Backend/src/modules/teacher/teacher.gateway.ts).
import { useEffect, useState } from 'react';
import { api, TOKEN_KEY } from '@/lib/api';
import { ui } from '@/lib/ui';
import PersonList from './PersonList';

export default function ClassPage({ course, onSession }) {
    const [sessionId, setSessionId] = useState(course.open_session_id);
    const [open, setOpen] = useState(false);
    const [qr, setQr] = useState(null); // { svg, expiresAt }
    const [attendance, setAttendance] = useState(null);
    const [error, setError] = useState('');
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        if (!sessionId) return undefined;
        let socket = null;
        let retry = null;
        const connect = () => {
            const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/teacher/ws`);
            socket = ws;
            ws.onopen = () => ws.send(JSON.stringify({ token: sessionStorage.getItem(TOKEN_KEY), session_id: sessionId }));
            ws.onmessage = event => {
                const message = JSON.parse(event.data);
                if (message.type === 'qr') {
                    setQr({ svg: message.svg, expiresAt: message.expires_at });
                    setOpen(true);
                } else if (message.type === 'attendance') {
                    setAttendance(message.attendance);
                } else if (message.type === 'closed') {
                    setOpen(false);
                } else if (message.type === 'error') {
                    setError(`เชื่อมต่อไม่ได้: ${message.error}`);
                }
            };
            // Reconnect after a dropped connection (Wi-Fi blip) while this page is open.
            ws.onclose = () => { retry = setTimeout(connect, 3000); };
        };
        connect();
        return () => {
            clearTimeout(retry);
            socket.onclose = null;
            socket.close();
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
                    className={`${ui.card} grid aspect-square place-items-center p-2 [&_svg]:size-full [&_svg]:bg-white ${open ? '' : 'opacity-30'}`}>
                    {qr
                        // SVG made by the server's qrcode library, no user text in it.
                        ? <div className="size-full" dangerouslySetInnerHTML={{ __html: qr.svg }} />
                        : <p className={ui.muted}>กด Start Session เพื่อเปิดเช็คชื่อ</p>}
                </div>
                <p className={`${ui.muted} text-center`}>
                    {open && qr ? `QR ใหม่ใน ${Math.max(Math.ceil((qr.expiresAt - now) / 1000), 0)} วินาที` : ''}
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
                    <h2 className={ui.h2}>
                        สมาชิก{' '}
                        <span className={ui.muted}>{attendance ? `${present}/${course.total_students}${flagged ? ` · ⚠ ${flagged}` : ''}` : ''}</span>
                    </h2>
                    <PersonList people={people} />
                </div>
            </section>
        </main>
    );
}
