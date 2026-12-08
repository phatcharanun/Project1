const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { afterEach, test } = require('node:test');
const { createApp } = require('../../Node');
const { createAuthConfig } = require('./auth');
const { createStudent360Mock } = require('../provider-bridge/mock');

const servers = [];

// In-memory stand-in for the ioredis commands auth.js uses (TTL ignored).
function createFakeRedis() {
    const store = new Map();
    return {
        store,
        async get(key) { return store.get(key) ?? null; },
        async getdel(key) { const v = store.get(key) ?? null; store.delete(key); return v; },
        async set(key, value, ...args) {
            if (args.includes('NX') && store.has(key)) return null;
            store.set(key, String(value));
            return 'OK';
        },
        async del(...keys) { keys.forEach(k => store.delete(k)); return keys.length; },
        async incr(key) { const v = Number(store.get(key) || 0) + 1; store.set(key, String(v)); return v; },
        async expire() { return 1; }
    };
}

// In-memory stand-in for the user_device queries in auth.js (active rows only).
function createFakePool(devices) {
    return {
        devices,
        async query(sql, params) {
            if (sql.includes('INSERT INTO user_device') && sql.includes('signing_key')) {
                const [studentId, key] = params;
                if (devices.some(d => d.signing_key === key && d.external_user_id !== studentId)) {
                    throw Object.assign(new Error('duplicate key'), { code: '23505' });
                }
                let row = devices.find(d => d.external_user_id === studentId);
                if (!row) devices.push(row = { external_user_id: studentId });
                row.signing_key ??= key;
                return { rowCount: 1, rows: [{ signing_key: row.signing_key }] };
            }
            if (sql.includes('INSERT INTO user_device')) {
                const [studentId, visitorId] = params;
                let row = devices.find(d => d.external_user_id === studentId);
                if (!row) devices.push(row = { external_user_id: studentId, device_fingerprint: visitorId });
                row.device_fingerprint ??= visitorId;
                return { rowCount: 1, rows: [{ device_fingerprint: row.device_fingerprint }] };
            }
            if (sql.includes('SELECT credential_id')) {
                const row = devices.find(d => d.external_user_id === params[0]);
                return { rowCount: row ? 1 : 0, rows: row ? [row] : [] };
            }
            if (sql.includes('FROM user_device')) {
                const [visitorId, studentId] = params;
                const n = devices.filter(d => d.device_fingerprint === visitorId && d.external_user_id !== studentId).length;
                return { rowCount: n, rows: [] };
            }
            return { rowCount: 0, rows: [] };
        }
    };
}

async function startApp({ devices = [], student360 = createStudent360Mock({ emailDomain: 'cdti.ac.th' }) } = {}) {
    const mails = [];
    const pool = createFakePool(devices);
    const redis = createFakeRedis();
    const app = createApp(pool, {
        redis,
        sendMail: async mail => { mails.push(mail); },
        config: createAuthConfig({}),
        student360
    });
    const server = app.listen(0);
    servers.push(server);
    await new Promise(resolve => server.once('listening', resolve));
    const post = async (path, body, cookie = '') => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie },
            body: JSON.stringify(body)
        });
        return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie') };
    };
    // Logs in with a fresh OTP; clears the resend cooldown so a test can log in again at once.
    const login = async (studentId, visitorId) => {
        await redis.del(`otp:cool:${studentId}`);
        await post('/otp/request', { student_id: studentId });
        const body = { student_id: studentId, code: codeFrom(mails.at(-1)) };
        if (visitorId !== undefined) body.visitor_id = visitorId;
        return post('/otp/verify', body);
    };
    const get = async (path, cookie = '') => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`, {
            headers: { cookie }
        });
        return { status: response.status, body: await response.json() };
    };
    return { post, get, mails, redis, pool, login };
}

const codeFrom = mail => mail.text.match(/\d{6}/)[0];

afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
});

test('OTP goes to the institution email derived from the student ID', async () => {
    const { post, mails, redis } = await startApp();
    const res = await post('/otp/request', { student_id: '6610301000' });
    assert.equal(res.status, 202);
    assert.equal(res.body.email, '6610301000@cdti.ac.th');
    assert.equal(mails[0].to, '6610301000@cdti.ac.th');
    assert.ok(!redis.store.get('otp:6610301000').includes(codeFrom(mails[0])), 'OTP stored hashed');
});

test('rejects malformed student IDs and enforces resend cooldown', async () => {
    const { post } = await startApp();
    assert.equal((await post('/otp/request', { student_id: 'abc' })).status, 400);
    assert.equal((await post('/otp/request', { student_id: '6610301000' })).status, 202);
    assert.equal((await post('/otp/request', { student_id: '6610301000' })).body.error, 'OTP_COOLDOWN');
});

const phoneA = 'a'.repeat(32);
const phoneB = 'b'.repeat(32);

test('correct OTP logs in once and binds the first device as primary', async () => {
    const { post, mails, pool, redis } = await startApp();
    await post('/otp/request', { student_id: '6610301000' });
    const ok = await post('/otp/verify', { student_id: '6610301000', code: codeFrom(mails[0]), visitor_id: phoneA });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { student_id: '6610301000', device_verified: true, is_shared_device: false });
    assert.match(ok.cookie, /cams_session=.+HttpOnly/);
    assert.deepEqual(pool.devices, [{ external_user_id: '6610301000', device_fingerprint: phoneA }]);
    const session = [...redis.store].find(([key]) => key.startsWith('session:'))[1];
    assert.deepEqual(JSON.parse(session), { studentId: '6610301000', deviceVerified: true, isSharedDevice: false });

    const reused = await post('/otp/verify', { student_id: '6610301000', code: codeFrom(mails[0]) });
    assert.equal(reused.body.error, 'OTP_EXPIRED');
});

test('a new device logs in but is not verified, and keeps the primary device', async () => {
    const { login, pool } = await startApp({ devices: [{ external_user_id: '6610301000', device_fingerprint: phoneA }] });
    assert.equal((await login('6610301000', phoneA)).body.device_verified, true);
    const other = await login('6610301000', phoneB);
    assert.equal(other.status, 200);
    assert.deepEqual(other.body, { student_id: '6610301000', device_verified: false, is_shared_device: false });
    assert.equal(pool.devices[0].device_fingerprint, phoneA);
});

test("logging in on another student's primary device is flagged as shared", async () => {
    const { login } = await startApp({ devices: [{ external_user_id: '6610301001', device_fingerprint: phoneA }] });
    const res = await login('6610301000', phoneA);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { student_id: '6610301000', device_verified: true, is_shared_device: true });
    assert.equal((await login('6610301000', phoneA)).body.is_shared_device, true);
});

test('a student bound by the old passkey login gets the first visitorId as primary', async () => {
    const { login, pool } = await startApp({ devices: [{ external_user_id: '6610301000', device_fingerprint: null }] });
    assert.equal((await login('6610301000', phoneA)).body.device_verified, true);
    assert.equal((await login('6610301000', phoneB)).body.device_verified, false);
    assert.equal(pool.devices[0].device_fingerprint, phoneA);
});

test('without a visitorId the login works, unverified and unbound', async () => {
    const { login, pool } = await startApp();
    const res = await login('6610301000', null);
    assert.deepEqual(res.body, { student_id: '6610301000', device_verified: false, is_shared_device: false });
    assert.deepEqual(pool.devices, []);
});

test('rejects a malformed visitorId before checking the OTP', async () => {
    const { login } = await startApp();
    for (const bad of ['short', 'A'.repeat(32), 123]) {
        assert.equal((await login('6610301000', bad)).body.error, 'INVALID_VISITOR_ID');
    }
});

test('locks the OTP after 5 wrong attempts', async () => {
    const { post, mails } = await startApp();
    await post('/otp/request', { student_id: '6610301000' });
    const wrong = codeFrom(mails[0]) === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) {
        assert.equal((await post('/otp/verify', { student_id: '6610301000', code: wrong })).body.error, 'OTP_INCORRECT');
    }
    const locked = await post('/otp/verify', { student_id: '6610301000', code: codeFrom(mails[0]) });
    assert.equal(locked.body.error, 'OTP_TOO_MANY_ATTEMPTS');
});

test('binding a passkey needs an OTP login and only one passkey per student', async () => {
    const { post, login, redis } = await startApp({
        devices: [{ external_user_id: '6610301001', device_fingerprint: null, credential_id: 'abc' }]
    });
    assert.equal((await post('/webauthn/register/options', {})).body.error, 'LOGIN_REQUIRED');

    const { cookie } = await login('6610301000', phoneA);
    const session = cookie.split(';')[0];
    const options = await post('/webauthn/register/options', {}, session);
    assert.equal(options.status, 200);
    assert.equal(options.body.rp.id, 'localhost');
    assert.equal(options.body.authenticatorSelection.userVerification, 'required');
    assert.ok(redis.store.get('reg:6610301000'));

    const bound = await login('6610301001', phoneB);
    const again = await post('/webauthn/register/options', {}, bound.cookie.split(';')[0]);
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'DEVICE_ALREADY_BOUND');
});

test('biometric login needs a bound passkey and a live challenge', async () => {
    const { post } = await startApp({
        devices: [
            { external_user_id: '6610301000', device_fingerprint: phoneA, credential_id: null },
            { external_user_id: '6610301001', device_fingerprint: null, credential_id: 'abc', transports: ['internal'] }
        ]
    });
    assert.equal((await post('/webauthn/login/options', { student_id: '6610301000' })).body.error, 'DEVICE_NOT_BOUND');
    const options = await post('/webauthn/login/options', { student_id: '6610301001' });
    assert.equal(options.body.allowCredentials[0].id, 'abc');
    const noChallenge = await post('/webauthn/login/verify', { student_id: '6610301002', response: { id: 'abc' } });
    assert.equal(noChallenge.body.error, 'CHALLENGE_EXPIRED');
    const badVisitor = await post('/webauthn/login/verify',
        { student_id: '6610301001', response: { id: 'abc' }, visitor_id: 'bad' });
    assert.equal(badVisitor.body.error, 'INVALID_REQUEST');
});

test("asking for login options again does not cancel the student's own challenge", async () => {
    const { post, redis } = await startApp({
        devices: [{ external_user_id: '6610301001', device_fingerprint: null, credential_id: 'abc' }]
    });
    const mine = (await post('/webauthn/login/options', { student_id: '6610301001' })).body.challenge;
    await post('/webauthn/login/options', { student_id: '6610301001' }); // e.g. someone else, same student ID
    assert.equal(redis.store.get(`auth:${mine}`), '6610301001');

    const signed = challenge => ({ id: 'abc', response: {
        clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge })).toString('base64url')
    } });
    const otherStudent = await post('/webauthn/login/verify', { student_id: '6610301002', response: signed(mine) });
    assert.equal(otherStudent.body.error, 'CHALLENGE_EXPIRED');
    assert.equal(redis.store.get(`auth:${mine}`), undefined, 'a challenge is used once, even by the wrong student');
});

const newPublicKey = () => crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ format: 'der', type: 'spki' }).toString('base64url');

test('device key: one P-256 key per student, and one student per key', async () => {
    const { post, login, pool } = await startApp();
    const key = newPublicKey();
    assert.equal((await post('/device-key', { public_key: key })).body.error, 'LOGIN_REQUIRED');

    const a = (await login('6610301000', null)).cookie;
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey
        .export({ format: 'der', type: 'spki' }).toString('base64url');
    for (const bad of [undefined, 'abc', rsa]) {
        assert.equal((await post('/device-key', { public_key: bad }, a)).body.error, 'INVALID_PUBLIC_KEY');
    }
    assert.equal((await post('/device-key', { public_key: key }, a)).status, 200);
    assert.equal((await post('/device-key', { public_key: key }, a)).status, 200, 'same key again is fine');
    assert.equal((await post('/device-key', { public_key: newPublicKey() }, a)).body.error, 'DEVICE_KEY_MISMATCH');
    assert.equal(pool.devices.find(d => d.external_user_id === '6610301000').signing_key, key);

    const b = (await login('6610301001', null)).cookie;
    assert.equal((await post('/device-key', { public_key: key }, b)).body.error, 'DEVICE_KEY_IN_USE');
});

test('a student Student 360 does not list as ACTIVE gets the same reply but no OTP', async () => {
    const { post, mails, redis } = await startApp();
    const res = await post('/otp/request', { student_id: '6610301015' });
    assert.equal(res.status, 202);
    assert.equal(res.body.email, '6610301015@cdti.ac.th');
    assert.equal(mails.length, 0);
    assert.equal(redis.store.get('otp:6610301015'), undefined);
});

test('no OTP is sent while Student 360 is unreachable', async () => {
    const down = { lookupStudent: async () => { throw new Error('timeout'); } };
    const { post, mails, redis } = await startApp({ student360: down });
    const res = await post('/otp/request', { student_id: '6610301000' });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, 'STUDENT360_UNAVAILABLE');
    assert.equal(mails.length, 0);
    assert.equal(redis.store.get('otp:cool:6610301000'), undefined, 'cooldown cleared so the student can retry');
});

test('/me returns the name from Student 360 for the logged-in student only', async () => {
    const { get, login } = await startApp();
    assert.equal((await get('/me')).status, 401);
    const { cookie } = await login('6610301000', null);
    const me = await get('/me', cookie.split(';')[0]);
    assert.equal(me.status, 200);
    assert.deepEqual(me.body, {
        student_id: '6610301000',
        email: '6610301000@cdti.ac.th',
        first_name_th: 'กานดา',
        last_name_th: 'สุขสันต์',
        student_status: 'ACTIVE'
    });
});
