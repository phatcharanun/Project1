// Teacher Classroom Dashboard: #/ (courses + timetable), #/class/<code> (Dynamic QR + live list),
// #/members/<code> (members), #/review (anomaly review). Talks to /api/teacher (Backend/modules/teacher/teacher.js).
// An admin login shows the #/admin/... pages instead (js/admin.js).
const TOKEN_KEY = 'cams_teacher_token';
const STATUS_TEXT = { PASSED: 'ผ่าน', FLAGGED: '⚠ ความเสี่ยงสูง', REJECTED: '✕ ไม่ผ่าน' };
const REASON_TEXT = {
    QR: 'QR ไม่ถูกต้อง/หมดอายุ', GEOFENCE: 'อยู่นอกพื้นที่ห้อง', NETWORK: 'ไม่ได้ใช้เครือข่ายสถาบัน',
    BIOMETRIC: 'ไม่ได้ยืนยันลายนิ้วมือ/ใบหน้า', DEVICE_KEY: 'อุปกรณ์ไม่ตรงกับที่ลงทะเบียน',
    TIME: 'สแกนนอกเวลา/ส่งช้า', TRAVEL: 'ตำแหน่งเปลี่ยนเร็วผิดปกติ'
};
const FIRST_HOUR = 8;
// Exclusive: one column per hour from FIRST_HOUR, ending with the 17:00-18:00 slot.
const LAST_HOUR = 18;

const $ = id => document.getElementById(id);
let courses = [];
let socket = null;
let sessionId = null;
let qrExpiresAt = 0;

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(child => child !== null && child !== undefined));
    return node;
}

// role: 'teacher' (/api/teacher) or 'admin' (/api/admin), each with its own token.
async function api(path, options = {}, role = 'teacher') {
    const key = role === 'admin' ? ADMIN_TOKEN_KEY : TOKEN_KEY;
    const response = await fetch(`/api/${role}${path}`, {
        ...options,
        headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${sessionStorage.getItem(key)}`
        }
    });
    const body = await response.json().catch(() => ({}));
    if (response.status === 401 && sessionStorage.getItem(key)) {
        sessionStorage.removeItem(key);
        route();
    }
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    return body;
}

function show(view) {
    document.querySelectorAll('.view').forEach(node => { node.hidden = node.id !== `view-${view}`; });
    const admin = view.startsWith('admin');
    $('logout').hidden = view === 'login';
    $('review-link').hidden = view === 'login' || admin;
    $('admin-nav').hidden = !admin;
    $('brand').textContent = admin ? 'CAMS · ผู้ดูแลระบบ' : 'CAMS · ผู้สอน';
    $('brand').href = admin ? '#/admin/geofence' : '#/';
    if (view === 'login') $('teacher-name').textContent = '';
}

const timeText = value => new Date(value).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
// A scan saved offline and sent on a later day: say both days, so a late check-in is not read as today's.
const lateText = row => row.synced_at && new Date(row.synced_at).toDateString() !== new Date(row.scanned_at).toDateString()
    ? `ส่งย้อนหลัง ${new Date(row.synced_at).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' })}` : '';

// ---------- Page 1 ----------
async function loadCourses() {
    const data = await api('/courses');
    courses = data.courses;
    $('teacher-name').textContent = data.teacher.name ?? data.teacher.teacher_id;
}

function renderHome() {
    $('today').textContent = new Date().toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' });
    $('course-list').replaceChildren(...courses.map(course => el('li', {},
        el('button', { type: 'button', onclick: () => { location.hash = `#/class/${course.course_code}`; } },
            el('span', {},
                el('strong', { textContent: course.course_code }),
                el('small', { textContent: course.course_name }),
                el('small', { textContent: `sec ${course.section} · ห้อง ${course.room_name}` }),
                course.open_session_id ? el('small', { className: 'badge-open', textContent: '● เปิดเช็คชื่ออยู่' }) : null),
            el('span', { textContent: `👤 ${course.total_students}`, ariaLabel: `${course.total_students} คน` })))));
    if (courses.length === 0) $('course-list').append(el('li', { className: 'muted', textContent: 'ไม่มีรายวิชา' }));

    // One row for today: the schedule has no weekday yet.
    const hours = LAST_HOUR - FIRST_HOUR;
    const halfHours = hours * 2;
    const grid = $('timetable');
    grid.style.gridTemplateColumns = `80px repeat(${halfHours}, minmax(48px, 1fr))`;
    grid.replaceChildren(el('div', { className: 'hour', textContent: 'Day/Time' }),
        ...Array.from({ length: hours }, (_, i) => el('div', {
            className: 'hour', style: 'grid-column: span 2',
            textContent: `${FIRST_HOUR + i}:00-${FIRST_HOUR + i + 1}:00`
        })));
    const rows = [];
    const positionedCourses = courses.map(course => {
        const [startHour, startMinute] = course.start_time.split(':').map(Number);
        const [endHour, endMinute] = course.end_time.split(':').map(Number);
        const start = startHour * 60 + startMinute;
        const end = endHour * 60 + endMinute;
        let rowIndex = rows.findIndex(row =>
            row.every(interval => end <= interval.start || start >= interval.end));
        if (rowIndex === -1) {
            rowIndex = rows.length;
            rows.push([]);
        }
        rows[rowIndex].push({ start, end });
        return { course, rowIndex };
    });
    rows.forEach((_, rowIndex) => grid.append(
        el('div', {
            className: 'day',
            textContent: rowIndex === 0 ? 'วันนี้' : '',
            style: `grid-row:${rowIndex + 2};grid-column:1`
        })
    ));
    const toColumn = time => {
        const [h, m] = time.split(':').map(Number);
        const halfHourOffset = Math.round((h - FIRST_HOUR) * 2 + m / 30);
        return Math.min(Math.max(halfHourOffset, 0), halfHours) + 2;
    };
    positionedCourses.forEach(({ course, rowIndex }) => {
        grid.append(el('button', {
            type: 'button', className: 'slot',
            style: `grid-row:${rowIndex + 2};grid-column:${toColumn(course.start_time)}/${toColumn(course.end_time)}`,
            onclick: () => { location.hash = `#/class/${course.course_code}`; }
        }, el('strong', { textContent: course.course_code }), el('br'),
        `${course.room_name} (${course.start_time}-${course.end_time})`));
    });
}

// ---------- Page 2 ----------
function personRow(person) {
    const reasons = (person.reasons ?? []).map(reason => REASON_TEXT[reason] ?? reason).join(', ');
    return el('li', {},
        el('span', {},
            el('strong', { textContent: person.name ?? person.student_id }),
            el('div', {
                className: 'meta',
                textContent: `${person.student_id} · ${timeText(person.scanned_at)} · risk ${person.risk_score.toFixed(2)}`
                    + (reasons ? ` · ${reasons}` : '') + (lateText(person) ? ` · ${lateText(person)}` : '')
            })),
        el('span', { className: `status ${person.status}`, textContent: STATUS_TEXT[person.status] ?? person.status }));
}

function renderAttendance(list, total) {
    $('live-list').replaceChildren(...list.map(personRow));
    const present = list.filter(person => person.status !== 'REJECTED').length;
    const flagged = list.filter(person => person.status === 'FLAGGED').length;
    $('live-count').textContent = `${present}/${total}` + (flagged ? ` · ⚠ ${flagged}` : '');
}

function setOpen(open) {
    $('start').disabled = open;
    $('close').disabled = !open;
    $('qr').classList.toggle('closed', !open);
    $('session-state').textContent = open ? 'กำลังเปิดรับเช็คชื่อ' : (sessionId ? 'ปิดรอบเช็คชื่อแล้ว' : '');
    if (!open) $('qr-countdown').textContent = '';
}

function closeSocket() {
    if (socket) socket.onclose = null;
    socket?.close();
    socket = null;
}

function connect(course) {
    closeSocket();
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/teacher/ws`);
    socket = ws;
    ws.onopen = () => ws.send(JSON.stringify({ token: sessionStorage.getItem(TOKEN_KEY), session_id: sessionId }));
    ws.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.type === 'qr') {
            $('qr').innerHTML = message.svg; // SVG made by the server's qrcode library, no user text in it
            qrExpiresAt = message.expires_at;
            setOpen(true);
        } else if (message.type === 'attendance') {
            renderAttendance(message.attendance, course.total_students);
        } else if (message.type === 'closed') {
            setOpen(false);
        } else if (message.type === 'error') {
            $('class-error').textContent = `เชื่อมต่อไม่ได้: ${message.error}`;
        }
    };
    // Reconnect after a dropped connection (Wi-Fi blip) while this page is open.
    ws.onclose = () => {
        if (socket === ws && location.hash === `#/class/${course.course_code}`) setTimeout(() => connect(course), 3000);
    };
}

async function renderClass(course) {
    $('class-title').textContent = `รายวิชา ${course.course_code} ${course.course_name}`;
    $('members-link').href = `#/members/${course.course_code}`;
    $('class-error').textContent = '';
    $('qr').replaceChildren(el('p', { className: 'muted', textContent: 'กด Start Session เพื่อเปิดเช็คชื่อ' }));
    $('live-list').replaceChildren();
    $('live-count').textContent = '';
    sessionId = course.open_session_id;
    setOpen(false);
    if (sessionId) connect(course);

    $('start').onclick = async () => {
        $('class-error').textContent = '';
        try {
            const { session_id: id } = await api('/sessions', {
                method: 'POST', body: JSON.stringify({ course_code: course.course_code })
            });
            sessionId = id;
            course.open_session_id = id;
            connect(course);
        } catch (error) {
            $('class-error').textContent = `เปิดรอบไม่ได้: ${error.message}`;
        }
    };
    $('close').onclick = async () => {
        if (!confirm(`ปิดรอบเช็คชื่อ ${course.course_code}? นักศึกษาจะสแกนเพิ่มไม่ได้อีก`)) return;
        try {
            await api(`/sessions/${sessionId}/close`, { method: 'POST' });
            course.open_session_id = null;
            setOpen(false);
        } catch (error) {
            $('class-error').textContent = `ปิดรอบไม่ได้: ${error.message}`;
        }
    };
}

// ---------- Page 3 ----------
// One option per session: date, open-close time, check-in count.
function sessionLabel(session) {
    const day = new Date(session.opens_at).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
    const state = session.active ? ' · เปิดอยู่' : '';
    return `${day} ${timeText(session.opens_at)}-${timeText(session.closes_at)} (${session.checked_in} คน)${state}`;
}

async function renderMembers(course) {
    $('members-course').textContent = `${course.course_code} ${course.course_name}`;
    $('back-class').href = `#/class/${course.course_code}`;
    const { sessions } = await api(`/courses/${encodeURIComponent(course.course_code)}/sessions`);
    const picker = $('members-session');
    picker.replaceChildren(...sessions.map(session => el('option', {
        value: session.session_id, textContent: sessionLabel(session)
    })));
    picker.disabled = sessions.length === 0;
    if (sessions.length === 0) picker.append(el('option', { textContent: 'ยังไม่มีรอบเช็คชื่อ' }));
    // The session open on page 2, else the newest one anyone checked in to, else the newest.
    const current = sessions.find(session => session.session_id === sessionId)
        ?? sessions.find(session => session.checked_in > 0) ?? sessions[0];
    if (current) picker.value = current.session_id;
    picker.onchange = () => showMembers(course, picker.value).catch(error => alert(`โหลดข้อมูลไม่ได้: ${error.message}`));
    await showMembers(course, current?.session_id);
}

async function showMembers(course, id) {
    const list = id ? (await api(`/sessions/${id}`)).attendance : [];
    const present = list.filter(person => person.status !== 'REJECTED').length;
    $('count-present').textContent = present;
    $('count-absent').textContent = Math.max(course.total_students - present, 0);
    $('members-list').replaceChildren(...list.map(personRow));
    if (list.length === 0) $('members-list').append(el('li', { className: 'muted', textContent: 'ยังไม่มีผู้เช็คชื่อ' }));
}

// ---------- Page 4: anomaly review ----------
let anomalies = [];
let reviewFilter = 'all';
const FILTERS = {
    all: () => true,
    pending: row => row.status === 'FLAGGED' && !row.override_by,
    shared: row => row.is_shared_device,
    location: row => row.reasons.includes('GEOFENCE') || row.reasons.includes('TRAVEL'),
    qr: row => row.reasons.includes('QR')
};

function reviewRow(row) {
    const date = new Date(row.scanned_at);
    const types = [...row.reasons.map(reason => REASON_TEXT[reason] ?? reason),
        ...(row.is_shared_device ? ['อุปกรณ์ใช้ร่วมกับนักเรียนคนอื่น'] : [])];
    const name = row.name ?? row.student_id;
    const reviewed = row.override_by ? el('div', { className: 'meta', textContent: `ตรวจแล้วโดย ${row.override_by}` }) : null;
    // A PASSED check-in may already be sent to Student 360, so it cannot be changed back.
    const actions = row.status === 'PASSED' ? el('span', { className: 'muted', textContent: '—' })
        : el('div', { className: 'review-actions' },
            el('button', { type: 'button', className: 'approve', textContent: 'อนุมัติ', onclick: () => review(row, 'PASSED') }),
            row.status === 'REJECTED' ? null
                : el('button', { type: 'button', className: 'reject', textContent: 'ไม่ผ่าน', onclick: () => review(row, 'REJECTED') }));
    return el('tr', {},
        el('td', {}, el('div', { textContent: timeText(date) }),
            el('div', { className: 'meta', textContent: `${date.toLocaleDateString('th-TH')} · ${row.course_id}` }),
            lateText(row) ? el('div', { className: 'meta', textContent: lateText(row) }) : null),
        el('td', {}, el('div', { className: 'student' },
            el('span', { className: 'avatar', textContent: name.slice(0, 1), ariaHidden: 'true' }),
            el('span', {}, el('div', { textContent: name }),
                el('div', { className: 'meta', textContent: `${row.email} · ${row.student_id}` })))),
        el('td', { textContent: types.join(', ') || '—' }),
        el('td', { textContent: row.risk_score.toFixed(2) }),
        el('td', {}, el('span', { className: `status ${row.status}`, textContent: STATUS_TEXT[row.status] ?? row.status }), reviewed),
        el('td', {}, actions));
}

function renderReviewRows() {
    const rows = anomalies.filter(FILTERS[reviewFilter]);
    $('review-rows').replaceChildren(...rows.map(reviewRow));
    $('review-empty').hidden = rows.length > 0;
    document.querySelectorAll('.filter').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.filter === reviewFilter));
    });
}

async function renderReview() {
    $('review-error').textContent = '';
    const data = await api('/anomalies');
    anomalies = data.anomalies;
    $('stat-total').textContent = data.summary.total;
    $('stat-shared').textContent = data.summary.shared_device;
    $('stat-qr').textContent = data.summary.qr;
    $('stat-pending').textContent = data.summary.pending;
    renderReviewRows();
}

async function review(row, status) {
    const name = row.name ?? row.student_id;
    const text = status === 'PASSED' ? 'อนุมัติให้ผ่าน (เปลี่ยนกลับไม่ได้)' : 'ตัดสินว่าไม่ผ่าน';
    if (!confirm(`${text}: ${name} วิชา ${row.course_id}?`)) return;
    try {
        await api(`/attendance/${row.log_id}/review`, { method: 'POST', body: JSON.stringify({ status }) });
        await renderReview();
    } catch (error) {
        $('review-error').textContent = `บันทึกไม่ได้: ${error.message}`;
    }
}

document.querySelectorAll('.filter').forEach(button => button.addEventListener('click', () => {
    reviewFilter = button.dataset.filter;
    renderReviewRows();
}));

// ---------- Router ----------
async function route() {
    if (sessionStorage.getItem(ADMIN_TOKEN_KEY)) {
        closeSocket();
        await renderAdmin(location.hash.split('/')[2]);
        return;
    }
    if (!sessionStorage.getItem(TOKEN_KEY)) {
        closeSocket();
        show('login');
        return;
    }
    const [, page, code] = location.hash.split('/');
    if (page !== 'class') closeSocket();
    try {
        if (courses.length === 0 || !page) await loadCourses();
        const course = courses.find(item => item.course_code === code);
        if (page === 'class' && course) {
            show('class');
            await renderClass(course);
        } else if (page === 'review') {
            show('review');
            await renderReview();
        } else if (page === 'members' && course) {
            show('members');
            await renderMembers(course);
        } else {
            show('home');
            renderHome();
        }
    } catch (error) {
        if (sessionStorage.getItem(TOKEN_KEY)) alert(`โหลดข้อมูลไม่ได้: ${error.message}`);
    }
}

$('login-form').addEventListener('submit', async event => {
    event.preventDefault();
    sessionStorage.setItem(TOKEN_KEY, $('token').value);
    $('token').value = '';
    try {
        await loadCourses();
        $('login-error').textContent = '';
        route();
    } catch {
        sessionStorage.removeItem(TOKEN_KEY);
        $('login-error').textContent = 'รหัสไม่ถูกต้อง';
        show('login');
    }
});
$('show-password').addEventListener('change', () => {
    $('token').type = $('show-password').checked ? 'text' : 'password';
});
$('logout').addEventListener('click', async () => {
    if (sessionStorage.getItem(ADMIN_TOKEN_KEY)) await api('/logout', { method: 'POST' }, 'admin').catch(() => {});
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    courses = [];
    location.hash = '#/';
    route();
});

setInterval(() => {
    const now = new Date();
    $('clock').textContent = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
    $('clock-date').textContent = now.toLocaleDateString('th-TH');
    if (qrExpiresAt && !$('close').disabled) {
        $('qr-countdown').textContent = `QR ใหม่ใน ${Math.max(Math.ceil((qrExpiresAt - Date.now()) / 1000), 0)} วินาที`;
    }
}, 500);
window.addEventListener('hashchange', route);
route();
