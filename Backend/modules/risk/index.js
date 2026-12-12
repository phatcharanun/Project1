// Risk Scoring & Geofence Module: other modules use only what is exported here.
const { createQrTokens } = require('./qr-token');
const {
    scoreScan, loadRiskConfig, SOFT, createNetworkCheck, biometricNear, travelPossible, WEIGHTS, BIOMETRIC_MAX_GAP_MS, TRAVEL_MAX_KMH, GPS_TOLERANCE_M
} = require('./score');

module.exports = {
    createQrTokens, scoreScan, loadRiskConfig, SOFT, createNetworkCheck, biometricNear, travelPossible, WEIGHTS, BIOMETRIC_MAX_GAP_MS, TRAVEL_MAX_KMH,
    GPS_TOLERANCE_M
};
