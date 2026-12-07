const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scoreScan, biometricNear, travelPossible, WEIGHTS } = require('./index');

const allPassed = { GEOFENCE: true, QR: true, BIOMETRIC: true, DEVICE_KEY: true, TIME: true, TRAVEL: true };

test('weights add up to 1', () => {
    assert.equal(Math.round(Object.values(WEIGHTS).reduce((a, b) => a + b, 0) * 100), 100);
});

test('every factor passed gives PASSED with risk 0', () => {
    assert.deepEqual(scoreScan(allPassed), { riskScore: 0, status: 'PASSED', reasons: [] });
});

test('each failed factor adds its weight and flags the check-in', () => {
    assert.deepEqual(scoreScan({ ...allPassed, QR: false, BIOMETRIC: false }),
        { riskScore: 0.45, status: 'FLAGGED', reasons: ['QR', 'BIOMETRIC'] });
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

test('travel faster than 50 km/h is impossible', () => {
    assert.equal(travelPossible(50 / 3.6), true);
    assert.equal(travelPossible(50.1 / 3.6), false);
    // 1 km between two scans 30 seconds apart.
    assert.equal(travelPossible(1000 / 30), false);
    // No other check-in to compare.
    assert.equal(travelPossible(0), true);
    assert.equal(travelPossible(NaN), true);
});
