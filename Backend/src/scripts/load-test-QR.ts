// Load test: N students scan the same QR at the same moment. Needs the Postgres and Redis containers running.
// Usage (from Backend/): npm run load-test-QR [-- 50 200 500]
// Runs its own API process on port 3100 against a throwaway database (cams_load_test), so real data is never touched.
// shortcut: students, API and database share this computer and skip the campus Wi-Fi and HTTPS proxy;
// repeat it from another machine against a staging copy before quoting production capacity.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { createRedis } from '../infra/redis.js';
import { scanMessage } from '../modules/attendance/attendance.controller.js';
import { hashToken, PRIVACY_VERSION } from '../modules/auth/index.js';
import { createQrTokens } from '../modules/risk/index.js';

const backend = path.join(import.meta.dirname, '..', '..');
try {
    process.loadEnvFile(path.join(backend, '..', '.env'));
} catch {
    // No .env: the docker compose defaults below apply.
}
const TEST_DB = 'cams_load_test';
const PORT = 3100;
const API = `http://127.0.0.1:${PORT}`;
const REDIS_URL = 'redis://127.0.0.1:6379/15'; // not database 0, which holds the real logins
const QR_SECRET = crypto.randomBytes(32).toString('hex');
const DUPLICATES = 50;
const db = {
    host: '127.0.0.1', port: 5432,
    user: process.env.POSTGRES_USER || 'cams_admin', password: process.env.POSTGRES_PASSWORD || 'cams_1234'
};

const levels = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [50, 200, 500, 1000];
if (!levels.every(level => Number.isInteger(level) && level >= 1 && level <= 5000)) {
    console.error('Usage: npm run load-test-QR [-- <students 1-5000> ...]');
    process.exit(1);
}

const qr = createQrTokens(QR_SECRET);
const students = Array.from({ length: Math.max(...levels) }, (_, index) => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    return {
        id: String(9900000000 + index),
        cookie: crypto.randomBytes(32).toString('base64url'),
        privateKey,
        publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
    };
});
type Student = typeof students[number];

async function createDatabase(admin: pg.Client) {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    const pool = new pg.Pool({ ...db, database: TEST_DB, max: 2 });
    const migrations = fs.readdirSync(path.join(backend, 'migrations')).sort();
    for (const file of ['init.sql', ...migrations.map(name => path.join('migrations', name))]) {
        await pool.query(fs.readFileSync(path.join(backend, file), 'utf8'));
    }
    const ids = students.map(student => student.id);
    await pool.query(
        'INSERT INTO user_device (external_user_id, signing_key) SELECT * FROM unnest($1::text[], $2::text[])',
        [ids, students.map(student => student.publicKey)]
    );
    await pool.query(
        'INSERT INTO privacy_consent (external_user_id, notice_version) SELECT unnest($1::text[]), $2',
        [ids, PRIVACY_VERSION]
    );
    return pool;
}

async function logIn(redis: ReturnType<typeof createRedis>) {
    const pipeline = redis.pipeline();
    for (const { id, cookie } of students) {
        const session = { studentId: id, deviceVerified: true, isSharedDevice: false, biometricAt: Date.now() };
        pipeline.set(`session:${hashToken(cookie)}`, JSON.stringify(session), 'EX', 600);
    }
    for (const [error] of await pipeline.exec() ?? []) if (error) throw error;
}

async function openSession(pool: pg.Pool): Promise<string> {
    const { rows } = await pool.query(
        `INSERT INTO attendance_session (course_id, geofence_polygon, valid_time_range, qr_secret_seed)
         SELECT 'CS101', geofence_polygon, tstzrange(NOW() - INTERVAL '1 minute', NOW() + INTERVAL '1 hour'), 'unused'
         FROM geofence_config RETURNING session_id`
    );
    return rows[0].session_id;
}

async function scan(student: Student, sessionId: string) {
    const body: any = {
        student_id: student.id, session_id: sessionId, latitude: 13.76725, longitude: 100.5143, elapsed_ms: 0,
        scan_id: crypto.randomUUID(), scanned_at: Date.now(), qr_token: qr.issue(sessionId).token
    };
    body.signature = crypto.sign('sha256', Buffer.from(scanMessage(body)),
        { key: student.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const started = performance.now();
    try {
        const response = await fetch(`${API}/api/attendance`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: `cams_session=${student.cookie}` },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15_000) // the phone's own limit (student-pwa/lib/attendance.js)
        });
        const reply: any = await response.json();
        return { result: response.ok ? reply.status : `${response.status} ${reply.error}`, ms: performance.now() - started };
    } catch (error: any) {
        return { result: error.cause?.code ?? error.name, ms: performance.now() - started };
    }
}

// The QR dies when it changes: start a burst with at least half a step left, so it does not cross the change.
async function waitForFreshQr() {
    const left = qr.issue('').expiresAt - Date.now();
    if (left < qr.stepMs / 2) await new Promise(resolve => setTimeout(resolve, left));
}

// Sends every scan at once; true when all PASSED and each student has exactly one row.
async function run(pool: pg.Pool, label: string, scanners: Student[]) {
    const sessionId = await openSession(pool);
    await waitForFreshQr();
    const started = performance.now();
    const replies = await Promise.all(scanners.map(student => scan(student, sessionId)));
    const seconds = (performance.now() - started) / 1000;
    const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS saved FROM attendance_log WHERE session_id = $1 AND status = 'PASSED'`, [sessionId]);
    const times = replies.map(reply => reply.ms).sort((a, b) => a - b);
    const at = (share: number) => Math.round(times[Math.ceil(times.length * share) - 1]);
    const results: Record<string, number> = {};
    for (const { result } of replies) results[result] = (results[result] ?? 0) + 1;
    const expected = new Set(scanners).size;
    const ok = results.PASSED === scanners.length && rows[0].saved === expected;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}: ${JSON.stringify(results)}, rows ${rows[0].saved}/${expected}, `
        + `${Math.round(scanners.length / seconds)} req/s, p50 ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms`);
    return ok;
}

const admin = new pg.Client({ ...db, database: 'postgres' });
const redis = createRedis({ REDIS_URL });
let pool: pg.Pool | undefined;
let api: ReturnType<typeof spawn> | undefined;
let failed = false;
try {
    await admin.connect();
    pool = await createDatabase(admin);
    await logIn(redis);
    api = spawn(process.execPath, [path.join(backend, 'dist', 'main.js')], {
        // Built from scratch: nothing from .env (real Student 360, SMTP, DATABASE_URL) may reach the test API.
        env: {
            SystemRoot: process.env.SystemRoot, PORT: String(PORT), QR_SECRET, REDIS_URL, STUDENT360_MODE: 'mock',
            DB_HOST: db.host, DB_PORT: String(db.port), DB_USER: db.user, DB_PASSWORD: db.password, DB_NAME: TEST_DB
        },
        stdio: ['ignore', 'ignore', 'inherit']
    });
    for (let tries = 0; ; tries++) {
        if (api.exitCode !== null) throw new Error('the test API stopped at startup');
        if (await fetch(API).then(() => true, () => false)) break;
        if (tries === 100) throw new Error('the test API did not start in 20 s');
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    await run(pool, 'warm-up', students.slice(0, 20));
    for (const level of levels) {
        if (!await run(pool, `${level} students at once`, students.slice(0, level))) failed = true;
    }
    if (!await run(pool, `1 student, ${DUPLICATES} scans at once`, Array(DUPLICATES).fill(students[0]))) failed = true;
} catch (error: any) {
    console.error('Load test could not run:', error.message || error.code);
    failed = true;
} finally {
    if (api && api.exitCode === null) {
        const closed = new Promise(resolve => api!.once('exit', resolve));
        api.kill();
        await closed;
    }
    await pool?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
    redis.disconnect();
}
process.exit(failed ? 1 : 0);
