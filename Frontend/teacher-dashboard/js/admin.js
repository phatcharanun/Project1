// Admin pages of the dashboard: #/admin/geofence (classroom polygon per course, drawn on geojson.io),
// #/admin/risk (risk weights), #/admin/devices (student device reset), #/admin/audit (audit log).
// Talks to /api/admin (Backend/modules/admin/admin.js). Loaded before teacher.js, whose router calls renderAdmin
// and whose helpers ($, el, api, show, timeText) these functions use once the page has loaded.
const ADMIN_TOKEN_KEY = 'cams_admin_token';
const FACTOR_TEXT = {
    GEOFENCE: 'อยู่ในพื้นที่ห้องเรียน (Geofence)', NETWORK: 'ใช้เครือข่ายสถาบัน (Campus IP)',
    BIOMETRIC: 'ยืนยันลายนิ้วมือ/ใบหน้า', DEVICE_KEY: 'อุปกรณ์ตรงกับที่ลงทะเบียน',
    TIME: 'สแกนในเวลาและส่งทันที', TRAVEL: 'ไม่เปลี่ยนตำแหน่งเร็วผิดปกติ (Impossible travel)'
};
const ACTION_TEXT = {
    ADMIN_LOGIN: 'ผู้ดูแลเข้าสู่ระบบ', GEOFENCE_SET: 'กำหนดขอบเขตห้อง', GEOFENCE_CLEAR: 'ใช้ขอบเขตเริ่มต้น',
    RISK_UPDATE: 'แก้เกณฑ์ความเสี่ยง', DEVICE_RESET: 'รีเซ็ตอุปกรณ์', SESSION_OPEN: 'เปิดรอบเช็คชื่อ',
    SESSION_CLOSE: 'ปิดรอบเช็คชื่อ', CHECKIN_REVIEW: 'ตรวจการเช็คชื่อ'
};
const ADMIN_ERROR_TEXT = {
    INVALID_EMAIL: 'อีเมลไม่ถูกต้อง', OTP_COOLDOWN: 'ขอรหัสใหม่ได้หลัง 60 วินาที', OTP_EXPIRED: 'รหัสหมดอายุหรือยังไม่ได้ขอรหัส',
    OTP_INCORRECT: 'รหัส OTP ไม่ถูกต้อง', OTP_TOO_MANY_ATTEMPTS: 'กรอกผิดหลายครั้ง ขอรหัสใหม่',
    EMAIL_SEND_FAILED: 'ส่งอีเมลไม่สำเร็จ', INVALID_GEOJSON: 'ไม่พบ Polygon ที่ถูกต้อง (ต้องเป็นกรอบปิดอย่างน้อย 3 จุด)',
    INVALID_POLYGON: 'กรอบตัดกันเอง วาดใหม่ให้เส้นไม่ไขว้กัน', REQUEST_TOO_LARGE: 'GeoJSON ใหญ่เกินไป วาดกรอบให้มีจุดน้อยลง',
    INVALID_RISK_CONFIG: 'น้ำหนักต้องอยู่ระหว่าง 0–1 ทศนิยมไม่เกิน 2 ตำแหน่ง', DEVICE_NOT_FOUND: 'ไม่พบอุปกรณ์ที่ใช้งานอยู่'
};
const adminError = error => ADMIN_ERROR_TEXT[error.message] ?? error.message;
const ADMIN_PAGES = { geofence: renderGeofence, risk: renderRisk, devices: renderDevices, audit: renderAudit };
let adminEmail = null;

const areaText = m2 => `${Math.round(m2).toLocaleString('th-TH')} ตร.ม.`;
const dateTimeText = value => new Date(value).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
// Opens the polygon on geojson.io's map, so the admin sees where it is.
const mapUrl = polygon => `https://geojson.io/#data=data:application/json,${encodeURIComponent(JSON.stringify(polygon))}`;
const mapLink = polygon => el('a', { href: mapUrl(polygon), target: '_blank', rel: 'noopener noreferrer', textContent: 'ดูบนแผนที่' });

async function renderAdmin(page) {
    if (!ADMIN_PAGES[page]) page = 'geofence';
    show(`admin-${page}`);
    document.querySelectorAll('#admin-nav a').forEach(link => {
        if (link.dataset.page === page) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
    $(`${page === 'geofence' ? 'geo' : page === 'devices' ? 'device' : page}-error`).textContent = '';
    try {
        adminEmail ??= (await api('/me', {}, 'admin')).email;
        $('teacher-name').textContent = adminEmail;
        await ADMIN_PAGES[page]();
    } catch (error) {
        if (sessionStorage.getItem(ADMIN_TOKEN_KEY)) alert(`โหลดข้อมูลไม่ได้: ${adminError(error)}`);
    }
}

// ---------- Geofence ----------
let editingCourse = null;

async function renderGeofence() {
    $('geo-editor').hidden = true;
    const data = await api('/courses', {}, 'admin');
    const fallback = data.default_geofence;
    $('geo-default').replaceChildren(...(fallback ? [`(${areaText(fallback.area_m2)} · `, mapLink(fallback.polygon), ')'] : []));
    $('geo-rows').replaceChildren(...data.courses.map(course => {
        const own = course.geofence;
        return el('tr', {},
            el('td', {}, el('strong', { textContent: course.course_code }),
                el('div', { className: 'meta', textContent: `${course.course_name} · sec ${course.section}` })),
            el('td', { textContent: course.teacher_name ?? '—' }),
            el('td', { textContent: `${course.room_name} · ${course.start_time}-${course.end_time}` }),
            el('td', {}, own
                ? el('span', {}, el('span', { className: 'status PASSED', textContent: 'กำหนดเอง' }),
                    el('div', { className: 'meta', textContent: `${areaText(own.area_m2)} · ${own.updated_by} · ${dateTimeText(own.updated_at)}` }))
                : el('span', { className: 'muted', textContent: 'ค่าเริ่มต้น' })),
            el('td', {}, el('div', { className: 'review-actions' },
                el('button', { type: 'button', textContent: 'กำหนดขอบเขต', onclick: () => editGeofence(course) }),
                own ? mapLink(own.polygon) : null,
                own ? el('button', { type: 'button', className: 'reject', textContent: 'ใช้ค่าเริ่มต้น', onclick: () => clearGeofence(course) }) : null)));
    }));
}

function editGeofence(course) {
    editingCourse = course;
    $('geo-course').textContent = `${course.course_code} ${course.course_name}`;
    $('geo-json').value = course.geofence ? JSON.stringify(course.geofence.polygon, null, 2) : '';
    $('geo-error').textContent = '';
    $('geo-editor').hidden = false;
    $('geo-editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('geo-json').focus({ preventScroll: true });
}

async function saveGeofence(event) {
    event.preventDefault();
    $('geo-error').textContent = '';
    let geojson;
    try {
        geojson = JSON.parse($('geo-json').value);
    } catch {
        $('geo-error').textContent = 'JSON ไม่ถูกต้อง คัดลอกจากแผงด้านขวาของ geojson.io ทั้งหมด';
        return;
    }
    try {
        const saved = await api(`/courses/${encodeURIComponent(editingCourse.course_code)}/geofence`,
            { method: 'PUT', body: JSON.stringify({ geojson }) }, 'admin');
        await renderGeofence();
        $('geo-error').textContent = '';
        alert(`บันทึกขอบเขต ${saved.course_code} แล้ว (${areaText(saved.area_m2)})`);
    } catch (error) {
        $('geo-error').textContent = `บันทึกไม่ได้: ${adminError(error)}`;
    }
}

async function clearGeofence(course) {
    if (!confirm(`ให้ ${course.course_code} กลับไปใช้ขอบเขตเริ่มต้น?`)) return;
    try {
        await api(`/courses/${encodeURIComponent(course.course_code)}/geofence`, { method: 'DELETE' }, 'admin');
        await renderGeofence();
    } catch (error) {
        $('geo-error').textContent = `บันทึกไม่ได้: ${adminError(error)}`;
    }
}

// ---------- Risk weights ----------
function updateRiskSum() {
    const sum = [...document.querySelectorAll('#risk-rows input[type="number"]')].reduce((total, input) => total + (Number(input.value) || 0), 0);
    $('risk-sum').textContent = sum.toFixed(2);
}

function riskRow(row, ...cells) {
    const tr = el('tr', {}, ...cells);
    tr.dataset.factor = row.factor;
    return tr;
}

async function renderRisk() {
    const { factors } = await api('/risk', {}, 'admin');
    $('risk-rows').replaceChildren(...factors.map(row => riskRow(row,
        el('td', {}, el('div', { textContent: FACTOR_TEXT[row.factor] ?? row.factor }),
            el('div', { className: 'meta', textContent: row.factor })),
        el('td', {}, el('input', {
            type: 'number', min: 0, max: 1, step: 0.05, required: true, value: row.weight, className: 'weight',
            ariaLabel: `น้ำหนัก ${FACTOR_TEXT[row.factor] ?? row.factor}`, oninput: updateRiskSum
        })),
        el('td', {}, (() => {
            const select = el('select', { ariaLabel: `ผลต่อสถานะ ${row.factor}` },
                el('option', { value: 'hard', textContent: 'ไม่ผ่าน = ความเสี่ยงสูง (FLAGGED)' }),
                el('option', { value: 'soft', textContent: 'ไม่ผ่าน = เพิ่มคะแนนอย่างเดียว' }));
            select.value = row.soft ? 'soft' : 'hard';
            return select;
        })()),
        el('td', { className: 'muted', textContent: `${row.default_weight.toFixed(2)} · ${row.default_soft ? 'เพิ่มคะแนน' : 'FLAGGED'}` }))));
    updateRiskSum();
}

async function saveRisk(event) {
    event.preventDefault();
    $('risk-error').textContent = '';
    const factors = [...document.querySelectorAll('#risk-rows tr')].map(row => ({
        factor: row.dataset.factor,
        weight: Math.round(Number(row.querySelector('input').value) * 100) / 100,
        soft: row.querySelector('select').value === 'soft'
    }));
    if (!confirm('บันทึกเกณฑ์ความเสี่ยง? มีผลกับการเช็คชื่อครั้งถัดไปของทุกวิชา')) return;
    try {
        await api('/risk', { method: 'PUT', body: JSON.stringify({ factors }) }, 'admin');
        await renderRisk();
        alert('บันทึกเกณฑ์แล้ว');
    } catch (error) {
        $('risk-error').textContent = `บันทึกไม่ได้: ${adminError(error)}`;
    }
}

// ---------- Devices ----------
async function renderDevices() {
    const q = $('device-q').value.trim();
    const { devices } = await api(`/devices?q=${encodeURIComponent(q)}`, {}, 'admin');
    $('device-rows').replaceChildren(...devices.map(device => {
        const name = device.name ?? device.student_id;
        const bound = [device.has_passkey && 'Passkey', device.has_signing_key && 'Device key', device.has_fingerprint && 'Fingerprint']
            .filter(Boolean).join(' · ') || '—';
        return el('tr', {},
            el('td', {}, el('div', { className: 'student' },
                el('span', { className: 'avatar', textContent: name.slice(0, 1), ariaHidden: 'true' }),
                el('span', {}, el('div', { textContent: name }), el('div', { className: 'meta', textContent: device.student_id })))),
            el('td', {}, el('div', { textContent: bound }),
                device.is_shared_device ? el('span', { className: 'status FLAGGED', textContent: '⚠ ใช้ร่วมกับนักศึกษาคนอื่น' }) : null),
            el('td', { textContent: device.last_ip ?? '—' }),
            el('td', { textContent: dateTimeText(device.created_at) }),
            el('td', {}, el('div', { className: 'review-actions' },
                el('button', { type: 'button', className: 'reject', textContent: 'รีเซ็ตอุปกรณ์', onclick: () => resetDevice(device) }))));
    }));
    $('device-empty').hidden = devices.length > 0;
}

async function resetDevice(device) {
    const name = device.name ?? device.student_id;
    const reason = prompt(`รีเซ็ตอุปกรณ์ของ ${name} (${device.student_id})\nนักศึกษาต้องผูกอุปกรณ์ใหม่ ย้อนกลับไม่ได้\n\nเหตุผล (เช่น เปลี่ยนมือถือ):`);
    if (reason === null) return;
    try {
        await api(`/devices/${device.student_id}/reset`, { method: 'POST', body: JSON.stringify({ reason }) }, 'admin');
        await renderDevices();
        $('device-error').textContent = '';
        alert(`รีเซ็ตอุปกรณ์ของ ${name} แล้ว`);
    } catch (error) {
        $('device-error').textContent = `รีเซ็ตไม่ได้: ${adminError(error)}`;
    }
}

// ---------- Audit log ----------
let auditAction = '';

function auditDetail(entry) {
    const detail = entry.detail ?? {};
    switch (entry.action) {
    case 'RISK_UPDATE':
        return (detail.changes ?? []).map(change => `${change.factor} ${change.weight[0]}→${change.weight[1]}`
            + (change.soft[0] !== change.soft[1] ? ` (${change.soft[1] ? 'เพิ่มคะแนน' : 'FLAGGED'})` : '')).join(', ');
    case 'GEOFENCE_SET':
        return el('span', {}, `${areaText(detail.area_m2 ?? 0)} · `, mapLink(detail.polygon));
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

async function renderAudit() {
    $('audit-filters').replaceChildren(...[['', 'ทั้งหมด'], ...Object.entries(ACTION_TEXT)].map(([action, text]) => el('button', {
        type: 'button', className: 'filter', textContent: text, ariaPressed: String(action === auditAction),
        onclick: () => {
            auditAction = action;
            renderAudit().catch(error => { $('audit-error').textContent = `โหลดไม่ได้: ${adminError(error)}`; });
        }
    })));
    const { entries } = await api(`/audit${auditAction ? `?action=${auditAction}` : ''}`, {}, 'admin');
    $('audit-rows').replaceChildren(...entries.map(entry => el('tr', {},
        el('td', { textContent: dateTimeText(entry.at) }),
        el('td', {}, el('div', { textContent: entry.actor }),
            el('div', { className: 'meta', textContent: entry.role === 'admin' ? 'ผู้ดูแลระบบ' : 'ผู้สอน' })),
        el('td', { textContent: ACTION_TEXT[entry.action] ?? entry.action }),
        el('td', { textContent: entry.target ?? '—' }),
        el('td', {}, auditDetail(entry)))));
    $('audit-empty').hidden = entries.length > 0;
}

// ---------- Login ----------
function adminLoginSetup() {
    document.querySelectorAll('[data-role]').forEach(button => button.addEventListener('click', () => {
        document.querySelectorAll('[data-role]').forEach(other => other.setAttribute('aria-pressed', String(other === button)));
        $('login-form').hidden = button.dataset.role !== 'teacher';
        $('admin-login-form').hidden = button.dataset.role !== 'admin';
    }));

    $('admin-otp-request').addEventListener('click', async () => {
        $('admin-login-error').textContent = '';
        if (!$('admin-email').reportValidity()) return;
        const email = $('admin-email').value.trim();
        $('admin-otp-request').disabled = true;
        try {
            await api('/otp/request', { method: 'POST', body: JSON.stringify({ email }) }, 'admin');
            $('admin-login-info').textContent = `ถ้า ${email} เป็นอีเมลผู้ดูแลระบบ จะได้รับรหัส OTP (หมดอายุใน 5 นาที)`;
            $('admin-otp').disabled = false;
            $('admin-login').disabled = false;
            $('admin-otp').focus();
        } catch (error) {
            $('admin-login-error').textContent = adminError(error);
        }
        setTimeout(() => { $('admin-otp-request').disabled = false; }, 60_000);
    });

    $('admin-login-form').addEventListener('submit', async event => {
        event.preventDefault();
        $('admin-login-error').textContent = '';
        try {
            const { token, email } = await api('/otp/verify', {
                method: 'POST', body: JSON.stringify({ email: $('admin-email').value.trim(), code: $('admin-otp').value.trim() })
            }, 'admin');
            sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
            adminEmail = email;
            $('admin-otp').value = '';
            location.hash = '#/admin/geofence';
            route();
        } catch (error) {
            $('admin-login-error').textContent = adminError(error);
        }
    });

    $('geo-editor').addEventListener('submit', saveGeofence);
    $('geo-cancel').addEventListener('click', () => { $('geo-editor').hidden = true; });
    $('risk-form').addEventListener('submit', saveRisk);
    $('device-search').addEventListener('submit', event => {
        event.preventDefault();
        renderDevices().catch(error => { $('device-error').textContent = `ค้นหาไม่ได้: ${adminError(error)}`; });
    });
    document.getElementById('logout').addEventListener('click', () => { adminEmail = null; });
}

// After teacher.js has run: its $ and el are ready by then.
document.addEventListener('DOMContentLoaded', adminLoginSetup);
