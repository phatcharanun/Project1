// Risk Scoring & Geofence Module: other modules use only what is exported here.
export { createQrTokens, type QrTokens } from './qr-token.js';
export {
    scoreScan, loadRiskConfig, SOFT, createNetworkCheck, biometricNear, travelPossible, WEIGHTS, BIOMETRIC_MAX_GAP_MS,
    TRAVEL_MAX_KMH, GPS_TOLERANCE_M, type NetworkCheck, type RiskConfig, type Status
} from './score.js';
