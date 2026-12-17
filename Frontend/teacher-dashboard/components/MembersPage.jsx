'use client';

// Page 3: who checked in to one session of a course, any session picked from the list.
import { useEffect, useState } from 'react';
import { api, loadFailed } from '@/lib/api';
import { sessionLabel } from '@/lib/labels';
import { ui } from '@/lib/ui';
import ExportButton from './ExportButton';
import PersonList from './PersonList';

export default function MembersPage({ course, lastSession }) {
    const [sessions, setSessions] = useState(null);
    const [picked, setPicked] = useState(null);
    const [people, setPeople] = useState([]);

    useEffect(() => {
        api(`/courses/${encodeURIComponent(course.course_code)}/sessions`).then(data => {
            setSessions(data.sessions);
            // The session open on page 2, else the newest one anyone checked in to, else the newest.
            const current = data.sessions.find(session => session.session_id === lastSession)
                ?? data.sessions.find(session => session.checked_in > 0) ?? data.sessions[0];
            setPicked(current?.session_id ?? null);
        }).catch(loadFailed);
    }, [course.course_code, lastSession]);

    useEffect(() => {
        setPeople([]); // The export must never put the previous session's list in this session's file.
        if (!picked) return;
        api(`/sessions/${picked}`).then(data => setPeople(data.attendance))
            .catch(loadFailed);
    }, [picked]);

    const present = people.filter(person => person.status !== 'REJECTED').length;
    return (
        <main className={ui.page}>
            <h1 className={ui.h1}>ข้อมูลสมาชิก <span className={ui.muted}>{`${course.course_code} ${course.course_name}`}</span></h1>
            <div className={ui.card}>
                <div className="flex flex-wrap items-baseline gap-6">
                    <h2 className={`${ui.h2} mr-auto`}>สมาชิก</h2>
                    <label className="flex items-center gap-2 text-gray-600">รอบ
                        <select className="rounded-md border border-gray-300 bg-white px-2 py-1.5" disabled={!sessions?.length}
                            value={picked ?? ''} onChange={e => setPicked(e.target.value)}>
                            {sessions?.length === 0 && <option value="">ยังไม่มีรอบเช็คชื่อ</option>}
                            {sessions?.map(session => <option key={session.session_id} value={session.session_id}>{sessionLabel(session)}</option>)}
                        </select>
                    </label>
                    <span>มา <strong>{present}</strong></span>
                    <span>ขาด <strong>{Math.max(course.total_students - present, 0)}</strong></span>
                    <ExportButton course={course} people={people}
                        at={sessions?.find(session => session.session_id === picked)?.opens_at} />
                </div>
                <PersonList people={people} empty="ยังไม่มีผู้เช็คชื่อ" />
                <p className={ui.muted}>"ขาด" = จำนวนนักศึกษาทั้งหมดของวิชา ลบผู้ที่เช็คชื่อแล้ว (ยังไม่มีรายชื่อทั้งห้องจาก Student 360)</p>
            </div>
            <a href={`#/class/${course.course_code}`} className={`${ui.button} mt-3`}>กลับไปหน้า QR</a>
        </main>
    );
}
