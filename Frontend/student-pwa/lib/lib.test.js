import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { scanMessage } from './attendance.js';
import { describeScan, describeTrust, trustText } from './labels.js';
import { FACE_CONSENT_VERSION, PRIVACY_VERSION } from './privacy.js';
import { httpUrl, parseAttendanceQr } from './qr.js';

const sessionId = '275dcaae-0150-4c19-9d8f-897858459765';

test('reads the teacher QR, a bare session UUID, and nothing else', () => {
    assert.deepEqual(parseAttendanceQr(JSON.stringify({ session_id: sessionId, token: 'zv6Z' })), { sessionId, qrToken: 'zv6Z' });
    assert.deepEqual(parseAttendanceQr(` ${sessionId} `), { sessionId, qrToken: null });
    for (const text of ['hello', '{"session_id":"x"}', 'null', '42', JSON.stringify({ token: 'a' })]) {
        assert.equal(parseAttendanceQr(text), null, text);
    }
});

test('only http and https QR text counts as a link', () => {
    assert.equal(httpUrl(' https://example.com/a '), 'https://example.com/a');
    assert.equal(httpUrl('javascript:alert(1)'), null);
    assert.equal(httpUrl('not a url'), null);
});

test('trust score is 100% minus the risk score, with the failed factors', () => {
    assert.equal(trustText({ status: 'PENDING' }), null);
    assert.equal(describeTrust({ status: 'PASSED', riskScore: 0, reasons: [] }), '100% · เช็คชื่อสำเร็จ');
    assert.equal(trustText({ status: 'FLAGGED', riskScore: 0.5, reasons: ['GEOFENCE', 'BIOMETRIC'] }),
        '50% (ไม่ผ่าน: ตำแหน่ง, ยืนยันตัวตน)');
    assert.equal(describeScan({ status: 'FAILED', error: 'SESSION_NOT_FOUND' }), 'ไม่สำเร็จ: ไม่พบรอบเช็คชื่อนี้');
});

// A factor without a label shows its raw code (TRAVEL) to the student.
test('every server risk factor has a Thai label', () => {
    const server = readFileSync(new URL('../../../Backend/src/modules/risk/score.ts', import.meta.url), 'utf8');
    const factors = [...server.match(/WEIGHTS[^{]*{([^}]*)}/)[1].matchAll(/^\s*(\w+):/gm)].map(match => match[1]);
    assert.ok(factors.includes('TRAVEL'));
    const text = trustText({ status: 'FLAGGED', riskScore: 1, reasons: factors });
    for (const factor of factors) assert.ok(!text.includes(factor), `${factor} has no label: ${text}`);
});

// Must match Backend/src/modules/attendance/attendance.controller.ts scanMessage, or every signature fails.
test('the signed scan text keeps the server format', () => {
    const scan = { id: 'a', studentId: '6610301000', sessionId, latitude: 13.7, longitude: 100.5, scannedAt: 1, qrToken: null };
    assert.equal(scanMessage(scan), `cams-scan-v2|a|6610301000|${sessionId}|13.7|100.5|1|`);
});

// A different version on the server refuses every login with CONSENT_REQUIRED.
test('the Privacy Notice version matches the server', () => {
    const server = readFileSync(new URL('../../../Backend/src/modules/auth/auth.util.ts', import.meta.url), 'utf8');
    assert.ok(server.includes(`PRIVACY_VERSION = '${PRIVACY_VERSION}'`));
});

// A different version on the server refuses every face enrollment with FACE_CONSENT_REQUIRED.
test('the face consent version matches the server and fits its column', () => {
    const server = readFileSync(new URL('../../../Backend/src/modules/provider-bridge/face.controller.ts', import.meta.url), 'utf8');
    assert.ok(server.includes(`FACE_CONSENT_VERSION = '${FACE_CONSENT_VERSION}'`));
    assert.ok(FACE_CONSENT_VERSION.length <= 20);
});
