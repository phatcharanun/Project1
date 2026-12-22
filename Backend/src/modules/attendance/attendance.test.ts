import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, test } from 'node:test';
import { closeApps, startApp } from '../../testing.js';
import { createAuthConfig, hashToken } from '../auth/index.js';
import { createQrTokens } from '../risk/index.js';

const studentId = '6610301000';
const token = 'test-token';
const scan = {
    student_id: studentId,
    session_id: '00000000-0000-4000-8000-000000000001',
    latitude: 13.7672,
    longitude: 100.5142,
    elapsed_ms: 1000
};
// Stands in for the key the phone keeps in IndexedDB; the server only has the public half.
const deviceKey = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const publicKey = deviceKey.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
const otherKey = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const qr = createQrTokens('test-qr-secret-that-is-at-least-32-bytes');

// Signs like Frontend/student-pwa/lib/attendance.js signScan: P1363 (r||s), as WebCrypto outputs.
function sign(body, key = deviceKey.privateKey) {
    const message = ['cams-scan-v2', body.scan_id, body.student_id, body.session_id, body.latitude, body.longitude,
        body.scanned_at, body.qr_token ?? ''].join('|');
    return crypto.sign('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}

const openSession = {
    course_id: 'CS101', existing_status: null,
    active: true, scanned_in_time: true, sync_open: true, inside: true, signing_key: publicKey
};
afterEach(closeApps);

// The scan the phone sends: signed by signWith (null: unsigned), then changed by `after` (tampering).
function signed(body, signWith, after) {
    const full: any = {
        ...scan, scan_id: crypto.randomUUID(), scanned_at: Date.now(),
        qr_token: qr.issue(scan.session_id, Date.now() - (body.elapsed_ms ?? scan.elapsed_ms)).token, ...body
    };
    if (signWith) full.signature = sign(full, signWith);
    return { ...full, ...after };
}

async function submit({ session = openSession as any, body = {}, cookie = `cams_session=${token}`,
    login = { studentId, deviceVerified: true, isSharedDevice: false, biometricAt: Date.now() } as any,
    conflict = null as string | null, path = '/api/attendance', signWith = deviceKey.privateKey as crypto.KeyObject | null,
    after = {}, network = undefined as any, consented = true } = {}) {
    const store = new Map([[`session:${hashToken(token)}`, JSON.stringify(login)]]);
    const inserts: any[] = [];
    const pool = {
        query: async (sql, params) => {
            if (sql.includes('INSERT INTO attendance_log')) {
                inserts.push(params);
                return { rowCount: conflict ? 0 : 1, rows: [] };
            }
            if (sql.includes('FROM privacy_consent')) return { rowCount: consented ? 1 : 0, rows: [] };
            if (sql.startsWith('SELECT status')) return { rowCount: 1, rows: [{ status: conflict }] };
            return { rowCount: session ? 1 : 0, rows: session ? [{ scanned_at: new Date(), ...session }] : [] };
        }
    };
    const redis: any = { get: async key => store.get(key) ?? null, del: async key => store.delete(key) };
    const { base } = await startApp({ pool, redis, sendMail: async () => {}, config: createAuthConfig({}), qr, network });
    const response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(signed(body, signWith, after))
    });
    return { status: response.status, body: await response.json(), inserts, store };
}

test('a fresh scan in an open session passes', async () => {
    const res = await submit();
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, {
        status: 'PASSED', course_id: 'CS101', duplicate: false, risk_score: 0, reasons: [],
        course: { course_code: 'CS101', course_name: 'Computer Programming', section: '001', room_name: '15312', teacher_name: 'อาจารย์สมศรี การยาง' }
    });
    assert.equal(res.inserts.length, 1);
    assert.equal(res.inserts[0][2], 0);
    assert.deepEqual(res.inserts[0][10], []);
});

test('a scan too far from another check-in of the student is FLAGGED for travel', async () => {
    // 2 km away 2 minutes earlier: 60 km/h.
    const res = await submit({ session: { ...openSession, travel_mps: 2000 / 120 } });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.reasons, ['TRAVEL']);
    assert.equal(res.body.status, 'FLAGGED');
    assert.equal(res.body.risk_score, 0.1);
});

test('a late sync is flagged, whether or not the session is still open', async () => {
    assert.equal((await submit({ body: { elapsed_ms: 121_000 } })).body.status, 'FLAGGED');
    assert.equal((await submit({ session: { ...openSession, active: false } })).body.status, 'FLAGGED');
});

test('a scan outside the area is flagged, not refused', async () => {
    const res = await submit({ session: { ...openSession, inside: false } });
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'FLAGGED');
    assert.equal(res.inserts.length, 1);
});

test('only a fresh scan inside the area upgrades a flagged result', async () => {
    const flagged = { ...openSession, existing_status: 'FLAGGED' };
    const upgraded = await submit({ session: flagged });
    assert.equal(upgraded.body.status, 'PASSED');
    assert.equal(upgraded.inserts.length, 1);
    for (const change of [{ inside: false }, { active: false }]) {
        const res = await submit({ session: { ...flagged, ...change } });
        assert.equal(res.body.status, 'FLAGGED');
        assert.equal(res.inserts.length, 0);
    }
});

test('scans outside the session time or sync window are not logged', async () => {
    const rejected = [
        [{ scanned_in_time: false }, 410, 'SESSION_NOT_ACTIVE'],
        [{ sync_open: false }, 410, 'SESSION_NOT_ACTIVE']
    ];
    for (const [change, status, error] of rejected) {
        const res = await submit({ session: { ...openSession, ...(change as object) } });
        assert.equal(res.status, status);
        assert.equal(res.body.error, error);
        assert.equal(res.inserts.length, 0);
    }
    assert.equal((await submit({ session: null })).body.error, 'SESSION_NOT_FOUND');
});

test('resending returns the logged result, even after the sync window', async () => {
    const res = await submit({
        session: { ...openSession, existing_status: 'PASSED', sync_open: false, risk_score: '0.00', risk_reasons: [] }
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
        status: 'PASSED', course_id: 'CS101', duplicate: true, risk_score: 0, reasons: [],
        course: { course_code: 'CS101', course_name: 'Computer Programming', section: '001', room_name: '15312', teacher_name: 'อาจารย์สมศรี การยาง' }
    });
    assert.equal((await submit({ conflict: 'FLAGGED' })).body.status, 'FLAGGED');
});

test('copies the login device flags into the attendance log', async () => {
    const res = await submit({ login: { studentId, deviceVerified: false, isSharedDevice: true } });
    assert.deepEqual(res.inserts[0].slice(7, 9), [false, true]);
});

test('records the IP the check-in came from, without scoring it', async () => {
    const res = await submit();
    assert.match(res.inserts[0][11], /^(::ffff:)?127\.0\.0\.1$/); // the test client connects from 127.0.0.1
    assert.equal(res.body.status, 'PASSED');
});

test('a check-in passes only with a valid signature by the registered device key', async () => {
    const passed = await submit();
    assert.equal(passed.body.status, 'PASSED');
    assert.equal(passed.inserts[0][9], true);
    const flagged = [
        { signWith: null },
        { signWith: otherKey.privateKey },
        { after: { latitude: 13.7 } },
        { after: { scanned_at: Date.now() - 3_600_000 } },
        { after: { signature: 'not-a-signature' } },
        { session: { ...openSession, signing_key: null } }
    ];
    for (const options of flagged) {
        const res = await submit(options);
        assert.equal(res.body.status, 'FLAGGED', JSON.stringify(options));
        assert.equal(res.inserts[0][9], false);
    }
});

test('a check-in passes only with the Dynamic QR token shown at the scan time', async () => {
    // The QR shown just before the one on screen at the scan time.
    const stale = qr.issue(scan.session_id, Date.now() - scan.elapsed_ms - qr.stepMs).token;
    const otherSession = qr.issue('00000000-0000-4000-8000-000000000002').token;
    for (const body of [{ qr_token: undefined }, { qr_token: stale }, { qr_token: otherSession }, { qr_token: 42 }]) {
        const res = await submit({ body });
        assert.equal(res.status, 201);
        assert.equal(res.body.status, 'REJECTED', JSON.stringify(body));
    }
    // A token changed after signing is no longer a valid token.
    const swapped = await submit({ after: { qr_token: qr.issue(scan.session_id).token.replace(/^./, c => c === 'A' ? 'B' : 'A') } });
    assert.equal(swapped.body.status, 'REJECTED');
});

test('a check-in passes only with a fingerprint/face check near the scan time', async () => {
    const base = { studentId, deviceVerified: true, isSharedDevice: false };
    for (const login of [base, { ...base, biometricAt: Date.now() - 10 * 60_000 }]) {
        const res = await submit({ login });
        assert.equal(res.body.status, 'FLAGGED');
        assert.deepEqual(res.body.reasons, ['BIOMETRIC']);
        assert.equal(res.body.risk_score, 0.2);
    }
});

test('the risk score adds up every failed factor', async () => {
    const login = { studentId, deviceVerified: true, isSharedDevice: false };
    const res = await submit({ session: { ...openSession, inside: false }, login });
    assert.deepEqual(res.body.reasons, ['GEOFENCE', 'BIOMETRIC']);
    assert.equal(res.body.risk_score, 0.55);
    assert.deepEqual(res.inserts[0].slice(2, 3), [0.55]);
});

test('a REJECTED check-in may be replaced by a later FLAGGED or PASSED scan', async () => {
    const rejected = { ...openSession, existing_status: 'REJECTED' };
    assert.equal((await submit({ session: rejected, body: { qr_token: undefined } })).body.duplicate, true);
    const flagged = await submit({ session: { ...rejected, inside: false } });
    assert.equal(flagged.body.status, 'FLAGGED');
    assert.equal(flagged.inserts.length, 1);
});

test('a later scan with the same status replaces the result only with a lower risk score', async () => {
    const login = { studentId, deviceVerified: true, isSharedDevice: false }; // no biometric: FLAGGED, 0.2
    const flagged = { ...openSession, existing_status: 'FLAGGED', risk_reasons: ['GEOFENCE'] };
    const lower = await submit({ session: { ...flagged, risk_score: '0.30' }, login });
    assert.deepEqual([lower.body.status, lower.body.risk_score, lower.body.duplicate], ['FLAGGED', 0.2, false]);
    assert.equal(lower.inserts.length, 1);
    for (const saved of ['0.20', '0.10']) {
        const res = await submit({ session: { ...flagged, risk_score: saved }, login });
        assert.deepEqual([res.body.duplicate, res.body.risk_score], [true, Number(saved)]);
        assert.equal(res.inserts.length, 0);
    }
    // A PASSED check-in off the campus network may still improve to a clean PASSED.
    const passed = { ...openSession, existing_status: 'PASSED', risk_score: '0.15', risk_reasons: ['NETWORK'] };
    assert.equal((await submit({ session: passed })).inserts.length, 1);
});

test('off the campus network adds the NETWORK weight but still passes', async () => {
    const off = await submit({ network: () => false });
    assert.deepEqual([off.body.status, off.body.reasons, off.body.risk_score], ['PASSED', ['NETWORK'], 0.15]);
    const on = await submit({ network: ip => typeof ip === 'string' });
    assert.deepEqual([on.body.status, on.body.reasons], ['PASSED', []]);
});

test('needs an OTP login for the same student', async () => {
    assert.equal((await submit({ cookie: '' })).body.error, 'LOGIN_REQUIRED');
    assert.equal((await submit({ cookie: 'cams_session=wrong' })).body.error, 'LOGIN_REQUIRED');
    // A session from the old passkey login has no device flags.
    assert.equal((await submit({ login: { studentId, credentialId: 'abc' } })).body.error, 'LOGIN_REQUIRED');
    assert.equal((await submit({ body: { student_id: '6610301999' } })).body.error, 'STUDENT_MISMATCH');
});

test('a check-in without consent to the Privacy Notice is refused and not logged', async () => {
    const res = await submit({ consented: false });
    assert.deepEqual([res.status, res.body.error, res.inserts.length], [403, 'CONSENT_REQUIRED', 0]);
});

test('rejects malformed scans', async () => {
    for (const body of [{ session_id: 'x' }, { latitude: 91 }, { longitude: '100' }, { elapsed_ms: -1 }]) {
        assert.equal((await submit({ body })).status, 400);
    }
});

test('logout ends the session', async () => {
    const res = await submit({ path: '/api/auth/logout' });
    assert.equal(res.status, 200);
    assert.equal(res.store.size, 0);
});

test('a student sees only their own teacher reviews, without the teacher id', async () => {
    const store = new Map([[`session:${hashToken(token)}`, JSON.stringify({ studentId, deviceVerified: true, isSharedDevice: false })]]);
    const queries: any[] = [];
    const pool = {
        query: async (sql, params) => {
            queries.push(params);
            return { rows: [{ log_id: 'l1', session_id: scan.session_id, course_id: 'CS101', status: 'PASSED' }] };
        }
    };
    const redis: any = { get: async key => store.get(key) ?? null, del: async () => {} };
    const { base } = await startApp({ pool, redis, sendMail: async () => {}, config: createAuthConfig({}), qr });
    const url = `${base}/api/attendance/reviews`;
    const ok = await fetch(url, { headers: { cookie: `cams_session=${token}` } });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).reviews[0].status, 'PASSED');
    assert.deepEqual(queries, [[studentId]]);
    assert.equal((await fetch(url)).status, 401);
});
