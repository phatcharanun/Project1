// Risk Scoring & Geofence Module: other modules use only what is exported here.
const { createQrTokens } = require('./qr-token');
const { scoreScan, biometricNear, WEIGHTS, BIOMETRIC_MAX_GAP_MS } = require('./score');

module.exports = { createQrTokens, scoreScan, biometricNear, WEIGHTS, BIOMETRIC_MAX_GAP_MS };
