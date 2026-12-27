import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAttendanceOutbox } from './outbox.js';
import { Student360Error } from './client.js';
import { createStudent360Mock } from './mock.js';

const row = (id) => ({
    log_id: id, external_user_id: '6610301000', session_id: 's-1', risk_score: '0.00',
    scanned_at: new Date('2026-12-01T02:00:00Z'), course_id: 'CS101'
});

// Pending rows come from `rows`; UPDATE calls are recorded.
function fakePool(rows): any {
    const updates: any[] = [];
    return {
        updates,
        query: async (sql, params) => {
            if (sql.includes('UPDATE attendance_log')) {
                updates.push(params);
                return { rowCount: 1 };
            }
            assert.match(sql, /status = 'PASSED' AND l\.s360_sent_at IS NULL/);
            return { rows };
        }
    };
}

test('sends each PASSED check-in once with its log_id as idempotency key, and marks it sent', async () => {
    const pool = fakePool([row('log-1'), row('log-2')]);
    const calls: any[] = [];
    const student360: any = { submitAttendance: async (record, key) => { calls.push([record, key]); return { transaction_id: `T-${key}` }; } };
    assert.equal(await createAttendanceOutbox({ pool, student360 }).flush(), 2);
    assert.deepEqual(calls.map(c => c[1]), ['log-1', 'log-2']);
    assert.deepEqual(calls[0][0], {
        student_id: '6610301000', course_code: 'CS101', session_id: 's-1', status: 'PRESENT', risk_score: 0,
        check_in_method: 'CAMS_QR', scanned_at: '2026-12-01T02:00:00.000Z'
    });
    assert.deepEqual(pool.updates, [['log-1', 'T-log-1'], ['log-2', 'T-log-2']]);
});

test('a Student 360 failure leaves the row unsent for the next run', async () => {
    const pool = fakePool([row('log-1'), row('log-2')]);
    const student360: any = { submitAttendance: async () => { throw new Error('Student 360 unreachable'); } };
    const warnings: any[] = [];
    const sent = await createAttendanceOutbox({ pool, student360, log: { warn: w => warnings.push(w) } }).flush();
    assert.equal(sent, 0);
    assert.equal(pool.updates.length, 0);
    assert.equal(warnings.length, 1);
});

test('a record Student 360 refuses does not hold back the next one; a bad token or an outage stops the run', async () => {
    const run = async (status: number | null) => {
        const pool = fakePool([row('log-1'), row('log-2')]);
        const student360: any = { submitAttendance: async (record, key) => {
            if (key === 'log-1') throw new Student360Error('no', { status });
            return { transaction_id: 'T-2' };
        } };
        const sent = await createAttendanceOutbox({ pool, student360, log: { warn() {} } }).flush();
        return { sent, updates: pool.updates };
    };
    assert.deepEqual(await run(422), { sent: 1, updates: [['log-1'], ['log-2', 'T-2']] });
    for (const status of [401, 403, 429, 500, null]) {
        assert.deepEqual(await run(status), { sent: 0, updates: [] }, String(status));
    }
});

test('works with the mock, and a resend counts as delivered', async () => {
    const student360 = createStudent360Mock({ emailDomain: 'cdti.ac.th' });
    assert.equal(await createAttendanceOutbox({ pool: fakePool([row('log-1')]), student360 }).flush(), 1);
    assert.equal(await createAttendanceOutbox({ pool: fakePool([row('log-1')]), student360 }).flush(), 1);
});
