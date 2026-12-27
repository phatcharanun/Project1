'use client';

// Page 4: anomaly review. FLAGGED/REJECTED check-ins and shared phones of this teacher's courses;
// the teacher approves or rejects them, and the student sees the decision in the app's notifications.
import { useCallback, useEffect, useState } from 'react';
import { api, loadFailed } from '@/lib/api';
import { lateText, REASON_TEXT, STATUS_TEXT, timeText } from '@/lib/labels';
import { statusClass, ui } from '@/lib/ui';

const FILTERS = [
    ['all', 'ทั้งหมด', () => true],
    ['pending', 'รอตรวจสอบ', row => row.status === 'FLAGGED' && !row.override_by],
    ['shared', 'อุปกรณ์ซ้ำ', row => row.is_shared_device],
    ['location', 'ตำแหน่งผิด', row => row.reasons.includes('GEOFENCE') || row.reasons.includes('TRAVEL')],
    ['qr', 'แคปจอ QR', row => row.reasons.includes('QR')]
];
const STATS = [['total', 'ความผิดปกติ'], ['shared_device', 'อุปกรณ์ซ้ำ'], ['qr', 'แคปจอ QR'], ['pending', 'รอการตรวจสอบ']];

export default function ReviewPage() {
    const [data, setData] = useState(null);
    const [filter, setFilter] = useState('all');
    const [error, setError] = useState('');

    const load = useCallback(() => api('/anomalies').then(setData), []);
    useEffect(() => { load().catch(loadFailed); }, [load]);

    async function review(row, status) {
        const name = row.name ?? row.student_id;
        const text = status === 'PASSED' ? 'อนุมัติให้ผ่าน (เปลี่ยนกลับไม่ได้)' : 'ตัดสินว่าไม่ผ่าน';
        if (!confirm(`${text}: ${name} วิชา ${row.course_id}?`)) return;
        try {
            await api(`/attendance/${row.log_id}/review`, { method: 'POST', body: JSON.stringify({ status }) });
            setError('');
            await load();
        } catch (err) {
            setError(`บันทึกไม่ได้: ${err.message}`);
        }
    }

    const rows = (data?.anomalies ?? []).filter(FILTERS.find(([key]) => key === filter)[2]);
    return (
        <main className={ui.page}>
            <h1 className={ui.h1}>ข้อมูลความผิดปกติของการเช็คชื่อ</h1>
            <div className="mb-4 grid grid-cols-2 gap-4 md:grid-cols-4">
                {STATS.map(([key, label]) => (
                    <div key={key} className="rounded-lg border border-gray-200 bg-white p-4 text-center">
                        <span className="block text-lg font-bold">{label}</span>
                        <strong className="mt-1 block text-4xl">{data?.summary[key] ?? 0}</strong>
                    </div>
                ))}
            </div>
            <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="กรองรายการ">
                {FILTERS.map(([key, label]) => (
                    <button key={key} type="button" className={ui.filter} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>
                ))}
            </div>
            <div className={ui.tableCard}>
                <table className={ui.table}>
                    <thead>
                        <tr><th>เวลา</th><th>นักเรียน</th><th>ประเภท</th><th>Risk</th><th>สถานะ</th><th>แก้ไขข้อมูล</th></tr>
                    </thead>
                    <tbody>{rows.map(row => <ReviewRow key={row.log_id} row={row} onReview={review} />)}</tbody>
                </table>
                {rows.length === 0 && <p className={`${ui.muted} p-3 text-center`}>ไม่มีรายการ</p>}
            </div>
            <p className={ui.error} role="alert">{error}</p>
        </main>
    );
}

function ReviewRow({ row, onReview }) {
    const date = new Date(row.scanned_at);
    const types = [...row.reasons.map(reason => REASON_TEXT[reason] ?? reason),
        ...(row.is_shared_device ? ['อุปกรณ์ใช้ร่วมกับนักเรียนคนอื่น'] : [])];
    const name = row.name ?? row.student_id;
    const late = lateText(row);
    return (
        <tr>
            <td>
                <div>{timeText(date)}</div>
                <div className={ui.meta}>{`${date.toLocaleDateString('th-TH')} · ${row.course_id}`}</div>
                {late && <div className={ui.meta}>{late}</div>}
            </td>
            <td>
                <div className="flex items-center gap-2.5">
                    <span className={ui.avatar} aria-hidden="true">{name.slice(0, 1)}</span>
                    <span><div>{name}</div><div className={ui.meta}>{`${row.email} · ${row.student_id}`}</div></span>
                </div>
            </td>
            <td>{types.join(', ') || '—'}</td>
            <td>{row.risk_score.toFixed(2)}</td>
            <td>
                <span className={statusClass(row.status)}>{STATUS_TEXT[row.status] ?? row.status}</span>
                {row.override_by && <div className={`${ui.meta} mt-1`}>{`ตรวจแล้วโดย ${row.override_by}`}</div>}
            </td>
            <td>
                {/* A PASSED check-in may already be sent to Student 360, so it cannot be changed back. */}
                {row.status === 'PASSED' ? <span className={ui.muted}>—</span> : (
                    <div className="flex gap-1.5">
                        <button type="button" className={`${ui.action} ${ui.approve}`} onClick={() => onReview(row, 'PASSED')}>อนุมัติ</button>
                        {row.status !== 'REJECTED' && (
                            <button type="button" className={`${ui.action} ${ui.reject}`} onClick={() => onReview(row, 'REJECTED')}>ไม่ผ่าน</button>
                        )}
                    </div>
                )}
            </td>
        </tr>
    );
}
