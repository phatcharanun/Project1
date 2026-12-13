const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scoreScan, createNetworkCheck, biometricNear, travelPossible, WEIGHTS } = require('./index');

const allPassed = {
    QR: true, GEOFENCE: true, NETWORK: true, BIOMETRIC: true, DEVICE_KEY: true, TIME: true, TRAVEL: true
};

test('weights add up to 1', () => {
    assert.equal(Math.round(Object.values(WEIGHTS).reduce((a, b) => a + b, 0) * 100), 100);
});

test('every factor passed gives PASSED with risk 0', () => {
    assert.deepEqual(scoreScan(allPassed), { riskScore: 0, status: 'PASSED', reasons: [] });
});

test('an invalid Dynamic QR is REJECTED whatever the other factors say', () => {
    assert.deepEqual(scoreScan({ ...allPassed, QR: false }), { riskScore: 1, status: 'REJECTED', reasons: ['QR'] });
    assert.equal(scoreScan({}).status, 'REJECTED');
});

test('each failed factor adds its weight and flags the check-in', () => {
    assert.deepEqual(scoreScan({ ...allPassed, GEOFENCE: false, BIOMETRIC: false }),
        { riskScore: 0.55, status: 'FLAGGED', reasons: ['GEOFENCE', 'BIOMETRIC'] });
    assert.equal(scoreScan({ QR: true }).riskScore, 1);
    // Only `true` counts as passed.
    assert.deepEqual(scoreScan({ ...allPassed, GEOFENCE: 1 }).reasons, ['GEOFENCE']);
    for (const name of ['GEOFENCE', 'BIOMETRIC', 'DEVICE_KEY', 'TIME', 'TRAVEL']) {
        assert.equal(scoreScan({ ...allPassed, [name]: false }).status, 'FLAGGED', name);
    }
});

test('NETWORK alone raises the score but still passes; null means not checked', () => {
    assert.deepEqual(scoreScan({ ...allPassed, NETWORK: false }),
        { riskScore: 0.15, status: 'PASSED', reasons: ['NETWORK'] });
    assert.equal(scoreScan({ ...allPassed, NETWORK: false, TIME: false }).status, 'FLAGGED');
    assert.deepEqual(scoreScan({ ...allPassed, NETWORK: null }), { riskScore: 0, status: 'PASSED', reasons: [] });
});

test('campus network check matches CIDR ranges, IPv4-mapped IPv6 included', () => {
    assert.equal(createNetworkCheck('')('10.1.2.3'), null);
    assert.equal(createNetworkCheck(undefined)('10.1.2.3'), null);
    const onCampus = createNetworkCheck('10.0.0.0/8, 203.0.113.0/24,2001:db8::/32');
    assert.equal(onCampus('10.200.0.1'), true);
    assert.equal(onCampus('::ffff:203.0.113.9'), true);
    assert.equal(onCampus('2001:db8::1'), true);
    assert.equal(onCampus('203.0.114.1'), false);
    assert.equal(onCampus(undefined), false);
    assert.throws(() => createNetworkCheck('not-an-ip/24'), /CAMPUS_CIDRS/);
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

test('admin-set weights and soft flags replace the defaults', async () => {
    const { loadRiskConfig } = require('./index');
    const pool = { query: async () => ({ rows: [
        { factor: 'GEOFENCE', weight: '0.50', soft: true }, { factor: 'NETWORK', weight: '0.20', soft: false },
        { factor: 'UNKNOWN', weight: '1.00', soft: false }
    ] }) };
    const config = await loadRiskConfig(pool);
    assert.equal(config.weights.UNKNOWN, undefined);
    assert.deepEqual(scoreScan({ ...allPassed, GEOFENCE: false }, config), { riskScore: 0.5, status: 'PASSED', reasons: ['GEOFENCE'] });
    assert.equal(scoreScan({ ...allPassed, NETWORK: false }, config).status, 'FLAGGED');
});
