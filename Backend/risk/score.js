// Multi-factor risk score for one check-in. Each failed factor adds its weight; PASSED needs every factor.
// shortcut: fixed weights, tune them (or make PASSED a threshold) once real check-in data exists.
const WEIGHTS = {
    GEOFENCE: 0.3, // inside the session's area
    QR: 0.3, // Dynamic QR token valid at the scan time (anti-replay)
    BIOMETRIC: 0.2, // WebAuthn fingerprint/face close to the scan time
    DEVICE_KEY: 0.1, // scan signed by the student's registered device key
    TIME: 0.1 // session open now, scan inside its time and sent while fresh
};

const BIOMETRIC_MAX_GAP_MS = 5 * 60 * 1000;

// True when the WebAuthn check happened within BIOMETRIC_MAX_GAP_MS of the scan, before or after it.
function biometricNear(biometricAt, scannedAtMs) {
    return Number.isFinite(biometricAt) && Math.abs(scannedAtMs - biometricAt) <= BIOMETRIC_MAX_GAP_MS;
}

// factors: { GEOFENCE, QR, BIOMETRIC, DEVICE_KEY, TIME } booleans, true = passed.
function scoreScan(factors) {
    const reasons = Object.keys(WEIGHTS).filter(name => factors[name] !== true);
    const riskScore = Math.round(reasons.reduce((sum, name) => sum + WEIGHTS[name], 0) * 100) / 100;
    return { riskScore, status: reasons.length === 0 ? 'PASSED' : 'FLAGGED', reasons };
}

module.exports = { scoreScan, biometricNear, WEIGHTS, BIOMETRIC_MAX_GAP_MS };
