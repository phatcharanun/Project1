const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');
const WebSocket = require('ws');
const { createApp } = require('../../Node');
const { createAuthConfig } = require('../auth/auth');
const { createQrTokens } = require('../risk');
const { attachTeacherSocket, parseTeacherTokens } = require('./teacher');

const qr = createQrTokens('test-qr-secret-that-is-at-least-32-bytes');
const tokens = parseTeacherTokens('T001=teacher-one-token-123,T002=teacher-two-token-456');
const mine = '00000000-0000-4000-8000-000000000001'; // CS101, taught by T001
const servers = [];

afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise(resolve => {
        server.closeAllConnections?.();
        server.close(resolve);
    })));
});

async function start({ active = true } = {}) {
    const queries = [];
    const pool = {
        query: async (sql, params) => {
            queries.push({ sql, params });
            if (sql.includes('DISTINCT ON')) return { rows: [] };
            if (sql.includes('INSERT INTO attendance_session')) return { rows: [{ session_id: mine, closes_at: new Date() }] };
            if (sql.includes('FROM attendance_log')) {
                return { rows: [{ student_id: '6610301000', status: 'FLAGGED', risk_score: '0.35', reasons: ['GEOFENCE'], scanned_at: new Date() }] };
            }
            if (sql.includes('valid_time_range @> NOW() ORDER BY')) return { rows: [] };
            if (sql.includes('FROM attendance_session')) {
                return { rows: params[0] === mine ? [{ session_id: mine, course_id: 'CS101', active }] : [] };
            }
            return { rows: [], rowCount: 1 };
        }
    };
    const app = createApp(pool, { redis: {}, sendMail: async () => {}, config: createAuthConfig({}), qr, teacherTokens: tokens });
    const server = app.listen(0);
    servers.push(server);
    await new Promise(resolve => server.once('listening', resolve));
    attachTeacherSocket(server, { pool, tokens, qr });
    const base = `127.0.0.1:${server.address().port}`;
    const call = (path, { token = 'teacher-one-token-123', method = 'GET', body } = {}) =>
        fetch(`http://${base}/api/teacher${path}`, {
            method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            body: body && JSON.stringify(body)
        }).then(async res => ({ status: res.status, body: await res.json() }));
    return { call, queries, base };
}

test('TEACHER_TOKENS needs teacher=token pairs with long tokens', () => {
    assert.equal(parseTeacherTokens('').size, 0);
    assert.throws(() => parseTeacherTokens('T001=short'));
    assert.throws(() => parseTeacherTokens('no-separator-token-here'));
});

test('every teacher route needs a valid teacher token', async () => {
    const { call } = await start();
    assert.equal((await call('/courses', { token: 'wrong-token-wrong-token' })).status, 401);
    assert.equal((await call('/courses', { token: '' })).status, 401);
});

test('a teacher sees only their own courses', async () => {
    const { call } = await start();
    const res = await call('/courses');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.courses.map(course => course.course_code), ['CS101', 'CS104']);
    assert.equal(res.body.teacher.teacher_id, 'T001');
});

test('a teacher opens a session only for their own course', async () => {
    const { call, queries } = await start();
    assert.equal((await call('/sessions', { method: 'POST', body: { course_code: 'CS102' } })).status, 404);
    assert.equal((await call('/sessions', { method: 'POST', body: { course_code: 'CS101', minutes: 0 } })).status, 400);
    const res = await call('/sessions', { method: 'POST', body: { course_code: 'CS101', minutes: 15 } });
    assert.equal(res.status, 201);
    assert.equal(res.body.session_id, mine);
    assert.deepEqual(queries.find(q => q.sql.includes('INSERT')).params, ['CS101', 15]);
});

test('close and attendance are refused for another teacher', async () => {
    const { call, queries } = await start();
    assert.equal((await call(`/sessions/${mine}/close`, { method: 'POST', token: 'teacher-two-token-456' })).status, 404);
    assert.equal(queries.some(q => q.sql.includes('UPDATE')), false);
    const closed = await call(`/sessions/${mine}/close`, { method: 'POST' });
    assert.deepEqual(closed.body, { session_id: mine, closed: true });
    const detail = await call(`/sessions/${mine}`);
    assert.equal(detail.body.attendance[0].status, 'FLAGGED');
    assert.equal(detail.body.attendance[0].risk_score, 0.35);
    assert.equal(detail.body.attendance[0].name, 'กานดา สุขสันต์');
});

function firstMessages(base, hello, count) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://${base}/api/teacher/ws`);
        const messages = [];
        ws.on('open', () => ws.send(JSON.stringify(hello)));
        ws.on('message', data => {
            messages.push(JSON.parse(data));
            if (messages.length >= count) {
                ws.close();
                resolve(messages);
            }
        });
        ws.on('close', () => resolve(messages));
        ws.on('error', reject);
    });
}

test('the socket pushes a QR whose token the attendance check accepts, and the check-ins', async () => {
    const { base } = await start();
    const messages = await firstMessages(base, { token: 'teacher-one-token-123', session_id: mine }, 2);
    const qrMessage = messages.find(m => m.type === 'qr');
    assert.match(qrMessage.svg, /^<svg/);
    assert.ok(qrMessage.expires_at > Date.now());
    assert.equal(qr.verify(mine, qr.issue(mine).token), true);
    assert.equal(messages.find(m => m.type === 'attendance').attendance.length, 1);
});

test('the socket refuses a wrong token, another teacher, and reports a closed session', async () => {
    const { base } = await start();
    assert.deepEqual(await firstMessages(base, { token: 'nope', session_id: mine }, 1),
        [{ type: 'error', error: 'TEACHER_LOGIN_REQUIRED' }]);
    assert.deepEqual(await firstMessages(base, { token: 'teacher-two-token-456', session_id: mine }, 1),
        [{ type: 'error', error: 'SESSION_NOT_FOUND' }]);
    const closed = await start({ active: false });
    const messages = await firstMessages(closed.base, { token: 'teacher-one-token-123', session_id: mine }, 2);
    assert.ok(messages.some(m => m.type === 'closed'));
});
