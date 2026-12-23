'use client';

// Admin pages: #/admin/geofence (classroom polygon per course, drawn on geojson.io), #/admin/geofence2 (the same, placed on a map),
// #/admin/risk (risk weights),
// #/admin/devices (student device reset), #/admin/audit (audit log). Talks to /api/admin (Backend/src/modules/admin/admin.controller.ts).
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { ACTION_TEXT, adminError, areaText, dateTimeText, FACTOR_TEXT, mapUrl, STATUS_TEXT } from '@/lib/labels';
import { statusClass, ui } from '@/lib/ui';
import GeofenceMapPage from './GeofenceMapPage';

const admin = (path, options = {}) => api(path, options, 'admin');

// Runs load() on mount and whenever it changes; a failure shows in the page's error line.
function useLoad(load, setError, verb = 'โหลดไม่ได้') {
    useEffect(() => {
        load().catch(error => setError(`${verb}: ${adminError(error)}`));
    }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
}

const MapLink = ({ polygon }) => (
    <a href={mapUrl(polygon)} target="_blank" rel="noopener noreferrer"
        className={`${ui.action} text-blue-700 no-underline`}>ดูบนแผนที่</a>
);
const ErrorLine = ({ text }) => <p className={ui.error} role="alert">{text}</p>;

// ---------- Geofence ----------
function GeofencePage() {
    const [data, setData] = useState(null);
    const [editing, setEditing] = useState(null);
    const [json, setJson] = useState('');
    const [error, setError] = useState('');
    const editor = useRef(null);

    const load = useCallback(() => admin('/courses').then(setData), []);
    useLoad(load, setError);

    function edit(course) {
        setEditing(course);
        setJson(course.geofence ? JSON.stringify(course.geofence.polygon, null, 2) : '');
        setError('');
        setTimeout(() => {
            editor.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            editor.current?.querySelector('textarea').focus({ preventScroll: true });
        });
    }

    async function save(event) {
        event.preventDefault();
        setError('');
        let geojson;
        try {
            geojson = JSON.parse(json);
        } catch {
            setError('JSON ไม่ถูกต้อง คัดลอกจากแผงด้านขวาของ geojson.io ทั้งหมด');
            return;
        }
        try {
            const saved = await admin(`/courses/${encodeURIComponent(editing.course_code)}/geofence`,
                { method: 'PUT', body: JSON.stringify({ geojson }) });
            setEditing(null);
            await load();
            alert(`บันทึกขอบเขต ${saved.course_code} แล้ว (${areaText(saved.area_m2)})`);
        } catch (err) {
            setError(`บันทึกไม่ได้: ${adminError(err)}`);
        }
    }

    async function clear(course) {
        if (!confirm(`ให้ ${course.course_code} กลับไปใช้ขอบเขตเริ่มต้น?`)) return;
        try {
            await admin(`/courses/${encodeURIComponent(course.course_code)}/geofence`, { method: 'DELETE' });
            await load();
        } catch (err) {
            setError(`บันทึกไม่ได้: ${adminError(err)}`);
        }
    }

    const fallback = data?.default_geofence;
    return (
        <main className={ui.page}>
            <h1 className={ui.h1}>ขอบเขตพื้นที่ห้องเรียน (Geofence)</h1>
            <div className={ui.card}>
                <h2 className={ui.h2}>วิธีกำหนดขอบเขต</h2>
                <ol className="mb-2 list-decimal pl-5 leading-loose">
                    <li>เปิด <a href="https://geojson.io" target="_blank" rel="noopener noreferrer" className="text-blue-600">geojson.io</a> ซูมไปที่ห้องเรียน แล้ววาดกรอบด้วยเครื่องมือ Polygon หรือ Rectangle</li>
                    <li>คัดลอก JSON ทั้งหมดจากแผงด้านขวา</li>
                    <li>กด "กำหนดขอบเขต" ที่รายวิชา แล้ววาง JSON ในช่อง จากนั้นกดบันทึก</li>
                </ol>
                <p className={ui.muted}>
                    ขอบเขตใหม่ใช้กับรอบเช็คชื่อที่เปิดหลังบันทึก รอบที่เปิดอยู่แล้วใช้ขอบเขตเดิม · วิชาที่ไม่กำหนดใช้ขอบเขตเริ่มต้น{' '}
                    {fallback && <>({areaText(fallback.area_m2)} · <a href={mapUrl(fallback.polygon)} target="_blank" rel="noopener noreferrer" className="text-blue-600">ดูบนแผนที่</a>)</>}
                </p>
            </div>
            <div className={ui.tableCard}>
                <table className={ui.table}>
                    <thead><tr><th>รายวิชา</th><th>ผู้สอน</th><th>ห้อง / เวลา</th><th>ขอบเขต</th><th>จัดการ</th></tr></thead>
                    <tbody>
                        {data?.courses.map(course => {
                            const own = course.geofence;
                            return (
                                <tr key={course.course_code}>
                                    <td><strong>{course.course_code}</strong><div className={ui.meta}>{`${course.course_name} · sec ${course.section}`}</div></td>
                                    <td>{course.teacher_name ?? '—'}</td>
                                    <td>{`${course.room_name} · ${course.start_time}-${course.end_time}`}</td>
                                    <td>
                                        {own ? (
                                            <span>
                                                <span className={statusClass('PASSED')}>กำหนดเอง</span>
                                                <div className={ui.meta}>{`${areaText(own.area_m2)} · ${own.updated_by} · ${dateTimeText(own.updated_at)}`}</div>
                                            </span>
                                        ) : <span className={ui.muted}>ค่าเริ่มต้น</span>}
                                    </td>
                                    <td>
                                        <div className="flex gap-1.5">
                                            <button type="button" className={ui.action} onClick={() => edit(course)}>กำหนดขอบเขต</button>
                                            {own && <MapLink polygon={own.polygon} />}
                                            {own && <button type="button" className={`${ui.action} ${ui.reject}`} onClick={() => clear(course)}>ใช้ค่าเริ่มต้น</button>}
                                        </div>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            {editing && (
                <form ref={editor} className={`${ui.card} grid gap-3`} onSubmit={save}>
                    <h2 className={ui.h2}>กำหนดขอบเขต <span>{`${editing.course_code} ${editing.course_name}`}</span></h2>
                    <label htmlFor="geo-json">GeoJSON จาก geojson.io</label>
                    <textarea id="geo-json" rows={10} spellCheck={false} required value={json} onChange={e => setJson(e.target.value)}
                        placeholder='{"type":"FeatureCollection","features":[...]}'
                        className="w-full resize-y rounded-md border border-gray-300 p-2.5 font-mono text-[.85rem] leading-snug" />
                    <div className="flex gap-3">
                        <button type="submit" className={ui.button}>บันทึกขอบเขต</button>
                        <button type="button" className={ui.secondary} onClick={() => setEditing(null)}>ยกเลิก</button>
                    </div>
                </form>
            )}
            <ErrorLine text={error} />
        </main>
    );
}

// ---------- Risk weights ----------
function RiskPage() {
    const [factors, setFactors] = useState([]);
    const [error, setError] = useState('');

    const load = useCallback(() => admin('/risk').then(data => setFactors(data.factors.map(row => ({ ...row, weight: String(row.weight) })))), []);
    useLoad(load, setError);

    const change = (factor, patch) => setFactors(rows => rows.map(row => (row.factor === factor ? { ...row, ...patch } : row)));

    async function save(event) {
        event.preventDefault();
        setError('');
        if (!confirm('บันทึกเกณฑ์ความเสี่ยง? มีผลกับการเช็คชื่อครั้งถัดไปของทุกวิชา')) return;
        try {
            await admin('/risk', {
                method: 'PUT',
                body: JSON.stringify({
                    factors: factors.map(row => ({ factor: row.factor, weight: Math.round(Number(row.weight) * 100) / 100, soft: row.soft }))
                })
            });
            await load();
            alert('บันทึกเกณฑ์แล้ว');
        } catch (err) {
            setError(`บันทึกไม่ได้: ${adminError(err)}`);
        }
    }

    const sum = factors.reduce((total, row) => total + (Number(row.weight) || 0), 0);
    const field = 'rounded-md border border-gray-300 bg-white px-2 py-1.5';
    return (
        <main className={ui.page}>
            <h1 className={ui.h1}>เกณฑ์คะแนนความเสี่ยง (Risk)</h1>
            <form className={ui.tableCard} onSubmit={save}>
                <table className={ui.table}>
                    <thead><tr><th>เงื่อนไข</th><th>น้ำหนัก (0–1)</th><th>ผลต่อสถานะ</th><th>ค่าเริ่มต้น</th></tr></thead>
                    <tbody>
                        {factors.map(row => {
                            const label = FACTOR_TEXT[row.factor] ?? row.factor;
                            return (
                                <tr key={row.factor}>
                                    <td><div>{label}</div><div className={ui.meta}>{row.factor}</div></td>
                                    <td>
                                        <input type="number" min={0} max={1} step={0.05} required className={`${field} w-[90px]`}
                                            aria-label={`น้ำหนัก ${label}`} value={row.weight} onChange={e => change(row.factor, { weight: e.target.value })} />
                                    </td>
                                    <td>
                                        <select className={field} aria-label={`ผลต่อสถานะ ${row.factor}`} value={row.soft ? 'soft' : 'hard'}
                                            onChange={e => change(row.factor, { soft: e.target.value === 'soft' })}>
                                            <option value="hard">ไม่ผ่าน = ความเสี่ยงสูง (FLAGGED)</option>
                                            <option value="soft">ไม่ผ่าน = เพิ่มคะแนนอย่างเดียว</option>
                                        </select>
                                    </td>
                                    <td className={ui.muted}>{`${row.default_weight.toFixed(2)} · ${row.default_soft ? 'เพิ่มคะแนน' : 'FLAGGED'}`}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
                    <p className={`${ui.muted} m-0 flex-[1_1_320px]`}>
                        คะแนนความเสี่ยง = ผลรวมน้ำหนักของเงื่อนไขที่ไม่ผ่าน (รวมทุกข้อ <strong>{sum.toFixed(2)}</strong>) · QR ไม่ถูกต้อง = ไม่ผ่านทันที (1.00) ปรับไม่ได้ · มีผลกับการเช็คชื่อครั้งถัดไป
                    </p>
                    <button type="submit" className={`${ui.button} w-auto!`}>บันทึกเกณฑ์</button>
                </div>
            </form>
            <ErrorLine text={error} />
        </main>
    );
}

// ---------- Devices ----------
function DevicesPage() {
    const [q, setQ] = useState('');
    const [devices, setDevices] = useState(null);
    const [error, setError] = useState('');

    const search = useCallback(query => admin(`/devices?q=${encodeURIComponent(query.trim())}`)
        .then(data => setDevices(data.devices)), []);
    const loadAll = useCallback(() => search(''), [search]);
    useLoad(loadAll, setError);

    function submit(event) {
        event.preventDefault();
        setError('');
        search(q).catch(err => setError(`ค้นหาไม่ได้: ${adminError(err)}`));
    }

    async function reset(device) {
        const name = device.name ?? device.student_id;
        const reason = prompt(`รีเซ็ตอุปกรณ์ของ ${name} (${device.student_id})\nนักศึกษาต้องผูกอุปกรณ์ใหม่ ย้อนกลับไม่ได้\n\nเหตุผล (เช่น เปลี่ยนมือถือ):`);
        if (reason === null) return;
        try {
            await admin(`/devices/${device.student_id}/reset`, { method: 'POST', body: JSON.stringify({ reason }) });
            await search(q);
            setError('');
            alert(`รีเซ็ตอุปกรณ์ของ ${name} แล้ว`);
        } catch (err) {
            setError(`รีเซ็ตไม่ได้: ${adminError(err)}`);
        }
    }

    return (
        <main className={ui.page}>
            <h1 className={ui.h1}>รีเซ็ตอุปกรณ์ของนักศึกษา</h1>
            <form className={`${ui.card} flex flex-wrap items-center gap-3`} role="search" onSubmit={submit}>
                <label htmlFor="device-q">รหัสนักศึกษา</label>
                <input id="device-q" className={`${ui.input} max-w-80 flex-[1_1_200px]`} inputMode="numeric" pattern="\d{0,10}" maxLength={10}
                    placeholder="เช่น 6610301030" value={q} onChange={e => setQ(e.target.value)} />
                <button type="submit" className={`${ui.button} w-auto!`}>ค้นหา</button>
            </form>
            <div className={ui.tableCard}>
                <table className={ui.table}>
                    <thead><tr><th>นักศึกษา</th><th>อุปกรณ์ที่ผูกไว้</th><th>IP ล่าสุด</th><th>ลงทะเบียนเมื่อ</th><th>จัดการ</th></tr></thead>
                    <tbody>
                        {devices?.map(device => {
                            const name = device.name ?? device.student_id;
                            const bound = [device.has_passkey && 'Passkey', device.has_signing_key && 'Device key', device.has_fingerprint && 'Fingerprint']
                                .filter(Boolean).join(' · ') || '—';
                            return (
                                <tr key={device.student_id}>
                                    <td>
                                        <div className="flex items-center gap-2.5">
                                            <span className={ui.avatar} aria-hidden="true">{name.slice(0, 1)}</span>
                                            <span><div>{name}</div><div className={ui.meta}>{device.student_id}</div></span>
                                        </div>
                                    </td>
                                    <td>
                                        <div>{bound}</div>
                                        {device.is_shared_device && <span className={statusClass('FLAGGED')}>⚠ ใช้ร่วมกับนักศึกษาคนอื่น</span>}
                                    </td>
                                    <td>{device.last_ip ?? '—'}</td>
                                    <td>{dateTimeText(device.created_at)}</td>
                                    <td><button type="button" className={`${ui.action} ${ui.reject}`} onClick={() => reset(device)}>รีเซ็ตอุปกรณ์</button></td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
                {devices?.length === 0 && <p className={`${ui.muted} p-3 text-center`}>ไม่พบอุปกรณ์ที่ลงทะเบียน</p>}
            </div>
            <p className={ui.muted}>รีเซ็ตแล้ว นักศึกษาต้องเข้าสู่ระบบใหม่บนเครื่องใหม่เพื่อผูกอุปกรณ์ เครื่องเดิมที่ยังล็อกอินอยู่จะถูกตั้งสถานะความเสี่ยงสูงเมื่อเช็คชื่อ</p>
            <ErrorLine text={error} />
        </main>
    );
}

// ---------- Audit log ----------
function auditDetail(entry) {
    const detail = entry.detail ?? {};
    switch (entry.action) {
    case 'RISK_UPDATE':
        return (detail.changes ?? []).map(change => `${change.factor} ${change.weight[0]}→${change.weight[1]}`
            + (change.soft[0] !== change.soft[1] ? ` (${change.soft[1] ? 'เพิ่มคะแนน' : 'FLAGGED'})` : '')).join(', ');
    case 'GEOFENCE_SET':
        return <span>{`${areaText(detail.area_m2 ?? 0)} · `}<MapLink polygon={detail.polygon} /></span>;
    case 'DEVICE_RESET':
        return detail.reason ? `เหตุผล: ${detail.reason}` : '';
    case 'SESSION_OPEN':
        return `${detail.minutes} นาที`;
    case 'CHECKIN_REVIEW':
        return STATUS_TEXT[detail.status] ?? detail.status;
    case 'ADMIN_LOGIN':
        return detail.ip ? `IP ${detail.ip}` : '';
    default:
        return '';
    }
}

function AuditPage() {
    const [action, setAction] = useState('');
    const [entries, setEntries] = useState(null);
    const [error, setError] = useState('');

    const load = useCallback(() => admin(`/audit${action ? `?action=${action}` : ''}`)
        .then(data => { setEntries(data.entries); setError(''); }), [action]);
    useLoad(load, setError);

    return (
        <main className={ui.page}>
            <h1 className={ui.h1}>ประวัติการทำงานของระบบ (Audit Log)</h1>
            <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="กรองตามการกระทำ">
                {[['', 'ทั้งหมด'], ...Object.entries(ACTION_TEXT)].map(([key, text]) => (
                    <button key={key} type="button" className={ui.filter} aria-pressed={key === action} onClick={() => setAction(key)}>{text}</button>
                ))}
            </div>
            <div className={ui.tableCard}>
                <table className={ui.table}>
                    <thead><tr><th>เวลา</th><th>ผู้ทำ</th><th>การกระทำ</th><th>เป้าหมาย</th><th>รายละเอียด</th></tr></thead>
                    <tbody>
                        {entries?.map((entry, index) => (
                            <tr key={entry.id ?? index}>
                                <td>{dateTimeText(entry.at)}</td>
                                <td><div>{entry.actor}</div><div className={ui.meta}>{entry.role === 'admin' ? 'ผู้ดูแลระบบ' : 'ผู้สอน'}</div></td>
                                <td>{ACTION_TEXT[entry.action] ?? entry.action}</td>
                                <td>{entry.target ?? '—'}</td>
                                <td>{auditDetail(entry)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {entries?.length === 0 && <p className={`${ui.muted} p-3 text-center`}>ไม่มีรายการ</p>}
            </div>
            <p className={ui.muted}>แสดง 200 รายการล่าสุด</p>
            <ErrorLine text={error} />
        </main>
    );
}

export const ADMIN_PAGES = {
    geofence: { label: 'ขอบเขตห้องเรียน', Page: GeofencePage },
    geofence2: { label: 'ขอบเขตห้องเรียน 2', Page: GeofenceMapPage },
    risk: { label: 'เกณฑ์ความเสี่ยง', Page: RiskPage },
    devices: { label: 'รีเซ็ตอุปกรณ์', Page: DevicesPage },
    audit: { label: 'Audit Log', Page: AuditPage }
};

export function AdminNav({ current }) {
    return (
        <nav className="flex flex-wrap gap-x-4 gap-y-1" aria-label="เมนูผู้ดูแลระบบ">
            {Object.entries(ADMIN_PAGES).map(([key, { label }]) => (
                <a key={key} href={`#/admin/${key}`} aria-current={key === current ? 'page' : undefined}
                    className={`border-b-2 border-transparent py-1 text-blue-600 no-underline aria-[current=page]:border-gray-900 aria-[current=page]:font-bold aria-[current=page]:text-gray-900 ${ui.focus}`}>
                    {label}
                </a>
            ))}
        </nav>
    );
}
