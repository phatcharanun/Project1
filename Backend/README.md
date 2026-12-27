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

On your own computer set `NODE_ENV=development` in `.env`: the OTP is then printed to the API log when `SMTP_HOST`
is empty. Leave `NODE_ENV` empty on the server (production): it needs `OTP_PEPPER` and `SMTP_*`.

## Database backup

The `db-backup` service writes `backups/cams_day<01-31>.dump` when it starts and then once a day. Each file is
replaced a month later. `docker compose ps` shows the service as `unhealthy` when the last 25 hours have no backup.
The folder is on the same disk as the database and holds personal data: copy it to another machine that only you
can read. Redis is not in it: after losing Redis, students only have to log in again.

Restore, here from the backup of the 27th. The current database is kept as `cams_db_old`:

```powershell
docker compose stop geofence-api
docker compose exec db-backup psql -d postgres -c "ALTER DATABASE cams_db RENAME TO cams_db_old"
docker compose exec db-backup pg_restore --create --exit-on-error -d postgres /backups/cams_day27.dump
docker compose start geofence-api
```

On a new server with an empty volume the steps are the same. A backup older than a migration in
`Backend/migrations/` needs that migration applied again after the restore.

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


