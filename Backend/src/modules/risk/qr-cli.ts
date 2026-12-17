// Demo stand-in for the teacher screen until teacher login exists: shows the Dynamic QR, new every 10 s.
// Usage (from Backend/): npm run qr [-- <course_code | session_id>]   (none: the newest open session)
// QR_SECRET must match the API's, so it is read from ../.env like docker compose does.
import http from 'node:http';
import path from 'node:path';
import { exec } from 'node:child_process';
import QRCode from 'qrcode';
import { createQrTokens } from './index.js';
import { createPool } from '../../infra/database.js';
import { mockCourses } from '../provider-bridge/index.js';

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PORT = 4000;

try {
    // dist/modules/risk/ -> the repository root.
    process.loadEnvFile(path.join(import.meta.dirname, '..', '..', '..', '..', '.env'));
} catch {
    // No .env: QR_SECRET and DB settings must come from the shell.
}
process.env.DB_USER ??= process.env.POSTGRES_USER || 'cams_admin';
process.env.DB_PASSWORD ??= process.env.POSTGRES_PASSWORD || 'cams_1234';
process.env.DB_NAME ??= process.env.POSTGRES_DB || 'cams_db';

const qr = createQrTokens(process.env.QR_SECRET);

// arg: a session_id, a course code (newest open session of it), or nothing (newest open session).
async function findSession(arg: string | undefined) {
    const pool = createPool(process.env);
    const byId = SESSION_ID_PATTERN.test(arg || '');
    try {
        const { rows } = await pool.query(
            `SELECT session_id, course_id FROM attendance_session
             WHERE CASE WHEN $2 THEN session_id::text = lower($1::text)
                   ELSE valid_time_range @> NOW() AND ($1::text IS NULL OR course_id ILIKE $1) END
             ORDER BY created_at DESC LIMIT 1`,
            [arg ?? null, byId]
        );
        return rows[0];
    } finally {
        await pool.end();
    }
}

// Served over http (not a file) so the page asks for a fresh QR each time, and shows an error once this stops.
// Warns, never blocks: a session opened outside its class time (npm run session at another hour) still works.
// shortcut: class times come from the Student 360 mock schedule; use getActiveSchedule() when the live API exists.
function scheduleWarning(courseId: string, now = Date.now()) {
    const course = mockCourses().find(c => c.course_code === courseId);
    if (!course) return `ไม่พบวิชา ${courseId} ในตารางเรียน`;
    const today = new Date(now + 7 * 3600_000).toISOString().slice(0, 10); // schedule times are Thai time
    const { start_time: from, end_time: to } = course.schedule;
    const inClass = now >= Date.parse(`${today}T${from}:00+07:00`) && now <= Date.parse(`${today}T${to}:00+07:00`);
    return inClass ? null : `ตอนนี้อยู่นอกเวลาเรียนของ ${courseId} (${from}-${to}) ตามตาราง`;
}

function serve(sessionId: string, label: string) {
    http.createServer(async (req, res) => {
        const { token, expiresAt } = qr.issue(sessionId);
        // Same payload Frontend/student-pwa/lib/qr.js parseAttendanceQr reads.
        const payload = JSON.stringify({ session_id: sessionId, token });
        const svg = await QRCode.toString(payload, { type: 'svg', margin: 2 });
        const warning = scheduleWarning(label);
        const banner = warning
            ? `<p style="background:#fde68a;color:#78350f;padding:8px 12px;text-align:center">⚠ ${warning}</p>` : '';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2">
<title>CAMS QR</title><body style="margin:0;display:grid;place-items:center;height:100vh;font-family:sans-serif">
<div style="width:min(85vh,90vw)">${banner}${svg}<p style="text-align:center">${label}<br>${sessionId}<br>
token ${token} · QR ใหม่เวลา ${new Date(expiresAt).toLocaleTimeString()}</p></div>`);
    }).on('error', (error: NodeJS.ErrnoException) => {
        console.error(error.code === 'EADDRINUSE'
            ? `Port ${PORT} is busy: another \`npm run qr\` is still running. Close it, or open http://127.0.0.1:${PORT}`
            : `Could not start the QR page: ${error.message}`);
        process.exit(1);
    }).listen(PORT, '127.0.0.1', () => {
        // 127.0.0.1, not localhost: some browsers try ::1 for localhost, where this server does not listen.
        const url = `http://127.0.0.1:${PORT}`;
        console.log(`${label} ${sessionId}`);
        const warning = scheduleWarning(label);
        if (warning) console.warn(`WARNING: ${warning}`);
        console.log(`QR page: ${url}  (new QR every ${qr.stepMs / 1000} s; keep this window open, Ctrl+C to stop)`);
        exec(process.platform === 'win32' ? `start "" "${url}"` : `open "${url}"`);
    });
}

async function main() {
    const arg = process.argv[2];
    const session = await findSession(arg);
    if (!session) {
        console.error(`No open session${arg ? ` for ${arg}` : ''}: run \`npm run session -- <course_code>\` first.`);
        process.exit(1);
    }
    serve(session.session_id, session.course_id);
}

main().catch(error => {
    console.error('Could not start the QR page:', error.message);
    process.exit(1);
});
