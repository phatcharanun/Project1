// Teacher Classroom Dashboard API (Feature 4): courses, open/close an attendance session, live check-ins,
// and the Dynamic QR pushed over WebSocket.
const crypto = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');
const { audit } = require('../admin/admin');

const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// How often the dashboard gets the check-in list over the socket.
const ATTENDANCE_PUSH_MS = 3000;

// shortcut: teachers log in with a per-teacher token from TEACHER_TOKENS ("T001=secret,T002=secret");
// replace with Microsoft SSO (teacher role) once the institute's Entra ID app is registered.
function parseTeacherTokens(value) {
    const tokens = new Map();
    for (const pair of String(value ?? '').split(',').map(item => item.trim()).filter(Boolean)) {
        const [teacherId, token] = pair.split('=');
        if (!teacherId || !token || token.length < 16) {
            throw new Error('TEACHER_TOKENS: use "T001=<16+ char token>,T002=..."');
        }
        tokens.set(token, teacherId);
    }
    return tokens;
}

function teacherFromToken(tokens, given) {
    if (typeof given !== 'string') return null;
    const givenHash = crypto.createHash('sha256').update(given).digest();
    for (const [token, teacherId] of tokens) {
        if (crypto.timingSafeEqual(givenHash, crypto.createHash('sha256').update(token).digest())) return teacherId;
    }
    return null;
}

// shortcut: courses come from the Student 360 mock schedule (one class a day, no weekday);
// switch to the live teacher schedule API when Student 360 offers one.
function loadCourses() {
    return require('../provider-bridge/mock-data.json').active_schedule;
}

function teacherCourses(teacherId, courses = loadCourses()) {
    return courses.filter(course => course.teacher?.teacher_id === teacherId);
}

async function qrMessage(qr, sessionId) {
    const { token, expiresAt } = qr.issue(sessionId);
    // Same payload Frontend/student-pwa/js/Geofence.js setGeofenceSessionFromQr reads.
    const svg = await QRCode.toString(JSON.stringify({ session_id: sessionId, token }), { type: 'svg', margin: 2 });
    return { type: 'qr', svg, expires_at: expiresAt, step_ms: qr.stepMs };
}

async function readAttendance(pool, sessionId) {
    const { rows } = await pool.query(
        `SELECT external_user_id AS student_id, status, risk_score, risk_reasons AS reasons,
                scanned_at, created_at AS synced_at, override_by
         FROM attendance_log WHERE session_id = $1::uuid
         ORDER BY (status = 'PASSED'), scanned_at DESC`,
        [sessionId]
    );
    const names = studentNames();
    return rows.map(row => ({ ...row, risk_score: Number(row.risk_score), name: names.get(row.student_id) ?? null }));
}

// shortcut: names from the Student 360 mock; use Student 360 API 1 per student once it is live.
function studentNames() {
    return new Map(require('../provider-bridge/mock-data.json').students
        .map(student => [student.student_id, `${student.first_name_th} ${student.last_name_th}`]));
}

// Anomaly review page: a check-in is an anomaly when it was not PASSED by the risk engine (FLAGGED/REJECTED,
// or PASSED later by a teacher) or came from a phone shared with another student.
const ANOMALY_LIMIT = 200;
async function readAnomalies(pool, courseCodes, emailDomain) {
    const { rows } = await pool.query(
        `SELECT l.log_id, l.external_user_id AS student_id, s.course_id, l.status, l.risk_score,
                COALESCE(l.risk_reasons, '{}') AS reasons, l.scanned_at, l.created_at AS synced_at, l.override_by,
                COALESCE(l.is_shared_device, FALSE) AS is_shared_device
         FROM attendance_log l
         JOIN attendance_session s ON s.session_id = l.session_id
         WHERE s.course_id = ANY($1::text[])
            AND (l.status <> 'PASSED' OR l.override_by IS NOT NULL OR l.is_shared_device)
         ORDER BY l.scanned_at DESC
         LIMIT ${ANOMALY_LIMIT}`,
        [courseCodes]
    );
    const names = studentNames();
    const anomalies = rows.map(row => ({
        ...row, risk_score: Number(row.risk_score), name: names.get(row.student_id) ?? null,
        email: `${row.student_id}@${emailDomain}`
    }));
    return {
        anomalies,
        summary: {
            total: anomalies.length,
            shared_device: anomalies.filter(row => row.is_shared_device).length,
            qr: anomalies.filter(row => row.reasons.includes('QR')).length,
            pending: anomalies.filter(row => row.status === 'FLAGGED' && !row.override_by).length
        }
    };
}

function createTeacherRouter({
    pool, tokens, qr, courses = loadCourses, emailDomain = process.env.STUDENT_EMAIL_DOMAIN || 'cdti.ac.th'
}) {
    const router = express.Router();

    router.use((req, res, next) => {
        const teacherId = teacherFromToken(tokens, req.get('authorization')?.replace(/^Bearer /, ''));
        if (!teacherId) return res.status(401).json({ error: 'TEACHER_LOGIN_REQUIRED' });
        req.teacherId = teacherId;
        return next();
    });

    // The session's course must be one of this teacher's courses.
    async function ownedSession(req, res) {
        if (!sessionIdPattern.test(req.params.id)) {
            res.status(400).json({ error: 'INVALID_SESSION_ID' });
            return null;
        }
        const { rows } = await pool.query(
            `SELECT session_id, course_id, lower(valid_time_range) AS opens_at, upper(valid_time_range) AS closes_at,
                    valid_time_range @> NOW() AS active
             FROM attendance_session WHERE session_id = $1::uuid`,
            [req.params.id]
        );
        const session = rows[0];
        if (!session || !teacherCourses(req.teacherId, courses()).some(c => c.course_code === session.course_id)) {
            res.status(404).json({ error: 'SESSION_NOT_FOUND' });
            return null;
        }
        return session;
    }

    router.get('/courses', async (req, res, next) => {
        try {
            const mine = teacherCourses(req.teacherId, courses());
            // The newest session of each course, so a reloaded dashboard finds the open one again.
            const { rows } = await pool.query(
                `SELECT DISTINCT ON (course_id) course_id, session_id, valid_time_range @> NOW() AS active
                 FROM attendance_session WHERE course_id = ANY($1::text[])
                 ORDER BY course_id, created_at DESC`,
                [mine.map(course => course.course_code)]
            );
            const latest = new Map(rows.map(row => [row.course_id, row]));
            return res.json({
                teacher: { teacher_id: req.teacherId, name: mine[0]?.teacher.name ?? null },
                courses: mine.map(course => ({
                    course_code: course.course_code,
                    course_name: course.course_name,
                    section: course.section,
                    room_name: course.schedule.room_name,
                    start_time: course.schedule.start_time,
                    end_time: course.schedule.end_time,
                    total_students: course.total_students,
                    open_session_id: latest.get(course.course_code)?.active ? latest.get(course.course_code).session_id : null
                }))
            });
        } catch (error) {
            return next(error);
        }
    });

    // Opens scanning from now for `minutes` (default: until the class ends, at least 5 minutes).
    router.post('/sessions', async (req, res, next) => {
        const { course_code: courseCode, minutes } = req.body || {};
        const course = teacherCourses(req.teacherId, courses()).find(c => c.course_code === courseCode);
        if (!course) return res.status(404).json({ error: 'COURSE_NOT_FOUND' });
        if (minutes !== undefined && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 360)) {
            return res.status(400).json({ error: 'INVALID_MINUTES' });
        }
        try {
            // One open session per course: starting again returns the open one.
            const open = await pool.query(
                `SELECT session_id FROM attendance_session
                 WHERE course_id = $1 AND valid_time_range @> NOW() ORDER BY created_at DESC LIMIT 1`,
                [courseCode]
            );
            if (open.rows[0]) return res.json({ session_id: open.rows[0].session_id, already_open: true });

            // Class end in Thai time (UTC+7), as the schedule is written.
            const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
            const classEnd = Date.parse(`${today}T${course.schedule.end_time}:00+07:00`);
            const untilEnd = Math.round((classEnd - Date.now()) / 60_000);
            const length = minutes ?? Math.max(untilEnd, 5);
            // The course's own polygon set on the admin page (course_geofence), else the default geofence_config.
            const { rows } = await pool.query(
                `INSERT INTO attendance_session (course_id, geofence_polygon, valid_time_range, qr_secret_seed)
                 -- $1::text in both places: course_id is VARCHAR, course_code TEXT, and Postgres needs one type.
                 SELECT $1::text, COALESCE((SELECT geofence_polygon FROM course_geofence WHERE course_code = $1::text),
                    geofence_polygon),
                    tstzrange(NOW(), NOW() + $2::int * INTERVAL '1 minute'), 'unused'
                 FROM geofence_config WHERE config_id = 1
                 RETURNING session_id, upper(valid_time_range) AS closes_at`,
                // qr_secret_seed is NOT NULL but unused: QR tokens come from QR_SECRET (risk/qr-token.js).
                [courseCode, length]
            );
            if (!rows[0]) return res.status(503).json({ error: 'GEOFENCE_NOT_CONFIGURED' });
            await audit(pool, { actor: req.teacherId, role: 'teacher', action: 'SESSION_OPEN', target: courseCode,
                detail: { session_id: rows[0].session_id, minutes: length } });
            return res.status(201).json({ session_id: rows[0].session_id, closes_at: rows[0].closes_at });
        } catch (error) {
            return next(error);
        }
    });

    // Past and open sessions of one course, newest first, so the members page still finds a closed session's
    // check-ins after a reload. A closed session nobody checked in to is left out (opened by mistake).
    router.get('/courses/:code/sessions', async (req, res, next) => {
        if (!teacherCourses(req.teacherId, courses()).some(c => c.course_code === req.params.code)) {
            return res.status(404).json({ error: 'COURSE_NOT_FOUND' });
        }
        try {
            const { rows } = await pool.query(
                `SELECT s.session_id, lower(s.valid_time_range) AS opens_at, upper(s.valid_time_range) AS closes_at,
                        s.valid_time_range @> NOW() AS active, COUNT(l.session_id)::int AS checked_in
                 FROM attendance_session s
                 LEFT JOIN attendance_log l ON l.session_id = s.session_id
                 WHERE s.course_id = $1
                 GROUP BY s.session_id
                 HAVING COUNT(l.session_id) > 0 OR s.valid_time_range @> NOW()
                 ORDER BY lower(s.valid_time_range) DESC
                 LIMIT 50`,
                [req.params.code]
            );
            return res.json({ sessions: rows });
        } catch (error) {
            return next(error);
        }
    });

    // Anomalies across this teacher's courses, newest first.
    router.get('/anomalies', async (req, res, next) => {
        try {
            const codes = teacherCourses(req.teacherId, courses()).map(course => course.course_code);
            return res.json(await readAnomalies(pool, codes, emailDomain));
        } catch (error) {
            return next(error);
        }
    });

    // Teacher decision on a FLAGGED or REJECTED check-in: PASSED or REJECTED, recorded in override_by.
    // A PASSED check-in is final: it may already be sent to Student 360, which has no undo.
    router.post('/attendance/:logId/review', async (req, res, next) => {
        const { status } = req.body || {};
        if (!sessionIdPattern.test(req.params.logId)) return res.status(400).json({ error: 'INVALID_LOG_ID' });
        if (status !== 'PASSED' && status !== 'REJECTED') return res.status(400).json({ error: 'INVALID_STATUS' });
        try {
            const codes = teacherCourses(req.teacherId, courses()).map(course => course.course_code);
            const { rows } = await pool.query(
                `UPDATE attendance_log l SET status = $2, override_by = $3, reviewed_at = NOW()
                 FROM attendance_session s
                 WHERE l.log_id = $1::uuid AND s.session_id = l.session_id AND s.course_id = ANY($4::text[])
                    AND l.status <> 'PASSED'
                 RETURNING l.log_id, l.status, l.override_by`,
                [req.params.logId, status, req.teacherId, codes]
            );
            if (!rows[0]) return res.status(404).json({ error: 'CHECK_IN_NOT_REVIEWABLE' });
            await audit(pool, { actor: req.teacherId, role: 'teacher', action: 'CHECKIN_REVIEW', target: req.params.logId,
                detail: { status } });
            return res.json(rows[0]);
        } catch (error) {
            return next(error);
        }
    });

    router.get('/sessions/:id', async (req, res, next) => {
        try {
            const session = await ownedSession(req, res);
            if (!session) return undefined;
            return res.json({ ...session, attendance: await readAttendance(pool, session.session_id) });
        } catch (error) {
            return next(error);
        }
    });

    // Ends scanning now. Scans made before this keep syncing (attendance.js accepts scans inside the range).
    router.post('/sessions/:id/close', async (req, res, next) => {
        try {
            const session = await ownedSession(req, res);
            if (!session) return undefined;
            const closed = await pool.query(
                `UPDATE attendance_session SET valid_time_range = tstzrange(lower(valid_time_range), NOW())
                 WHERE session_id = $1::uuid AND valid_time_range @> NOW()`,
                [session.session_id]
            );
            if (closed.rowCount > 0) {
                await audit(pool, { actor: req.teacherId, role: 'teacher', action: 'SESSION_CLOSE', target: session.course_id,
                    detail: { session_id: session.session_id } });
            }
            return res.json({ session_id: session.session_id, closed: true });
        } catch (error) {
            return next(error);
        }
    });

    return router;
}

// WebSocket /api/teacher/ws. A browser cannot set headers on a WebSocket, so the first message carries the
// token: {"token": "...", "session_id": "..."}. Then the server pushes {type:"qr"} each QR step and
// {type:"attendance"} every ATTENDANCE_PUSH_MS, and {type:"closed"} once the session ends.
// shortcut: check-ins are polled from Postgres; publish them on Redis from attendance.js if many classes run at once.
function attachTeacherSocket(server, { pool, tokens, qr, courses = loadCourses }) {
    const wss = new WebSocketServer({ server, path: '/api/teacher/ws', maxPayload: 1024 });
    wss.on('connection', socket => {
        // A socket that never says hello is closed after 10 s.
        const timers = [setTimeout(() => socket.close(), 10_000)];
        const stop = () => timers.forEach(clearTimeout);
        socket.on('close', stop);
        const send = message => socket.readyState === socket.OPEN && socket.send(JSON.stringify(message));
        const fail = error => {
            send({ type: 'error', error });
            socket.close();
        };

        socket.once('message', async data => {
            clearTimeout(timers[0]);
            let hello;
            try {
                hello = JSON.parse(data);
            } catch {
                return fail('INVALID_JSON');
            }
            const teacherId = teacherFromToken(tokens, hello?.token);
            if (!teacherId) return fail('TEACHER_LOGIN_REQUIRED');
            if (typeof hello.session_id !== 'string' || !sessionIdPattern.test(hello.session_id)) {
                return fail('INVALID_SESSION_ID');
            }
            const sessionId = hello.session_id;
            try {
                const { rows } = await pool.query(
                    'SELECT course_id FROM attendance_session WHERE session_id = $1::uuid', [sessionId]);
                if (!rows[0] || !teacherCourses(teacherId, courses()).some(c => c.course_code === rows[0].course_id)) {
                    return fail('SESSION_NOT_FOUND');
                }
            } catch {
                return fail('INTERNAL_SERVER_ERROR');
            }

            const pushQr = async () => {
                try {
                    const active = await pool.query(
                        'SELECT valid_time_range @> NOW() AS active FROM attendance_session WHERE session_id = $1::uuid',
                        [sessionId]);
                    if (!active.rows[0]?.active) {
                        send({ type: 'closed' });
                        return;
                    }
                    const message = await qrMessage(qr, sessionId);
                    send(message);
                    // Redraw right when the token changes.
                    timers[0] = setTimeout(pushQr, Math.max(message.expires_at - Date.now(), 200));
                } catch (error) {
                    console.error('[teacher ws] QR push failed:', error.message);
                    timers[0] = setTimeout(pushQr, 2000);
                }
            };
            const pushAttendance = async () => {
                try {
                    send({ type: 'attendance', attendance: await readAttendance(pool, sessionId) });
                } catch (error) {
                    console.error('[teacher ws] attendance push failed:', error.message);
                }
                timers[1] = setTimeout(pushAttendance, ATTENDANCE_PUSH_MS);
            };
            pushQr();
            pushAttendance();
            return undefined;
        });
    });
    return wss;
}

module.exports = { createTeacherRouter, attachTeacherSocket, parseTeacherTokens, teacherCourses };
