# Risk Scoring & Geofence Module

Part of the CORE SYSTEM (Modular Monolith, Figure 2.1). Other modules import only from `risk/index.ts`. `risk.module.ts` is the Nest module; it holds `GeofenceController` (`GET /api/health`, `POST /api/geofence/check`).

| File | Role |
|------|------|
| `index.ts` | Public interface of the module |
| `risk.module.ts`, `geofence.controller.ts` | Nest module and the health/geofence check routes |
| `qr-token.ts` | Dynamic Anti-Replay QR token (TOTP-style HMAC) |
| `qr-token.test.ts` | Tests, run with `npm test` |
| `score.ts` | Multi-factor risk score and PASSED/FLAGGED/REJECTED for one check-in, campus network check |
| `score.test.ts` | Tests, run with `npm test` |
| `qr-cli.ts` | Demo teacher screen: QR page at http://127.0.0.1:4000 (`npm run qr`) |

## Dynamic QR token

- `sessionKey = HMAC-SHA256(QR_SECRET, "cams-qr-v1|" + session_id)`: one key per session, nothing stored in the DB.
- `token = base64url(HMAC-SHA256(sessionKey, floor(time / 10 s)))`, first 16 characters (96 bits).
- `verify` accepts only the step of the scan time, so a token stops working when the QR changes (10 s at most).
  A photo of the QR scanned after that is REJECTED. A scan in the last moment before the change can also be
  REJECTED because of network delay; scanning the new QR replaces that result.

```ts
import { createQrTokens } from './risk/index.js';
const qr = createQrTokens(process.env.QR_SECRET);
qr.issue(sessionId);               // { token, expiresAt } for the teacher screen
qr.verify(sessionId, token, at);   // true / false at the scan time
```

## Risk score

1. `QR` is pass/fail: a missing or wrong Dynamic QR token is REJECTED (`risk_score` 1), nothing else is checked.
2. Every other factor that fails adds its weight to `risk_score`.
3. PASSED needs every factor except `NETWORK`: off the campus network alone (e.g. mobile data) still passes, with
   `risk_score` 0.15. Any other failed factor is FLAGGED.

| Factor | Weight | Passes when |
|--------|--------|-------------|
| `QR` | pass/fail | The Dynamic QR token was valid at the scan time |
| `GEOFENCE` | 0.35 | The scan point is inside the session's area |
| `NETWORK` | 0.15 | The request comes from `CAMPUS_CIDRS`. Not checked (no reason, no weight) while `CAMPUS_CIDRS` is empty |
| `BIOMETRIC` | 0.2 | A WebAuthn fingerprint/face check happened within 5 minutes of the scan |
| `DEVICE_KEY` | 0.1 | The scan is signed by the student's registered device key |
| `TIME` | 0.1 | The session is open now, the scan is inside its time and was sent within 2 minutes |
| `TRAVEL` | 0.1 | No impossible travel: from the student's other check-ins within 12 hours, the speed is at most 50 km/h (100 m GPS error allowed) |

```ts
import { scoreScan } from './risk/index.js';
const all = { QR: true, GEOFENCE: true, NETWORK: true, BIOMETRIC: true, DEVICE_KEY: true, TIME: true, TRAVEL: true };
scoreScan({ ...all, QR: false });      // { riskScore: 1, status: 'REJECTED', reasons: ['QR'] }
scoreScan({ ...all, GEOFENCE: false }); // { riskScore: 0.35, status: 'FLAGGED', reasons: ['GEOFENCE'] }
scoreScan({ ...all, NETWORK: false });  // { riskScore: 0.15, status: 'PASSED', reasons: ['NETWORK'] }
```

The weights are fixed for now (defaults in `score.ts`, admins change them on the admin page); tune them once real check-in data exists.

## Wiring

- `attendance.controller.ts` calls `qr.verify(session_id, qr_token, scanned_at)`, `network(req.ip)` and `scoreScan(...)`.
  A missing or wrong token is stored as REJECTED; a later scan may replace it with FLAGGED or PASSED.
- `CAMPUS_CIDRS` (`.env`): campus Wi-Fi public IP ranges, comma-separated, e.g. `203.0.113.0/24`. Behind a proxy set
  `TRUST_PROXY`, or every request has the proxy's IP.
- `attendance_log.risk_score` holds the score and `attendance_log.risk_reasons` the failed factors (e.g. `{QR}`),
  so the teacher can see why a check-in was FLAGGED.
- The phone puts `qr_token` in the signed message (`cams-scan-v2`), so a token swapped in later breaks the signature.
- QR payload: `{"session_id":"<uuid>","token":"<16 chars>"}`. An old UUID-only QR is REJECTED.

## Demo QR (until the teacher screen exists)

```powershell
cd Backend
npm run session -- CS101   # attendance_session from the Student 360 mock schedule, room polygon from geofence_config (npm run build first)
npm run qr -- CS101        # QR page at http://127.0.0.1:4000 for the newest open CS101 session, new QR every 10 s 
```

`npm run session -- <course_code> <lat> <lng> [radius_m]` uses a circle instead of the room polygon.
`npm run qr -- <session_id>` shows a given session; `npm run qr` alone shows the newest open one. Both read `QR_SECRET` and DB settings from `../.env`.

Outside the course's class time in the Student 360 mock schedule, `npm run qr` prints a warning and the QR page
shows a yellow banner. It never blocks, so a demo still works at any hour.

## Not done yet

- No endpoint that issues tokens: it needs teacher login first, or anyone can fetch tokens.
- The demo QR page signs with the `QR_SECRET` in the local `.env`. The Render API generates its own, so a demo QR
  from this computer is FLAGGED (`QR`) on the online server.
- The scan time comes from `elapsed_ms`, which the student controls, so a forwarded QR photo can still pass
  for up to 2 minutes (`LIVE_MAX_ELAPSED_MS`). Checking at server time is stricter but needs fast GPS on real phones.
