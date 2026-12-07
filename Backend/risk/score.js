// Multi-factor risk score for one check-in. Each failed factor adds its weight; PASSED needs every factor.
// shortcut: fixed weights, tune them (or make PASSED a threshold) once real check-in data exists.
const WEIGHTS = {
    GEOFENCE: 0.25, // inside the session's area
    QR: 0.25, // Dynamic QR token valid at the scan time (anti-replay)
    BIOMETRIC: 0.2, // WebAuthn fingerprint/face close to the scan time
    DEVICE_KEY: 0.1, // scan signed by the student's registered device key
    TIME: 0.1, // session open now, scan inside its time and sent while fresh
    TRAVEL: 0.1 // no impossible travel from the student's other check-ins
};

const BIOMETRIC_MAX_GAP_MS = 5 * 60 * 1000;

// Impossible travel: faster than this between two check-ins of one student means a faked GPS or a shared account.
const TRAVEL_MAX_KMH = 50;
// shortcut: fixed GPS error taken off each distance, so two scans from one spot seconds apart do not look like
// travel; use the phone's coords.accuracy instead once the scan sends (and signs) it.
const GPS_TOLERANCE_M = 100;

// True when the WebAuthn check happened within BIOMETRIC_MAX_GAP_MS of the scan, before or after it.
function biometricNear(biometricAt, scannedAtMs) {
    return Number.isFinite(biometricAt) && Math.abs(scannedAtMs - biometricAt) <= BIOMETRIC_MAX_GAP_MS;
}

// metersPerSecond: fastest speed to any other check-in, or null when there is none (first scan of the day).
function travelPossible(metersPerSecond) {
    return !(metersPerSecond * 3.6 > TRAVEL_MAX_KMH);
}

// factors: { GEOFENCE, QR, BIOMETRIC, DEVICE_KEY, TIME, TRAVEL } booleans, true = passed.
function scoreScan(factors) {
    const reasons = Object.keys(WEIGHTS).filter(name => factors[name] !== true);
    const riskScore = Math.round(reasons.reduce((sum, name) => sum + WEIGHTS[name], 0) * 100) / 100;
    return { riskScore, status: reasons.length === 0 ? 'PASSED' : 'FLAGGED', reasons };
}

module.exports = {
    scoreScan, biometricNear, travelPossible, WEIGHTS, BIOMETRIC_MAX_GAP_MS, TRAVEL_MAX_KMH, GPS_TOLERANCE_M
};
