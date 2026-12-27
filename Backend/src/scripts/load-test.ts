// Load test: N students go through the whole student flow at the same moment, one step at a time:
// OTP login, fingerprint (WebAuthn) registration, device key, fingerprint check before scanning, and the Dynamic QR scan.
// Needs the Postgres and Redis containers running. Usage (from Backend/): npm run load-test [-- 50 200 500]
// Login only (OTP + fingerprint, no QR scan): npm run load-test-login [-- 50 200 500]
// Runs its own API process on port 3100 against a throwaway database (cams_load_test), so real data is never touched.
// shortcut: students, API and database share this computer and skip the campus Wi-Fi and HTTPS proxy, and the
// fingerprint is a software authenticator (no phone sensor); repeat from other machines against a staging copy
// before quoting production capacity.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { scanMessage } from '../modules/attendance/attendance.controller.js';
import { PRIVACY_VERSION } from '../modules/auth/index.js';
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
const ORIGIN = 'http://localhost:3000'; // the API's default WEBAUTHN_ORIGIN and RP_ID
const RP_ID_HASH = crypto.createHash('sha256').update('localhost').digest();
const QR_SECRET = crypto.randomBytes(32).toString('hex');
const OTP_MAX_PER_IP_PER_HOUR = 2000; // same as auth.controller.ts
const DUPLICATES = 50;
const db = {
    host: '127.0.0.1', port: 5432,
    user: process.env.POSTGRES_USER || 'cams_admin', password: process.env.POSTGRES_PASSWORD || 'cams_1234'
};

const loginOnly = process.argv.includes('--login');
const args = process.argv.slice(2).filter(arg => arg !== '--login');
const levels = args.length ? args.map(Number) : [50, 200, 500, 1000, 1500,2000,3000, 5000];
if (!levels.every(level => Number.isInteger(level) && level >= 1 && level <= 5000)) {
    console.error('Usage: npm run load-test [-- <students 1-5000> ...]');
    process.exit(1);
}
const qr = createQrTokens(QR_SECRET);
// Random per run: Redis (database 15) keeps OTP cooldowns and per-IP counters for up to an hour.
const runId = crypto.randomInt(1000, 10000);
let nextStudent = 0;

// --- A student's phone: cookie jar, IP, device signing key and a software passkey ---
function newStudent(ip = `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${crypto.randomInt(1, 255)}`) {
    const signing = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    return {
        id: `9${runId}${String(nextStudent++).padStart(5, '0')}`,
        ip,
        cookie: '',
        signing,
        passkey: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }),
        credentialId: crypto.randomBytes(16)
    };
}
type Student = ReturnType<typeof newStudent>;

async function post(student: Student, route: string, body: unknown) {
    const response = await fetch(`${API}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: student.cookie, 'x-forwarded-for': student.ip },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000) // the phone's own limit (student-pwa/lib/attendance.js)
    });
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    if (cookie) student.cookie = cookie;
    const reply: any = await response.json();
    if (!response.ok) throw new Error(`${response.status} ${reply.error}`);
    return reply;
}

// Minimal CBOR (RFC 8949) for the attestation object: maps, ints, text and byte strings only.
function cbor(value: unknown): Buffer {
    const head = (major: number, n: number) => n < 24 ? Buffer.from([major << 5 | n])
        : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255]);
    if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
    if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
    if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
    const entries = value instanceof Map ? [...value] : Object.entries(value as object);
    return Buffer.concat([head(5, entries.length), ...entries.flatMap(([key, item]) => [cbor(key), cbor(item)])]);
}

const clientData = (type: string, challenge: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin: ORIGIN, crossOrigin: false }));
// Flags: user present (0x01) + user verified (0x04, the fingerprint/face) [+ attested credential (0x40)].
const authData = (flags: number, extra = Buffer.alloc(0)) =>
    Buffer.concat([RP_ID_HASH, Buffer.from([flags]), Buffer.alloc(4), extra]);

// navigator.credentials.create(): a passkey with "none" attestation, as a phone's platform authenticator sends.
function createPasskey(student: Student, challenge: string) {
    const { x, y } = student.passkey.publicKey.export({ format: 'jwk' });
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1],
        [-2, Buffer.from(x!, 'base64url')], [-3, Buffer.from(y!, 'base64url')]]));
    const length = Buffer.from([0, student.credentialId.length]);
    const data = authData(0x45, Buffer.concat([Buffer.alloc(16), length, student.credentialId, cose]));
    const id = student.credentialId.toString('base64url');
    return {
        id, rawId: id, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
        response: {
            clientDataJSON: clientData('webauthn.create', challenge).toString('base64url'),
            attestationObject: cbor({ fmt: 'none', attStmt: {}, authData: data }).toString('base64url'),
            transports: ['internal']
        }
    };
}

// navigator.credentials.get(): the fingerprint/face check, signed by the passkey.
function usePasskey(student: Student, challenge: string) {
    const client = clientData('webauthn.get', challenge);
    const data = authData(0x05);
    const signature = crypto.sign('sha256', Buffer.concat([data, crypto.createHash('sha256').update(client).digest()]),
        student.passkey.privateKey);
    const id = student.credentialId.toString('base64url');
    return {
        id, rawId: id, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
        response: {
            clientDataJSON: client.toString('base64url'),
            authenticatorData: data.toString('base64url'),
            signature: signature.toString('base64url')
        }
    };
}

// --- The test API and where its OTP mails go (no SMTP: the dev mailer prints them) ---
const otpWaiters = new Map<string, (code: string) => void>();
function startApi() {
    const api = spawn(process.execPath, [path.join(backend, 'dist', 'main.js')], {
        // Built from scratch: nothing from .env (real Student 360, SMTP, DATABASE_URL) may reach the test API.
        env: {
            SystemRoot: process.env.SystemRoot, PORT: String(PORT), QR_SECRET, STUDENT360_MODE: 'mock',
            REDIS_URL: 'redis://127.0.0.1:6379/15', // not database 0, which holds the real logins
            TRUST_PROXY: '1', // X-Forwarded-For gives each student their own IP
            DB_HOST: db.host, DB_PORT: String(db.port), DB_USER: db.user, DB_PASSWORD: db.password, DB_NAME: TEST_DB
        },
        stdio: ['ignore', 'pipe', 'inherit']
    });
    let buffered = '';
    api.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
        buffered += chunk;
        const mail = /to=(\d{10})@\S+[^\n]*\n[^\n]*?(\d{6})/g;
        let match;
        let used = 0;
        while ((match = mail.exec(buffered))) {
            otpWaiters.get(match[1])?.(match[2]);
            used = mail.lastIndex;
        }
        buffered = buffered.slice(used).slice(-10_000);
    });
    return api;
}

const otpMail = (student: Student) => new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no OTP mail')), 15_000);
    otpWaiters.set(student.id, code => {
        clearTimeout(timer);
        otpWaiters.delete(student.id);
        resolve(code);
    });
});

// --- The student flow, in the order the PWA runs it ---
const steps: Record<string, (student: Student, sessionId: string) => Promise<string>> = {
    'OTP request': async student => {
        const mail = otpMail(student);
        mail.catch(() => {});
        await post(student, '/api/auth/otp/request', { student_id: student.id, privacy_version: PRIVACY_VERSION });
        (student as any).code = await mail;
        return 'OK';
    },
    'OTP verify (login)': async student => {
        await post(student, '/api/auth/otp/verify', {
            student_id: student.id, code: (student as any).code, privacy_version: PRIVACY_VERSION,
            visitor_id: crypto.randomBytes(16).toString('hex')
        });
        return 'OK';
    },
    'fingerprint register': async student => {
        const options = await post(student, '/api/auth/webauthn/register/options', {});
        await post(student, '/api/auth/webauthn/register/verify', { response: createPasskey(student, options.challenge) });
        return 'OK';
    },
    'device key': async student => {
        const publicKey = student.signing.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
        await post(student, '/api/auth/device-key', { public_key: publicKey });
        return 'OK';
    },
    'fingerprint before scan': async student => {
        const options = await post(student, '/api/auth/webauthn/login/options', { student_id: student.id });
        await post(student, '/api/auth/webauthn/login/verify', {
            student_id: student.id, response: usePasskey(student, options.challenge),
            visitor_id: crypto.randomBytes(16).toString('hex')
        });
        return 'OK';
    },
    'QR scan': async (student, sessionId) => {
        const body: any = {
            student_id: student.id, session_id: sessionId, latitude: 13.76725, longitude: 100.5143, elapsed_ms: 0,
            scan_id: crypto.randomUUID(), scanned_at: Date.now(), qr_token: qr.issue(sessionId).token
        };
        body.signature = crypto.sign('sha256', Buffer.from(scanMessage(body)),
            { key: student.signing.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
        return (await post(student, '/api/attendance', body)).status;
    }
};

// The QR dies when it changes: start a burst with at least half a step left, so it does not cross the change.
async function waitForFreshQr() {
    const left = qr.issue('').expiresAt - Date.now();
    if (left < qr.stepMs / 2) await new Promise(resolve => setTimeout(resolve, left));
}

// Runs one step for every student at once. A student whose step fails skips the later steps.
async function step(name: string, students: Student[], sessionId: string, expect = 'OK') {
    if (name === 'QR scan') await waitForFreshQr();
    const started = performance.now();
    const replies = await Promise.all(students.map(async student => {
        const begin = performance.now();
        const result = await steps[name](student, sessionId).catch((error: Error) => error.message);
        return { student, result, ms: performance.now() - begin };
    }));
    const seconds = (performance.now() - started) / 1000;
    const times = replies.map(reply => reply.ms).sort((a, b) => a - b);
    const at = (share: number) => Math.round(times[Math.ceil(times.length * share) - 1]);
    const results: Record<string, number> = {};
    for (const { result } of replies) results[result] = (results[result] ?? 0) + 1;
    const passed = replies.filter(reply => reply.result === expect).map(reply => reply.student);
    console.log(`  ${passed.length === students.length ? 'OK  ' : 'FAIL'} ${name.padEnd(24)} ${JSON.stringify(results)}, `
        + `${Math.round(students.length / seconds)} students/s, p50 ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms`);
    return passed;
}

async function openSession(pool: pg.Pool): Promise<string> {
    const { rows } = await pool.query(
        `INSERT INTO attendance_session (course_id, geofence_polygon, valid_time_range, qr_secret_seed)
         SELECT 'CS101', geofence_polygon, tstzrange(NOW() - INTERVAL '1 minute', NOW() + INTERVAL '1 hour'), 'unused'
         FROM geofence_config RETURNING session_id`
    );
    return rows[0].session_id;
}

async function flow(pool: pg.Pool, students: Student[]) {
    const sessionId = await openSession(pool);
    let left = students;
    for (const name of Object.keys(steps)) {
        if (loginOnly && name === 'QR scan') continue;
        left = await step(name, left, sessionId, name === 'QR scan' ? 'PASSED' : 'OK');
    }
    if (loginOnly) {
        const ok = left.length === students.length;
        console.log(`  ${ok ? 'OK  ' : 'FAIL'} logged in with fingerprint: ${left.length}/${students.length}`);
        return ok;
    }
    const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS saved FROM attendance_log WHERE session_id = $1 AND status = 'PASSED'`, [sessionId]);
    const ok = left.length === students.length && rows[0].saved === students.length;
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} PASSED rows in attendance_log: ${rows[0].saved}/${students.length}`);
    return ok;
}

async function createDatabase(admin: pg.Client) {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    const pool = new pg.Pool({ ...db, database: TEST_DB, max: 2 });
    const migrations = fs.readdirSync(path.join(backend, 'migrations')).sort();
    for (const file of ['init.sql', ...migrations.map(name => path.join('migrations', name))]) {
        await pool.query(fs.readFileSync(path.join(backend, file), 'utf8'));
    }
    return pool;
}

const admin = new pg.Client({ ...db, database: 'postgres' });
let pool: pg.Pool | undefined;
let api: ReturnType<typeof spawn> | undefined;
let failed = false;
try {
    await admin.connect();
    pool = await createDatabase(admin);
    api = startApi();
    for (let tries = 0; ; tries++) {
        if (api.exitCode !== null) throw new Error('the test API stopped at startup');
        if (await fetch(API).then(() => true, () => false)) break;
        if (tries === 100) throw new Error('the test API did not start in 20 s');
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    console.log('warm-up, 20 students:');
    await flow(pool, Array.from({ length: 20 }, () => newStudent()));
    for (const level of levels) {
        console.log(`${level} students at once, each from their own IP:`);
        if (!await flow(pool, Array.from({ length: level }, () => newStudent()))) failed = true;
    }

    if (!loginOnly) {
        console.log(`1 student, ${DUPLICATES} scans at once:`);
        const [student] = await step('OTP request', [newStudent()], '');
        for (const name of ['OTP verify (login)', 'fingerprint register', 'device key', 'fingerprint before scan']) {
            await step(name, [student], '');
        }
        const sessionId = await openSession(pool);
        await step('QR scan', Array(DUPLICATES).fill(student), sessionId, 'PASSED');
        const { rows } = await pool.query('SELECT COUNT(*)::int AS saved FROM attendance_log WHERE session_id = $1', [sessionId]);
        console.log(`  ${rows[0].saved === 1 ? 'OK  ' : 'FAIL'} rows in attendance_log: ${rows[0].saved}/1`);
        if (rows[0].saved !== 1) failed = true;
    }

    // Not a pass/fail check: shows the OTP limit when a whole campus reaches the API through one NAT IP.
    const shared = OTP_MAX_PER_IP_PER_HOUR + 50;
    console.log(`INFO ${shared} students log in at once from one shared IP (campus NAT), limit ${OTP_MAX_PER_IP_PER_HOUR} OTP/IP/hour:`);
    const campusIp = `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.1`;
    await step('OTP request', Array.from({ length: shared }, () => newStudent(campusIp)), '');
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
}
process.exit(failed ? 1 : 0);
