import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStudent360Client, Student360Error } from './client.js';

// Records each request and answers with the next canned { status, body }.
function fakeFetch(...replies) {
    const calls: any[] = [];
    const fetchImpl = async (url, options) => {
        calls.push({ url: new URL(url), ...options });
        const { status, body } = replies.shift();
        return { status, json: async () => body };
    };
    return { calls, client: createStudent360Client({ baseUrl: 'https://s360.test', token: 'tok', fetchImpl: fetchImpl as any }) };
}

test('API 1 sends the bearer token and email, and maps 404 to null', async () => {
    const student = { student_id: '6610301000', student_status: 'ACTIVE' };
    const { calls, client } = fakeFetch({ status: 200, body: { status: 'success', data: student } },
        { status: 404, body: { status: 'error', message: 'Student record not found' } });
    assert.deepEqual(await client.lookupStudent('6610301000@cdti.ac.th'), student);
    assert.equal(await client.lookupStudent('0000000000@cdti.ac.th'), null);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].headers.authorization, 'Bearer tok');
    assert.equal(calls[0].url.searchParams.get('email'), '6610301000@cdti.ac.th');
});

test('API 2 maps NO_ACTIVE_SCHEDULE to null but other 404s are errors', async () => {
    const { calls, client } = fakeFetch(
        { status: 404, body: { status: 'error', error_code: 'NO_ACTIVE_SCHEDULE' } },
        { status: 404, body: { status: 'error', error_code: 'USER_NOT_FOUND' } });
    assert.equal(await client.getActiveSchedule('6610301000', 'STUDENT'), null);
    await assert.rejects(client.getActiveSchedule('x', 'STUDENT'), Student360Error);
    assert.equal(calls[0].url.pathname, '/v1/schedules/active');
    assert.equal(calls[0].url.searchParams.get('role'), 'STUDENT');
    assert.equal(calls[0].url.searchParams.has('timestamp'), false);
});

test('API 3 sends the idempotency key and treats 409 as already delivered', async () => {
    const { calls, client } = fakeFetch(
        { status: 201, body: { status: 'success', data: { transaction_id: 'TXN-1' } } },
        { status: 409, body: { status: 'error', error_code: 'DUPLICATE_ATTENDANCE_RECORD' } },
        { status: 500, body: null });
    const record = { course_code: 'CS101', student_id: '6610301000' };
    assert.deepEqual(await client.submitAttendance(record, 'log-1'), { transaction_id: 'TXN-1', duplicate: false });
    assert.equal((await client.submitAttendance(record, 'log-1')).duplicate, true);
    await assert.rejects(client.submitAttendance(record, 'log-1'), (error: any) => error.status === 500);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers['idempotency-key'], 'log-1');
    assert.equal(calls[0].headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[0].body), record);
});

test('an unreachable Student 360 raises Student360Error', async () => {
    const client = createStudent360Client({
        baseUrl: 'https://s360.test', token: 'tok', fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
    });
    await assert.rejects(client.lookupStudent('a@b'), (error: any) => error.code === 'UNREACHABLE');
});
