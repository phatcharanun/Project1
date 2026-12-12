const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');
const { createApp } = require('../../Node');
const { createAuthConfig } = require('../auth/auth');
const { createQrTokens } = require('../risk');
const { parseAdminEmails, polygonFrom } = require('./admin');

const servers = [];
afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
});

// geojson.io's output for one drawn rectangle.
const drawn = {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[
        [100.5141, 13.7673], [100.5144, 13.7673], [100.5144, 13.7671], [100.5141, 13.7671], [100.5141, 13.7673]
    ]] } }]
};

function createFakeRedis() {
    const store = new Map();
    return {
        store,
        async get(key) { return store.get(key) ?? null; },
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

async function start() {
    const queries = [];
    const mails = [];
    const pool = {
        query: async (sql, params) => {
            queries.push({ sql, params });
            if (sql.includes('FROM risk_config')) return { rows: [{ factor: 'NETWORK', weight: '0.30', soft: false }] };
            if (sql.includes('INSERT INTO course_geofence')) return { rows: [{ area_m2: 1100.5 }] };
            if (sql.includes('UPDATE user_device')) {
                return { rows: params[0] === '6610301000' ? [{ device_id: 'd1' }] : [] };
            }
            return { rows: [], rowCount: 0 };
        }
    };
    const app = createApp(pool, {
        redis: createFakeRedis(), sendMail: async mail => { mails.push(mail); }, config: createAuthConfig({}),
        qr: createQrTokens('test-qr-secret-that-is-at-least-32-bytes'), adminEmails: parseAdminEmails('Admin@Test.ac.th')
    });
    const server = app.listen(0);
    servers.push(server);
    await new Promise(resolve => server.once('listening', resolve));
    const call = async (path, { token, method = 'GET', body } = {}) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin${path}`, {
            method,
            headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
            body: body && JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    };
    const login = async () => {
        await call('/otp/request', { method: 'POST', body: { email: 'admin@test.ac.th' } });
        const code = mails.at(-1).text.match(/\d{6}/)[0];
        return (await call('/otp/verify', { method: 'POST', body: { email: 'admin@test.ac.th', code } })).body.token;
    };
    return { call, login, mails, queries };
}

test('polygonFrom reads geojson.io output and refuses broken polygons', () => {
    assert.deepEqual(polygonFrom(drawn), drawn.features[0].geometry);
    assert.deepEqual(polygonFrom(drawn.features[0]), drawn.features[0].geometry);
    const ring = drawn.features[0].geometry.coordinates[0];
    assert.equal(polygonFrom({ type: 'Polygon', coordinates: [ring.slice(0, -1)] }), null, 'not closed');
    assert.equal(polygonFrom({ type: 'Polygon', coordinates: [[[200, 0], [1, 1], [1, 0], [200, 0]]] }), null, 'out of range');
    assert.equal(polygonFrom({ type: 'Point', coordinates: [100, 13] }), null);
    assert.equal(polygonFrom(null), null);
});

test('only an ADMIN_EMAILS address gets an OTP, and the token opens the admin API', async () => {
    const { call, login, mails } = await start();
    assert.equal((await call('/risk')).status, 401);
    assert.equal((await call('/otp/request', { method: 'POST', body: { email: 'other@test.ac.th' } })).status, 202);
    assert.equal(mails.length, 0);
    const wrong = await call('/otp/verify', { method: 'POST', body: { email: 'other@test.ac.th', code: '123456' } });
    assert.equal(wrong.status, 400);

    const token = await login();
    assert.equal(mails[0].to, 'admin@test.ac.th');
    const me = await call('/me', { token });
    assert.deepEqual(me.body, { email: 'admin@test.ac.th' });
    assert.equal((await call('/logout', { token, method: 'POST' })).status, 200);
    assert.equal((await call('/me', { token })).status, 401);
});

test('risk weights: stored values override defaults, and bad input is refused', async () => {
    const { call, login, queries } = await start();
    const token = await login();
    const { body } = await call('/risk', { token });
    const network = body.factors.find(f => f.factor === 'NETWORK');
    assert.deepEqual(network, { factor: 'NETWORK', weight: 0.3, soft: false, default_weight: 0.15, default_soft: true });

    for (const factors of [[{ factor: 'NOPE', weight: 0.1, soft: false }], [{ factor: 'GEOFENCE', weight: 1.5, soft: false }],
        [{ factor: 'GEOFENCE', weight: 0.123, soft: false }], [], 'x']) {
        assert.equal((await call('/risk', { token, method: 'PUT', body: { factors } })).status, 400, JSON.stringify(factors));
    }
    const saved = await call('/risk', { token, method: 'PUT', body: { factors: [{ factor: 'GEOFENCE', weight: 0.5, soft: false }] } });
    assert.equal(saved.status, 200);
    const audit = queries.find(q => q.sql.includes('INSERT INTO audit_log') && q.params[2] === 'RISK_UPDATE');
    assert.deepEqual(JSON.parse(audit.params[4]).changes, [{ factor: 'GEOFENCE', weight: [0.35, 0.5], soft: [false, false] }]);
});

test('geofence: saves a drawn polygon for a known course and logs it', async () => {
    const { call, login, queries } = await start();
    const token = await login();
    assert.equal((await call('/courses/NOPE/geofence', { token, method: 'PUT', body: { geojson: drawn } })).status, 404);
    assert.equal((await call('/courses/CS101/geofence', { token, method: 'PUT', body: { geojson: { type: 'Point' } } })).status, 400);
    const saved = await call('/courses/CS101/geofence', { token, method: 'PUT', body: { geojson: drawn } });
    assert.deepEqual(saved.body, { course_code: 'CS101', area_m2: 1100.5 });
    assert.ok(queries.some(q => q.sql.includes('INSERT INTO audit_log') && q.params[2] === 'GEOFENCE_SET' && q.params[3] === 'CS101'));
});

test('device reset revokes the active device and logs who did it', async () => {
    const { call, login, queries } = await start();
    const token = await login();
    assert.equal((await call('/devices/abc/reset', { token, method: 'POST' })).status, 400);
    assert.equal((await call('/devices/6610301999/reset', { token, method: 'POST' })).status, 404);
    const reset = await call('/devices/6610301000/reset', { token, method: 'POST', body: { reason: 'เปลี่ยนมือถือ' } });
    assert.deepEqual(reset.body, { student_id: '6610301000', reset: true });
    const audit = queries.find(q => q.sql.includes('INSERT INTO audit_log') && q.params[2] === 'DEVICE_RESET');
    assert.deepEqual(audit.params.slice(0, 4), ['admin@test.ac.th', 'admin', 'DEVICE_RESET', '6610301000']);
});
