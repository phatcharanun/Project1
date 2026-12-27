# CAMS (Context-Aware Attendance Management System)

Thesis project: students check in by scanning a Dynamic QR, and the server scores the risk. Layout follows Figure 2.1 (Modular Monolith); `README.md` maps each folder to the figure.

- Always reply to the user in Thai.

## Layout

- `Backend/`: NestJS 12 API in TypeScript (ESM). `src/main.ts` is the entry point, `src/app.ts` (`createApp`) wires it. It also serves both frontends' `out/` folders on the same origin.
  - Each folder in `src/modules/` is a Nest module (controller, services, guards). Shared values (pool, redis, config, ...) are injection tokens in `src/common/tokens.ts`, provided by `AppModule.register(deps)`.
  - Errors are thrown as `ApiError(status, 'CODE')`, which replies `{ error: 'CODE' }`. POST routes that answer 200 need `@HttpCode(200)` (Nest defaults to 201).
  - `src/modules/auth`: login with Email OTP and WebAuthn, plus the device signing key.
  - `src/modules/attendance`: check-in, upsert and risk inputs.
  - `src/modules/risk`: Dynamic QR, `score.ts`, and the health/geofence check routes.
  - `src/modules/provider-bridge`: Student 360 mock/live client, plus an outbox that sends PASSED rows. Also Provider 2: the AI Face client and `/api/face`.
  - `src/modules/teacher`: teacher API and the WebSocket gateway at `/api/teacher/ws`.
  - `src/modules/admin`: admin API and the audit log.
- `Frontend/student-pwa/`: Next.js static export, plus a Workbox service worker (`scripts/build-sw.mjs`). It is served at `/`.
- `Frontend/teacher-dashboard/`: Next.js static export with `basePath: '/teacher'`.
- `FaceService/`: Provider 2 (PoC), Python FastAPI + InsightFace. Optional, plugged in with `docker-compose.face.yml`; see its `README.md`.
- Next.js here is a new version: read `Frontend/student-pwa/AGENTS.md` and `node_modules/next/dist/docs/` before writing Next code.

## Commands

```
docker compose up -d --build                                              # full stack on :3000 (needs .env, see .env.example)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d      # + adb reverse for a USB phone
docker compose -f docker-compose.yml -f docker-compose.face.yml up -d --build   # + AI Face service (needs FACE_TEMPLATE_KEY)
docker build --target test FaceService                                    # pytest, no model needed
cd Backend && npm test                                                    # tsc + node:test, fake pool/redis
cd Backend && npm run build && npm start                                  # without Docker (dist/)
cd Frontend/student-pwa && npm run build && npm test
cd Frontend/teacher-dashboard && npm run build && npm test                # dev server: npm run dev (port 3001)
```

## Rules that are easy to break

- **New migration:** add `Backend/migrations/NNN_*.sql`, then mount it in `docker-compose.yml` as `zz_NNN_*.sql`. Docker runs init scripts only on an empty volume, so on an existing DB you must apply the migration by hand.
- **Code kept in sync across files:** any code comment that says "change both together" marks a pair. Examples:
  - `scanMessage`, in the frontend `lib/attendance.js` and the backend `attendance.controller.ts`.
  - The risk factor labels in `lib/labels.js` and `WEIGHTS` in `score.ts`.
  - `PRIVACY_VERSION`, in the frontend `lib/privacy.js` and the backend `auth.util.ts`. Change it whenever the Privacy Notice text changes: every student is then asked for consent again.
  - `FACE_CONSENT_VERSION`, in the frontend `lib/privacy.js` and the backend `face.controller.ts`.
- **AI Face stores nothing on the server:** no photo, embedding or template in PostgreSQL, Redis, a file or a log. The phone keeps the sealed template. The result does not touch the check-in or `score.ts`.
- **Risk factors:** a factor set to `null` means "not checked" and adds nothing to the score. An invalid QR gives `REJECTED`.
  - Statuses rank `REJECTED < FLAGGED < PASSED`. A later scan only upgrades the stored result.
- **Context check scope:** only the campus IP check and impossible travel (above 50 km/h) are in scope. The ASN/VPN check is deferred.
  - `CAMPUS_CIDRS` is empty until the school provides the ranges. Until then, the NETWORK check records the IP but does not score it.
- **QR rotation:** the QR rotates every 10 s (SRS: 5–10 s). `DEFAULT_STEP_MS` in `risk/qr-token.ts`. Only the QR on screen at the scan time is valid; the previous one is REJECTED.
- **Login:** Microsoft SSO is planned as the main login, with Email OTP as fallback. Only OTP exists today. Teachers log in with `TEACHER_TOKENS`, admins with `ADMIN_EMAILS` plus OTP.
- **`NODE_ENV`:** empty means production. Only a developer's `.env` sets `development`, which prints OTP codes to the log.
- **Backups:** the `db-backup` service dumps PostgreSQL daily to `backups/` (personal data, git-ignored). Restore steps are in `Backend/README.md`.
- **Secrets:** never commit `.env`. The DB password in `docker-compose.yml` is a dev default, so Postgres and Redis bind to 127.0.0.1 only.
- **Concurrent edits:** other sessions often edit this repo at the same time. Check `git status` before editing, and do not revert changes you did not make.

## Deploy

The target is the user's own server, using `docker compose`. `render.yaml`, `Frontend/student-pwa/vercel.json` and the root `index.html` are leftovers from Render, Vercel and GitHub Pages.

Put a TLS reverse proxy in front of port 3000: WebAuthn, the service worker and geolocation all need HTTPS. Then set `TRUST_PROXY=1` so `client_ip` records the student's IP instead of the proxy's. `docker-compose.yml` binds port 3000 to 127.0.0.1, so the proxy must run on the same host.
