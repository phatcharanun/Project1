const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scoreScan, biometricNear, WEIGHTS } = require('./index');

const allPassed = { GEOFENCE: true, QR: true, BIOMETRIC: true, DEVICE_KEY: true, TIME: true };

test('weights add up to 1', () => {
    assert.equal(Math.round(Object.values(WEIGHTS).reduce((a, b) => a + b, 0) * 100), 100);
});

test('every factor passed gives PASSED with risk 0', () => {
    assert.deepEqual(scoreScan(allPassed), { riskScore: 0, status: 'PASSED', reasons: [] });
});

test('each failed factor adds its weight and flags the check-in', () => {
    assert.deepEqual(scoreScan({ ...allPassed, QR: false, BIOMETRIC: false }),
        { riskScore: 0.5, status: 'FLAGGED', reasons: ['QR', 'BIOMETRIC'] });
    assert.equal(scoreScan({}).riskScore, 1);
    // Only `true` counts as passed.
    assert.deepEqual(scoreScan({ ...allPassed, GEOFENCE: 1 }).reasons, ['GEOFENCE']);
});

test('biometric counts only within 5 minutes of the scan', () => {
    const scan = 1_800_000_000_000;
    assert.equal(biometricNear(scan - 300_000, scan), true);
    assert.equal(biometricNear(scan + 60_000, scan), true);
    assert.equal(biometricNear(scan - 300_001, scan), false);
    assert.equal(biometricNear(undefined, scan), false);
});
