# Risk Scoring & Geofence Module

Part of the CORE SYSTEM (Modular Monolith, Figure 2.1). Other modules import only from `risk/index.js`.

| File | Role |
|------|------|
| `index.js` | Public interface of the module |
| `qr-token.js` | Dynamic Anti-Replay QR token (TOTP-style HMAC) |
| `qr-token.test.js` | Tests, run with `npm test` |
| `qr-cli.js` | Demo teacher screen: QR page at http://localhost:4000 (`npm run qr`) |

## Dynamic QR token

- `sessionKey = HMAC-SHA256(QR_SECRET, "cams-qr-v1|" + session_id)`: one key per session, nothing stored in the DB.
- `token = base64url(HMAC-SHA256(sessionKey, floor(time / 15 s)))`, first 16 characters (96 bits).
- `verify` accepts the current and the previous step, so a token works for 15 to 30 seconds.
  A photo of the QR sent to a friend stops working after that.

```js
const { createQrTokens } = require('./risk');
const qr = createQrTokens(process.env.QR_SECRET);
qr.issue(sessionId);               // { token, expiresAt } for the teacher screen
qr.verify(sessionId, token, at);   // true / false at the scan time
```

## Wiring

- `attendance.js` calls `qr.verify(session_id, qr_token, scanned_at)`. A missing or wrong token gives FLAGGED, not a refusal.
- The phone puts `qr_token` in the signed message (`cams-scan-v2`), so a token swapped in later breaks the signature.
- QR payload: `{"session_id":"<uuid>","token":"<16 chars>"}`. An old UUID-only QR still scans, but only to FLAGGED.

## Demo QR (until the teacher screen exists)

```powershell
cd Backend
npm run session -- CS101   # attendance_session from the Student 360 mock schedule, room polygon from geofence_config
npm run qr -- CS101        # QR page at http://localhost:4000 for the newest open CS101 session, new QR every 15 s
```

`npm run session -- <course_code> <lat> <lng> [radius_m]` uses a circle instead of the room polygon.
`npm run qr -- <session_id>` shows a given session; `npm run qr` alone shows the newest open one. Both read `QR_SECRET` and DB settings from `../.env`.

## Not done yet

- No endpoint that issues tokens: it needs teacher login first, or anyone can fetch tokens.
- The scan time comes from `elapsed_ms`, which the student controls, so a forwarded QR photo can still pass
  for up to 2 minutes (`LIVE_MAX_ELAPSED_MS`). Checking at server time is stricter but needs fast GPS on real phones.
- Whether the QR passed is not stored in `attendance_log` (only the final status).
- `score.js` (one risk score from geofence, device signature, freshness and QR) is not written yet.
