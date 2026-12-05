const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createQrTokens } = require('./index');

const SECRET = 'test-secret-that-is-at-least-32-bytes-long';
const SESSION = '0b5c7a3e-1f2d-4c6b-9a8e-123456789abc';
const STEP = 15000;
const T0 = 1_800_000_000_000; // a step boundary: 1_800_000_000_000 / 15000 is whole

test('a token verifies in its own step and the next one, then expires', () => {
    const qr = createQrTokens(SECRET);
    const { token, expiresAt } = qr.issue(SESSION, T0 + 1000);
    assert.equal(expiresAt, T0 + STEP);
    assert.equal(qr.verify(SESSION, token, T0 + 1000), true);
    assert.equal(qr.verify(SESSION, token, T0 + STEP + 14999), true);
    assert.equal(qr.verify(SESSION, token, T0 + 2 * STEP), false);
    assert.equal(qr.verify(SESSION, token, T0 - 1), false);
});

test('the token changes every step', () => {
    const qr = createQrTokens(SECRET);
    assert.notEqual(qr.issue(SESSION, T0).token, qr.issue(SESSION, T0 + STEP).token);
    assert.equal(qr.issue(SESSION, T0).token, qr.issue(SESSION, T0 + STEP - 1).token);
});

test('a token is bound to its session and secret', () => {
    const qr = createQrTokens(SECRET);
    const { token } = qr.issue(SESSION, T0);
    assert.equal(qr.verify('0b5c7a3e-1f2d-4c6b-9a8e-000000000000', token, T0), false);
    assert.equal(createQrTokens(`${SECRET}x`).verify(SESSION, token, T0), false);
});

test('malformed input is rejected, not thrown', () => {
    const qr = createQrTokens(SECRET);
    for (const token of [undefined, null, 123, '', 'short', 'x'.repeat(17)]) {
        assert.equal(qr.verify(SESSION, token, T0), false);
    }
    assert.equal(qr.verify(SESSION, qr.issue(SESSION, T0).token, NaN), false);
});

test('a weak secret or step is refused at startup', () => {
    assert.throws(() => createQrTokens('short'), /QR_SECRET/);
    assert.throws(() => createQrTokens(undefined), /QR_SECRET/);
    assert.throws(() => createQrTokens(SECRET, { stepMs: 10 }), /stepMs/);
});
