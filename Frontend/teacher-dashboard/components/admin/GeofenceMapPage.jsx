'use client';

// #/admin/geofence2: places a rectangle on a Leaflet map instead of drawing on geojson.io. It saves through the same
// API as #/admin/geofence, once for every course taught in the chosen room, so both pages show the same geofences.
import 'leaflet/dist/leaflet.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { adminError } from '@/lib/labels';
import { rectFrom, rectPolygon } from '@/lib/rect';
import { ui } from '@/lib/ui';

// Inputs keep their text, so a field can be empty while typing. margin: metres added on every side for GPS error.
const NEW_FRAME = { lat: '', lng: '', width: '8', length: '10', angle: '0', margin: '20' };
const FIELDS = [
    ['width', 'กว้าง (ม.)', { min: 1, max: 500, step: 'any' }],
    ['length', 'ยาว (ม.)', { min: 1, max: 500, step: 'any' }],
    ['margin', 'ระยะเผื่อ GPS รอบห้อง (ม.)', { min: 0, max: 200, step: 'any' }],
    ['lat', 'ละติจูดกลางห้อง', { min: -90, max: 90, step: 'any' }],
    ['lng', 'ลองจิจูดกลางห้อง', { min: -180, max: 180, step: 'any' }]
];
const asText = rect => Object.fromEntries(Object.entries(rect).map(([key, value]) => [key, String(value)]));
const latLngs = polygon => polygon.coordinates[0].map(([lng, lat]) => [lat, lng]);

// { room: the frame as entered, area: with the GPS margin, what is saved }, or null while a field is missing or wrong.
function shapes(frame) {
    if (Object.values(frame).some(value => value.trim() === '' || !Number.isFinite(Number(value)))) return null;
    const { margin, ...rect } = Object.fromEntries(Object.entries(frame).map(([key, value]) => [key, Number(value)]));
    if (rect.width <= 0 || rect.length <= 0 || margin < 0 || Math.abs(rect.lat) > 85 || Math.abs(rect.lng) > 180) return null;
    return {
        room: rectPolygon(rect),
        area: rectPolygon({ ...rect, width: rect.width + 2 * margin, length: rect.length + 2 * margin })
    };
}

export default function GeofenceMapPage() {
    const [data, setData] = useState(null);
    const [room, setRoom] = useState('');
    const [frame, setFrame] = useState(NEW_FRAME);
    const [map, setMap] = useState(null); // { L, view } once Leaflet has loaded
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const box = useRef(null);

    const load = useCallback(() => api('/courses', {}, 'admin').then(setData), []);
    useEffect(() => {
        load().catch(err => setError(`โหลดไม่ได้: ${adminError(err)}`));
    }, [load]);

    const change = patch => setFrame(current => ({ ...current, ...patch }));
    const rooms = Map.groupBy(data?.courses ?? [], course => course.room_name);
    const roomCourses = rooms.get(room) ?? [];
    const shape = shapes(frame);

    // Leaflet needs window, so it loads in the browser only.
    useEffect(() => {
        let view;
        let gone = false;
        import('leaflet').then(({ default: L }) => {
            if (gone) return;
            view = L.map(box.current).setView([13.7672, 100.5143], 18);
            L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 22, maxNativeZoom: 19,
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            }).addTo(view);
            view.on('click', ({ latlng }) => {
                const { lat, lng } = latlng.wrap();
                change({ lat: lat.toFixed(7), lng: lng.toFixed(7) });
            });
            setMap({ L, view });
        }).catch(() => setError('โหลดแผนที่ไม่ได้ ตรวจการเชื่อมต่ออินเทอร์เน็ตแล้วโหลดหน้าใหม่'));
        return () => {
            gone = true;
            view?.remove();
        };
    }, []);

    // Starts at the default geofence, which is on campus.
    const fallback = data?.default_geofence?.polygon;
    useEffect(() => {
        if (map && fallback) map.view.fitBounds(latLngs(fallback), { maxZoom: 19 });
    }, [map, data === null]); // eslint-disable-line react-hooks/exhaustive-deps

    // Saved geofences in grey, to line the next room up with its neighbours.
    useEffect(() => {
        if (!map || !data) return undefined;
        const saved = map.L.layerGroup(data.courses.filter(course => course.geofence).map(course => map.L
            .polygon(latLngs(course.geofence.polygon), { color: '#4b5563', weight: 1, fillOpacity: 0.05, interactive: false })))
            .addTo(map.view);
        return () => { saved.remove(); };
    }, [map, data]);

    const shapeKey = JSON.stringify(shape);
    useEffect(() => {
        if (!map || !shape) return undefined;
        const { L, view } = map;
        const area = L.polygon(latLngs(shape.area), { color: '#2563eb', dashArray: '6', fillOpacity: 0.1, interactive: false });
        const inner = L.polygon(latLngs(shape.room), { color: '#2563eb', weight: 3, fillOpacity: 0.25, interactive: false });
        const handle = L.marker([Number(frame.lat), Number(frame.lng)], {
            draggable: true, title: 'ลากเพื่อย้ายกรอบ', alt: 'จุดกลางห้อง ลากเพื่อย้ายกรอบ',
            icon: L.divIcon({ className: 'rounded-full border-2 border-white bg-blue-600 shadow', iconSize: [20, 20] })
        });
        handle.on('drag', () => {
            const { lat, lng } = handle.getLatLng();
            const moved = shapes({ ...frame, lat: String(lat), lng: String(lng) });
            if (!moved) return;
            area.setLatLngs(latLngs(moved.area));
            inner.setLatLngs(latLngs(moved.room));
        });
        handle.on('dragend', () => {
            const { lat, lng } = handle.getLatLng();
            change({ lat: lat.toFixed(7), lng: lng.toFixed(7) });
        });
        const layers = L.layerGroup([area, inner, handle]).addTo(view);
        return () => { layers.remove(); };
    }, [map, shapeKey]); // eslint-disable-line react-hooks/exhaustive-deps

    // A room without a geofence keeps the size and angle of the one before: rooms in a building are often alike.
    function pickRoom(name) {
        setRoom(name);
        setMessage('');
        setError('');
        const saved = rooms.get(name)?.find(course => course.geofence)?.geofence.polygon;
        const rect = saved && rectFrom(saved);
        // The saved size already includes the margin.
        if (rect) setFrame({ ...asText(rect), margin: '0' });
        else change({ lat: '', lng: '' });
        if (saved) map?.view.fitBounds(latLngs(saved), { maxZoom: 20 });
    }

    async function save(event) {
        event.preventDefault();
        setMessage('');
        setError('');
        if (!shape) {
            setError('คลิกบนแผนที่เพื่อวางกรอบก่อนบันทึก');
            return;
        }
        const codes = roomCourses.map(course => course.course_code);
        if (roomCourses.some(course => course.geofence)
            && !confirm(`ห้อง ${room} มีขอบเขตอยู่แล้ว แทนที่ของ ${codes.join(', ')}?`)) return;
        setSaving(true);
        const done = [];
        try {
            for (const code of codes) {
                await api(`/courses/${encodeURIComponent(code)}/geofence`,
                    { method: 'PUT', body: JSON.stringify({ geojson: shape.area }) }, 'admin');
                done.push(code);
            }
            setMessage(`บันทึกขอบเขตห้อง ${room} แล้ว (${done.join(', ')})`);
        } catch (err) {
            setError(`บันทึกไม่ครบ: ${adminError(err)} · สำเร็จ: ${done.join(', ') || 'ไม่มี'}`);
        }
        await load().catch(err => setError(`โหลดไม่ได้: ${adminError(err)}`));
        setSaving(false);
    }

    return (
        <main className={ui.page}>
            <h1 className={ui.h1}>ขอบเขตพื้นที่ห้องเรียน 2 (วางกรอบบนแผนที่)</h1>
            <p className={`${ui.muted} mb-4`}>
                เลือกห้อง คลิกกลางห้องบนแผนที่ แล้วปรับขนาดและมุมให้ตรงกับอาคาร · กรอบทึบคือห้อง เส้นประคือขอบเขตที่บันทึก (รวมระยะเผื่อ) สีเทาคือห้องที่กำหนดไว้แล้ว
            </p>
            <div className="grid gap-4 md:grid-cols-[320px_minmax(0,1fr)]">
                <form className={`${ui.card} grid content-start gap-3`} onSubmit={save}>
                    <label className="grid gap-1">ห้องเรียน
                        <select className={ui.input} required value={room} onChange={e => pickRoom(e.target.value)}>
                            <option value="" disabled>เลือกห้อง</option>
                            {[...rooms].map(([name, list]) => (
                                <option key={name} value={name}>
                                    {`${name} (${list.map(course => course.course_code).join(', ')})${list.every(course => course.geofence) ? ' ✓' : ''}`}
                                </option>
                            ))}
                        </select>
                    </label>
                    {FIELDS.map(([key, label, limits]) => (
                        <label key={key} className="grid gap-1">{label}
                            <input type="number" required {...limits} className={ui.input} value={frame[key]}
                                onChange={e => change({ [key]: e.target.value })} />
                        </label>
                    ))}
                    <label className="grid gap-1">{`หมุน ${frame.angle}°`}
                        <input type="range" min={-90} max={90} step={0.5} value={frame.angle}
                            onChange={e => change({ angle: e.target.value })} />
                    </label>
                    <button type="submit" className={ui.button} disabled={saving || !room}>
                        {saving ? 'กำลังบันทึก…' : 'บันทึกขอบเขต'}
                    </button>
                    <p className={ui.muted}>ใช้กับทุกวิชาในห้องนี้ และมีผลกับรอบเช็คชื่อที่เปิดหลังบันทึก</p>
                    <p className="text-green-800" role="status">{message}</p>
                    <p className={ui.error} role="alert">{error}</p>
                </form>
                {/* isolate: Leaflet's own z-index values stay inside the map */}
                <div ref={box} className="isolate mb-4 h-[70vh] min-h-96 rounded-lg border border-gray-200" aria-label="แผนที่วางกรอบห้องเรียน" role="region" />
            </div>
        </main>
    );
}
