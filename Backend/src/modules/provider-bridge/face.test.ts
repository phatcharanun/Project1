import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { closeApps, startApp } from '../../testing.js';
import { createAuthConfig, hashToken, PRIVACY_VERSION } from '../auth/index.js';
import { FACE_CONSENT_VERSION } from './face.controller.js';
import { createFaceProvider, type FaceProvider } from './index.js';

const studentId = '6610301000';
const token = 'login-token';
const image = 'photo'.repeat(20_000); // 100 kB: over the 16 kB limit of the other routes
afterEach(closeApps);

const fakeFace = (): FaceProvider & { calls: any[] } => {
    const calls: any[] = [];
    return {
        calls,
        enroll: async (...args) => { calls.push(args); return { template: 'sealed' }; },
        verify: async (...args) => { calls.push(args); return { match: true, score: 0.8 }; }
    };
};

async function start(face: FaceProvider | null) {
    const consents = new Set([PRIVACY_VERSION]);
    const queries: any[] = [];
    const counts = new Map<string, number>();
    const pool = {
        query: async (sql: string, params: any[] = []) => {
            queries.push([sql, params]);
            const version = params[1];
            if (sql.includes('INSERT INTO privacy_consent')) consents.add(version);
            if (sql.includes('UPDATE privacy_consent')) consents.delete(version);
            return { rowCount: consents.has(version) ? 1 : 0, rows: [] };
        }
    };
    const redis: any = {
        get: async (key: string) => key === `session:${hashToken(token)}`
            ? JSON.stringify({ studentId, deviceVerified: true, isSharedDevice: false }) : null,
        incr: async (key: string) => { counts.set(key, (counts.get(key) ?? 0) + 1); return counts.get(key); },
        expire: async () => 1
    };
    const { base } = await startApp({ pool, redis, config: createAuthConfig({}), face });
    const post = async (path: string, body: unknown, cookie = `cams_session=${token}`) => {
        const response = await fetch(`${base}/api/face${path}`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() as any };
    };
    const enabled = async () => (await (await fetch(`${base}/api/face`)).json() as any).enabled;
    return { post, enabled, queries, consents };
}

const enrollment = { image, consent_version: FACE_CONSENT_VERSION };

test('enrolls and verifies for the logged-in student, and saves nothing about the face', async () => {
    const face = fakeFace();
    const { post, enabled, queries } = await start(face);
    assert.equal(await enabled(), true);
    assert.deepEqual(await post('/enroll', enrollment), { status: 200, body: { template: 'sealed' } });
    assert.deepEqual(await post('/verify', { image, template: 'sealed', student_id: '6610301999' }),
        { status: 200, body: { match: true, score: 0.8 } });
    assert.deepEqual(face.calls, [[studentId, image], [studentId, image, 'sealed']]);
    assert.ok(queries.every(([sql]) => sql.includes('privacy_consent')));
    assert.ok(!/photo|sealed/.test(JSON.stringify(queries)));
});

test('needs a login and the face consent, which can be withdrawn on its own', async () => {
    const face = fakeFace();
    const { post, consents } = await start(face);
    assert.equal((await post('/enroll', enrollment, '')).body.error, 'LOGIN_REQUIRED');
    assert.equal((await post('/enroll', { image })).body.error, 'FACE_CONSENT_REQUIRED');
    assert.equal((await post('/verify', { image, template: 'sealed' })).body.error, 'FACE_CONSENT_REQUIRED');
    assert.equal(face.calls.length, 0);
    await post('/enroll', enrollment);
    assert.equal((await post('/withdraw', {})).status, 200);
    assert.deepEqual([...consents], [PRIVACY_VERSION]);
    assert.equal((await post('/verify', { image, template: 'sealed' })).status, 403);
});

test('limits the tries of one student', async () => {
    const { post } = await start(fakeFace());
    for (let i = 0; i < 10; i++) assert.equal((await post('/enroll', enrollment)).status, 200);
    assert.equal((await post('/enroll', enrollment)).body.error, 'FACE_TOO_MANY_TRIES');
});

test('unplugged: the rest of the API runs and the face routes say so', async () => {
    const { post, enabled } = await start(createFaceProvider({}));
    assert.equal(await enabled(), false);
    assert.deepEqual(await post('/enroll', enrollment), { status: 503, body: { error: 'FACE_SERVICE_UNAVAILABLE' } });
});

test('a refusal reaches the student; a dead or broken service is a plain 503', async () => {
    const answer = (status: number, body: string) => (async () => new Response(body, { status })) as typeof fetch;
    const cases: [typeof fetch, number, string][] = [
        [answer(422, '{"error":"NO_FACE"}'), 422, 'NO_FACE'],
        [answer(422, '{"error":"NOT_LIVE"}'), 422, 'NOT_LIVE'],
        [answer(422, '{"error":"INVALID_REQUEST"}'), 503, 'FACE_SERVICE_UNAVAILABLE'],
        [answer(500, 'Internal Server Error'), 503, 'FACE_SERVICE_UNAVAILABLE'],
        [async () => { throw new TypeError('fetch failed'); }, 503, 'FACE_SERVICE_UNAVAILABLE']
    ];
    for (const [fetchImpl, status, error] of cases) {
        const { post } = await start(createFaceProvider({ FACE_SERVICE_URL: 'http://face:8000' }, fetchImpl));
        assert.deepEqual(await post('/enroll', enrollment), { status, body: { error } });
    }
});
