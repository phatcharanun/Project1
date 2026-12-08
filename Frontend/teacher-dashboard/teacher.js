// Teacher Classroom Dashboard: #/ (courses + timetable), #/class/<code> (Dynamic QR + live list),
// #/members/<code> (members). Talks to /api/teacher (Backend/modules/teacher/teacher.js).
const TOKEN_KEY = 'cams_teacher_token';
const STATUS_TEXT = { PASSED: 'ผ่าน', FLAGGED: '⚠ ความเสี่ยงสูง', REJECTED: '✕ ไม่ผ่าน' };
const REASON_TEXT = {
    QR: 'QR ไม่ถูกต้อง/หมดอายุ', GEOFENCE: 'อยู่นอกพื้นที่ห้อง', NETWORK: 'ไม่ได้ใช้เครือข่ายสถาบัน',
    BIOMETRIC: 'ไม่ได้ยืนยันลายนิ้วมือ/ใบหน้า', DEVICE_KEY: 'อุปกรณ์ไม่ตรงกับที่ลงทะเบียน',
    TIME: 'สแกนนอกเวลา/ส่งช้า', TRAVEL: 'ตำแหน่งเปลี่ยนเร็วผิดปกติ'
};
const FIRST_HOUR = 8;
// Exclusive: one column per hour from FIRST_HOUR, so the last header is 18:00 (the 18:00-19:00 slot).
const LAST_HOUR = 19;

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

async function api(path, options = {}) {
    const response = await fetch(`/api/teacher${path}`, {
        ...options,
        headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${sessionStorage.getItem(TOKEN_KEY)}`
        }
    });
    const body = await response.json().catch(() => ({}));
    if (response.status === 401) {
        sessionStorage.removeItem(TOKEN_KEY);
        route();
    }
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    return body;
}

function show(view) {
    document.querySelectorAll('.view').forEach(node => { node.hidden = node.id !== `view-${view}`; });
    $('logout').hidden = view === 'login';
}

const timeText = value => new Date(value).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });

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
    const grid = $('timetable');
    grid.style.gridTemplateColumns = `80px repeat(${hours}, minmax(64px, 1fr))`;
    grid.replaceChildren(el('div', { className: 'hour', textContent: 'เวลา' }),
        ...Array.from({ length: hours }, (_, i) => el('div', {
            className: 'hour', textContent: `${FIRST_HOUR + i}:00`
        })));
    courses.forEach((course, index) => {
        const toColumn = time => {
            const [h, m] = time.split(':').map(Number);
            return Math.min(Math.max(Math.round(h + m / 60) - FIRST_HOUR, 0), hours) + 2;
        };
        grid.append(
            el('div', { className: 'day', textContent: index === 0 ? 'วันนี้' : '', style: `grid-row:${index + 2}` }),
            el('button', {
                type: 'button', className: 'slot',
                style: `grid-row:${index + 2};grid-column:${toColumn(course.start_time)}/${toColumn(course.end_time)}`,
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
                    + (reasons ? ` · ${reasons}` : '')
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
async function renderMembers(course) {
    $('members-course').textContent = `${course.course_code} ${course.course_name}`;
    $('back-class').href = `#/class/${course.course_code}`;
    const id = sessionId ?? course.open_session_id;
    const list = id ? (await api(`/sessions/${id}`)).attendance : [];
    const present = list.filter(person => person.status !== 'REJECTED').length;
    $('count-present').textContent = present;
    $('count-absent').textContent = Math.max(course.total_students - present, 0);
    $('members-list').replaceChildren(...list.map(personRow));
    if (list.length === 0) $('members-list').append(el('li', { className: 'muted', textContent: 'ยังไม่มีผู้เช็คชื่อ' }));
}

// ---------- Router ----------
async function route() {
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
$('logout').addEventListener('click', () => {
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
