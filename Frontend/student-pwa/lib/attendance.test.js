// The offline check-in queue, with the browser parts it uses replaced by in-memory stand-ins.
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { countPendingScans, forgetKeyRegistration, recordAttendance, scanMessage, subscribeAttendance, syncAttendance } from './attendance.js';
import { STUDENT_ID_KEY } from './auth.js';
import { hasConsent, markConsent } from './privacy.js';

const studentId = '6610301000';
const sessionId = '275dcaae-0150-4c19-9d8f-897858459765';

const setGlobal = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

const items = new Map();
setGlobal('localStorage', {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: key => items.delete(key)
});
setGlobal('window', {}); // No PublicKeyCredential: the biometric check is skipped, as on an unsupported phone.
setGlobal('navigator', { onLine: false });

// Only the IndexedDB calls attendance.js makes. Values are copied on the way in and out, as the real one does,
// so a scan changed in memory but never saved does not look saved here.
const stores = new Map();
let diskFull = false;
setGlobal('indexedDB', {
    open() {
        const request = {
            result: {
                objectStoreNames: { contains: name => stores.has(name) },
                createObjectStore: name => stores.set(name, new Map()),
                transaction(name) {
                    const rows = stores.get(name);
                    const failed = diskFull && name === 'scans';
                    const transaction = {
                        error: new Error('QuotaExceededError'),
                        objectStore: () => ({
                            get: id => ({ result: structuredClone(rows.get(id)) }),
                            getAll: () => ({ result: structuredClone([...rows.values()]) }),
                            put: row => {
                                if (!failed) rows.set(row.id, structuredClone(row));
                                return {};
                            }
                        })
                    };
                    setImmediate(() => (failed ? transaction.onabort() : transaction.oncomplete()));
                    return transaction;
                }
            }
        };
        setImmediate(() => {
            if (!stores.size) request.onupgradeneeded();
            request.onsuccess();
        });
        return request;
    }
});

// The server: `answer(scan)` replies to a check-in with [status, body], or throws when it is unreachable.
let sent;
let deviceKeys;
let answer;
let refuseDeviceKey;
const passed = () => [200, { status: 'PASSED', course_id: 'CS101', risk_score: 0, reasons: [] }];
setGlobal('fetch', async (url, { body } = {}) => {
    if (url === '/api/auth/device-key') {
        deviceKeys.push(JSON.parse(body).public_key);
        return refuseDeviceKey ? Response.json({ error: 'DEVICE_KEY_IN_USE' }, { status: 409 }) : Response.json({ registered: true });
    }
    if (url === '/api/attendance/reviews') return Response.json({ reviews: [] });
    assert.equal(url, '/api/attendance');
    const scan = JSON.parse(body);
    sent.push(scan);
    const [status, result] = answer(scan);
    return Response.json(result, { status });
});

let state; // what the app shows after the last sync
subscribeAttendance(next => { state = next; });

beforeEach(() => {
    items.clear();
    stores.forEach(rows => rows.clear());
    sent = [];
    deviceKeys = [];
    answer = passed;
    refuseDeviceKey = false;
    diskFull = false;
    navigator.onLine = false;
    localStorage.setItem(STUDENT_ID_KEY, studentId);
    markConsent(studentId);
});

const record = (scan = {}) => recordAttendance(
    { sessionId, qrToken: 'zv6Z', scannedAt: Date.now(), latitude: 13.7, longitude: 100.5, ...scan }, () => {});
const goOnline = () => {
    navigator.onLine = true;
    return syncAttendance();
};
const scansSent = () => sent.map(scan => scan.scan_id);

test('an offline scan waits on the phone, then is sent once with its original time, QR and signature', async () => {
    const scannedAt = Date.now() - 60_000;
    const saved = await record({ scannedAt });
    assert.equal(saved.status, 'PENDING');
    assert.equal(await countPendingScans(), 1);
    assert.equal(sent.length, 0);

    await goOnline();
    assert.equal(sent.length, 1);
    const { elapsed_ms: elapsed, signature, ...scan } = sent[0];
    assert.deepEqual(scan, {
        student_id: studentId, session_id: sessionId, latitude: 13.7, longitude: 100.5,
        scan_id: saved.id, scanned_at: scannedAt, qr_token: 'zv6Z'
    });
    assert.ok(elapsed >= 60_000 && elapsed < 90_000, `${elapsed} ms since the scan`);
    assert.equal(signature, saved.signature, 'signed at the scan, not when sent');
    // Checked with the registered key, the way the server does it.
    const key = createPublicKey({ key: Buffer.from(deviceKeys[0], 'base64url'), format: 'der', type: 'spki' });
    assert.ok(verify('sha256', Buffer.from(scanMessage(saved)), { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url')));

    assert.equal(state.scans[0].status, 'PASSED');
    assert.equal(state.scans[0].courseId, 'CS101');
    assert.equal(state.problem, null);
    await syncAttendance();
    assert.equal(sent.length, 1, 'an answered scan is not sent again');
    assert.equal(deviceKeys.length, 1, 'the key is registered once');
});

test('a scan survives closing the app', async () => {
    const { id } = await record();
    const reopened = await import('./attendance.js?reopened'); // a fresh copy of the module: nothing left in memory
    navigator.onLine = true;
    await reopened.syncAttendance();
    assert.deepEqual(scansSent(), [id]);
    assert.equal(await reopened.countPendingScans(), 0);
});

test('while the server is unreachable the scans stay queued, and are resent with the same ID, oldest first', async () => {
    const second = await record({ scannedAt: 2_000 });
    const first = await record({ scannedAt: 1_000 });
    answer = () => { throw new TypeError('fetch failed'); };
    await goOnline();
    assert.deepEqual(scansSent(), [first.id], 'stops at the first failure');
    assert.equal(state.problem, 'SERVER');
    assert.equal(await countPendingScans(), 2);

    answer = passed;
    await syncAttendance();
    assert.deepEqual(scansSent(), [first.id, first.id, second.id]);
    assert.equal(state.problem, null);
    assert.equal(await countPendingScans(), 0);
});

test('one scan the server fails on does not hold back the next one', async () => {
    const bad = await record({ scannedAt: 1_000 });
    const good = await record({ scannedAt: 2_000 });
    answer = scan => (scan.scan_id === bad.id ? [500, { error: 'INTERNAL_ERROR' }] : passed());
    await goOnline();
    assert.deepEqual(state.scans.map(scan => [scan.id, scan.status]), [[bad.id, 'PENDING'], [good.id, 'PASSED']]);
    assert.equal(state.problem, 'SERVER');
});

test('a final refusal is kept as FAILED and never resent', async () => {
    await record();
    answer = () => [409, { error: 'SESSION_NOT_ACTIVE' }];
    await goOnline();
    await syncAttendance();
    assert.equal(sent.length, 1);
    assert.equal(state.scans[0].status, 'FAILED');
    assert.equal(state.scans[0].error, 'SESSION_NOT_ACTIVE');
});

test('an expired login or a withdrawn consent stops the sync without losing the scans', async () => {
    await record({ scannedAt: 1_000 });
    await record({ scannedAt: 2_000 });
    answer = () => [401, { error: 'LOGIN_REQUIRED' }];
    await goOnline();
    assert.equal(state.problem, 'LOGIN');
    assert.equal(sent.length, 1);

    answer = () => [403, { error: 'CONSENT_REQUIRED' }];
    await syncAttendance();
    assert.equal(state.problem, 'CONSENT');
    assert.equal(hasConsent(studentId), false, 'the app asks for consent again');
    await syncAttendance();
    assert.equal(sent.length, 2, 'nothing is sent without consent');
    assert.equal(await countPendingScans(), 2);

    markConsent(studentId);
    answer = passed;
    await syncAttendance();
    assert.equal(await countPendingScans(), 0);
});

test('syncs started at the same time send a scan once', async () => {
    await record();
    await Promise.all([goOnline(), syncAttendance(), syncAttendance()]);
    assert.equal(sent.length, 1);
});

test("another student on the same phone neither sees nor sends the first one's scans", async () => {
    const { id } = await record();
    localStorage.setItem(STUDENT_ID_KEY, '6610301001');
    markConsent('6610301001');
    await goOnline();
    assert.equal(sent.length, 0);
    assert.deepEqual(state.scans, []);

    localStorage.setItem(STUDENT_ID_KEY, studentId);
    await syncAttendance();
    assert.deepEqual(scansSent(), [id]);
});

test('a refused device key does not stop the check-in, and is offered again on the next sync', async () => {
    await record();
    refuseDeviceKey = true;
    await goOnline();
    assert.equal(state.scans[0].status, 'PASSED');
    refuseDeviceKey = false;
    await syncAttendance();
    await syncAttendance();
    assert.equal(deviceKeys.length, 2);
    assert.equal(deviceKeys[0], deviceKeys[1]);
});

test('an OTP login offers the same key again, in case an admin reset the device', async () => {
    await goOnline();
    await forgetKeyRegistration();
    await syncAttendance();
    assert.equal(deviceKeys.length, 2);
    assert.equal(deviceKeys[0], deviceKeys[1]);
});

test('a scan the phone could not store is an error, not "saved"', async () => {
    diskFull = true;
    const texts = [];
    await assert.rejects(recordAttendance(
        { sessionId, qrToken: null, scannedAt: Date.now(), latitude: 13.7, longitude: 100.5 }, text => texts.push(text)));
    assert.deepEqual(texts, []);
});
