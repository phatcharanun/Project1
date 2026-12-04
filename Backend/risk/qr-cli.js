// Demo stand-in for the teacher screen until teacher login exists: shows the Dynamic QR, new every 15 s.
// Usage (from Backend/): npm run qr [-- <course_code | session_id>]   (none: the newest open session)
// QR_SECRET must match the API's, so it is read from ../.env like docker compose does.
const http = require('node:http');
const path = require('node:path');
const { exec } = require('node:child_process');
const QRCode = require('qrcode');
const { createQrTokens } = require('./index');

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PORT = 4000;

try {
    process.loadEnvFile(path.join(__dirname, '..', '..', '.env'));
} catch {
    // No .env: QR_SECRET and DB settings must come from the shell.
}
process.env.DB_USER ??= process.env.POSTGRES_USER || 'cams_admin';
process.env.DB_PASSWORD ??= process.env.POSTGRES_PASSWORD || 'cams_1234';
process.env.DB_NAME ??= process.env.POSTGRES_DB || 'cams_db';

const qr = createQrTokens(process.env.QR_SECRET);

async function newestOpenSession(courseCode) {
    const pool = require('../database');
    try {
        const { rows } = await pool.query(
            `SELECT session_id, course_id FROM attendance_session
             WHERE valid_time_range @> NOW() AND ($1::text IS NULL OR course_id ILIKE $1)
             ORDER BY created_at DESC LIMIT 1`,
            [courseCode ?? null]
        );
        return rows[0];
    } finally {
        await pool.end();
    }
}

// Served over http (not a file) so the page asks for a fresh QR each time, and shows an error once this stops.
function serve(sessionId, label) {
    http.createServer(async (req, res) => {
        const { token, expiresAt } = qr.issue(sessionId);
        // Same payload Frontend/js/Geofence.js setGeofenceSessionFromQr reads.
        const payload = JSON.stringify({ session_id: sessionId, token });
        const svg = await QRCode.toString(payload, { type: 'svg', margin: 2 });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2">
<title>CAMS QR</title><body style="margin:0;display:grid;place-items:center;height:100vh;font-family:sans-serif">
<div style="width:min(85vh,90vw)">${svg}<p style="text-align:center">${label}<br>${sessionId}<br>
token ${token} · QR ใหม่เวลา ${new Date(expiresAt).toLocaleTimeString()}</p></div>`);
    }).on('error', error => {
        console.error(error.code === 'EADDRINUSE'
            ? `Port ${PORT} is busy: another \`npm run qr\` is still running. Close it, or open http://127.0.0.1:${PORT}`
            : `Could not start the QR page: ${error.message}`);
        process.exit(1);
    }).listen(PORT, '127.0.0.1', () => {
        // 127.0.0.1, not localhost: some browsers try ::1 for localhost, where this server does not listen.
        const url = `http://127.0.0.1:${PORT}`;
        console.log(`${label} ${sessionId}`);
        console.log(`QR page: ${url}  (new QR every ${qr.stepMs / 1000} s; keep this window open, Ctrl+C to stop)`);
        exec(process.platform === 'win32' ? `start "" "${url}"` : `open "${url}"`);
    });
}

async function main() {
    let sessionId = process.argv[2];
    let label = '';
    if (!SESSION_ID_PATTERN.test(sessionId || '')) {
        const session = await newestOpenSession(sessionId);
        if (!session) {
            console.error(`No open session${sessionId ? ` for ${sessionId}` : ''}: run \`npm run session -- <course_code>\` first.`);
            process.exit(1);
        }
        ({ session_id: sessionId, course_id: label } = session);
    }
    if (!SESSION_ID_PATTERN.test(sessionId)) {
        console.error('Usage: npm run qr [-- <course_code | session_id>]');
        process.exit(1);
    }
    serve(sessionId, label);
}

main().catch(error => {
    console.error('Could not start the QR page:', error.message);
    process.exit(1);
});
