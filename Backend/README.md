# CAMS API (NestJS)

NestJS 12 + TypeScript. The API serves both frontends at `http://localhost:3000`
and uses PostGIS as the only source of truth for geofence checks. Open the
frontend from this address, not from a separate static server.

| Path | Role |
| --- | --- |
| `src/main.ts` | Entry: builds PostgreSQL, Redis, mailer and Student 360 from the environment, then listens |
| `src/app.ts` | `createApp()`: JSON body limit, `/api` prefix, error filter, WebSocket adapter, static frontends |
| `src/app.module.ts` | Root module: one Nest module per box of Figure 2.1, and the injection tokens |
| `src/common/` | Injection tokens, `ApiError` (`{ error: CODE }` replies) and the exception filter |
| `src/infra/` | `pg` pool, `ioredis` client, `nodemailer` |
| `src/modules/*/` | `*.module.ts`, `*.controller.ts`, services, guards (`TeacherGuard`, `AdminGuard`), `teacher.gateway.ts` |

Build and run outside Docker (PostgreSQL and Redis from `docker compose`):

```powershell
npm run build
npm start
```

## Run

From the repository root:

```powershell
docker compose up -d --build geofence-api
```

The database must have the schema and `point_in_geofence(geometry, geometry)`
function from `init.sql`. Docker runs that initialization script only when the
PostgreSQL data volume is first created. The init script also seeds a default
geofence using the polygon previously configured in the frontend. On an existing
database, apply the `geofence_config` table and seed insert from `init.sql`.

## QR payload

The attendance QR must contain either the session UUID directly:

```text
00000000-0000-4000-8000-000000000001
```

or a JSON object with a `session_id` property:

```json
{"session_id":"00000000-0000-4000-8000-000000000001"}
```

When a QR is scanned, its referenced `attendance_session` must exist and its
`valid_time_range` must include the current time. Before scanning, the API uses
the default polygon stored in `geofence_config`.

## API

`POST /api/geofence/check`

```json
{
  "session_id": "00000000-0000-4000-8000-000000000001",
  "latitude": 13.76724,
  "longitude": 100.51428
}
```

The API returns `inside: true|false`, an `INSIDE`/`OUTSIDE` status, and the
distance to the boundary when outside. The coordinates are converted to an SRID
4326 point and checked by `point_in_geofence`. An unknown or inactive scanned
session returns HTTP 404 or 410. Invalid coordinates return HTTP 400.

Check database connectivity and function availability:

```powershell
Invoke-RestMethod http://localhost:3000/api/health
```

## Tests

```powershell
cd Backend
npm test
```

`npm test` compiles with `tsconfig.json` (app and tests, strict) and runs `node --test` on `dist/**/*.test.js`.
`npm run build` uses `tsconfig.build.json`, which leaves the tests out. Each HTTP test starts the real Nest app with a fake pool and Redis (`src/testing.ts`).

`npm run load-test [-- 50 200 500]` runs that many students through the whole flow at once, step by step: OTP login, fingerprint (WebAuthn) registration, device key, fingerprint check, then the QR scan. It uses a separate API process on port 3100 with a throwaway database (`cams_load_test`), dropped at the end, and Redis database 15. It needs the Postgres and Redis containers. It runs on one computer, without Wi-Fi or the HTTPS proxy, and the fingerprint is a software authenticator.

To test one part alone: `npm run load-test-login` runs only the login steps (OTP and fingerprint, no QR scan). `npm run load-test-QR` runs only the QR scan, with students already logged in. Both take the same student counts.

Save a load-test run and generate an SVG chart comparing p50, p95, and maximum response times for each flow step:

```powershell
npm run load-test -- 50 200 500 2>&1 | Tee-Object load-test-results.txt
npm run load-test-chart -- load-test-results.txt load-test-chart.svg
```

Open `load-test-chart.svg` in a browser to view the chart. The chart uses measured values from the saved test output; failed steps are highlighted in red.

For an end-to-end check, scan an active session QR, enable GPS, and confirm the
UI displays a status ending in `(PostGIS)`. The UI needs browser location
permission and HTTPS or localhost.


