const express = require('express');
const path = require('node:path');
const { createAuthRouter, createAuthConfig } = require('./modules/auth/auth');
const { createAttendanceRouter } = require('./modules/attendance/attendance');
const { createTeacherRouter } = require('./modules/teacher/teacher');
const { createAdminRouter, parseAdminEmails } = require('./modules/admin/admin');

// Student PWA: the Next.js static export (`npm run build` in Frontend/student-pwa writes out/).
const frontendPath = path.join(__dirname, '..', 'Frontend', 'student-pwa', 'out');
// Teacher Dashboard: the Next.js static export with basePath /teacher (`npm run build` in Frontend/teacher-dashboard).
const teacherPath = path.join(__dirname, '..', 'Frontend', 'teacher-dashboard', 'out');
const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createApp(pool, auth) {
    const app = express();

    app.use(express.json({ limit: '16kb' }));

    app.get('/api/health', async (req, res, next) => {
        try {
            const result = await pool.query(`
                SELECT
                    to_regprocedure('point_in_geofence(geometry,geometry)') IS NOT NULL
                        AS geofence_function_available,
                    to_regclass('geofence_config') IS NOT NULL
                        AS default_geofence_table_available
            `);
            if (!result.rows[0].geofence_function_available
                || !result.rows[0].default_geofence_table_available) {
                return res.status(503).json({ status: 'unavailable', reason: 'geofence_schema_missing' });
            }
            const config = await pool.query(
                'SELECT EXISTS (SELECT 1 FROM geofence_config WHERE config_id = 1) AS available'
            );
            if (!config.rows[0].available) {
                return res.status(503).json({ status: 'unavailable', reason: 'default_geofence_missing' });
            }
            return res.json({ status: 'ok', database: 'connected', geofence: 'available' });
        } catch (error) {
            return next(error);
        }
    });

    app.post('/api/geofence/check', async (req, res, next) => {
        const { session_id: sessionId, latitude, longitude } = req.body || {};
        if (sessionId != null && (typeof sessionId !== 'string' || !sessionIdPattern.test(sessionId))) {
            return res.status(400).json({ error: 'INVALID_SESSION_ID' });
        }
        if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
            return res.status(400).json({ error: 'INVALID_LATITUDE' });
        }
        if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
            return res.status(400).json({ error: 'INVALID_LONGITUDE' });
        }

        try {
            const result = await pool.query(
                `WITH input AS (
                    SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326) AS point
                ),
                geofences AS (
                    SELECT session_id, geofence_polygon,
                        valid_time_range @> NOW() AS active, 'SESSION'::text AS source
                    FROM attendance_session
                    WHERE session_id = $3::uuid
                    UNION ALL
                    SELECT NULL::uuid, geofence_polygon, TRUE, 'DEFAULT'::text
                    FROM geofence_config
                    WHERE $3::uuid IS NULL AND config_id = 1
                ),
                classified AS (
                    SELECT geofences.session_id, geofences.geofence_polygon,
                        geofences.active, geofences.source, input.point,
                        point_in_geofence(input.point, geofences.geofence_polygon) AS inside
                    FROM geofences CROSS JOIN input
                )
                SELECT session_id, active, source, inside,
                    CASE WHEN inside THEN NULL
                        ELSE ST_Distance(point::geography, ST_Boundary(geofence_polygon)::geography)
                    END AS distance_meters
                FROM classified`,
                [longitude, latitude, sessionId || null]
            );

            if (result.rowCount === 0) {
                return sessionId
                    ? res.status(404).json({ error: 'SESSION_NOT_FOUND' })
                    : res.status(503).json({ error: 'DEFAULT_GEOFENCE_NOT_CONFIGURED' });
            }
            if (!result.rows[0].active) {
                return res.status(410).json({ error: 'SESSION_NOT_ACTIVE' });
            }

            return res.json({
                session_id: result.rows[0].session_id,
                source: result.rows[0].source,
                inside: result.rows[0].inside,
                status: result.rows[0].inside ? 'INSIDE' : 'OUTSIDE',
                distance_meters: result.rows[0].distance_meters
            });
        } catch (error) {
            return next(error);
        }
    });

    if (auth) {
        app.use('/api/auth', createAuthRouter({ pool, ...auth }));
        app.use('/api/attendance', createAttendanceRouter({ pool, redis: auth.redis, qr: auth.qr, network: auth.network }));
        if (auth.teacherTokens) {
            app.use('/api/teacher', createTeacherRouter({ pool, tokens: auth.teacherTokens, qr: auth.qr }));
        }
        if (auth.adminEmails) {
            app.use('/api/admin', createAdminRouter({
                pool, redis: auth.redis, sendMail: auth.sendMail, adminEmails: auth.adminEmails
            }));
        }
    }

    app.use('/api', (req, res) => {
        res.status(404).json({ error: 'API_ROUTE_NOT_FOUND' });
    });

    app.use('/teacher', express.static(teacherPath, {
        setHeaders: res => res.setHeader('Cache-Control', 'no-cache')
    }));

    app.use(express.static(frontendPath, {
        setHeaders: (res, filePath) => {
            if (filePath.endsWith('sw.js')) {
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                res.setHeader('Pragma', 'no-cache');
                res.setHeader('Expires', '0');
            }
        }
    }));

    app.use((error, req, res, next) => {
        if (res.headersSent) {
            return next(error);
        }
        if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
            return res.status(400).json({ error: 'INVALID_JSON' });
        }
        if (error.type === 'entity.too.large') {
            return res.status(413).json({ error: 'REQUEST_TOO_LARGE' });
        }
        console.error('Request failed:', error);
        return res.status(500).json({ error: 'INTERNAL_SERVER_ERROR' });
    });

    return app;
}

if (require.main === module) {
    const pool = require('./database');
    const redis = require('./redis');
    const { createMailer } = require('./mailer');
    const { createStudent360, createAttendanceOutbox } = require('./modules/provider-bridge');
    const { createQrTokens, createNetworkCheck } = require('./modules/risk');
    const { attachTeacherSocket, parseTeacherTokens } = require('./modules/teacher/teacher');
    const qr = createQrTokens(process.env.QR_SECRET);
    const teacherTokens = parseTeacherTokens(process.env.TEACHER_TOKENS);
    const adminEmails = parseAdminEmails(process.env.ADMIN_EMAILS);
    const port = Number(process.env.PORT || 3000);
    const student360 = createStudent360(process.env);
    const app = createApp(pool, {
        redis,
        sendMail: createMailer(process.env),
        config: createAuthConfig(process.env),
        student360,
        qr,
        network: createNetworkCheck(process.env.CAMPUS_CIDRS),
        teacherTokens,
        adminEmails
    });
    // Number of proxies in front of the app (Vercel rewrite, Render), so req.ip is the student's own IP
    // and the per-IP OTP limit does not count every student as the proxy. Unset: no proxy (Docker locally).
    if (process.env.TRUST_PROXY) {
        app.set('trust proxy', Number(process.env.TRUST_PROXY));
    }
    const server = app.listen(port, '0.0.0.0', () => {
        console.log(`API and frontend listening on port ${port}`);
    });
    attachTeacherSocket(server, { pool, tokens: teacherTokens, qr });
    if (teacherTokens.size === 0) console.warn('TEACHER_TOKENS is empty: no teacher can log in to /teacher/');
    if (adminEmails.size === 0) console.warn('ADMIN_EMAILS is empty: no admin can log in to /teacher/');

    // Sends PASSED check-ins to Student 360 (API 3); a failed send is retried on the next tick.
    const outbox = createAttendanceOutbox({ pool, student360 });
    const outboxTimer = setInterval(() => {
        outbox.flush().catch(error => console.error('[Student360 outbox] Run failed:', error.message));
    }, 30 * 1000);

    async function shutdown() {
        clearInterval(outboxTimer);
        server.close();
        await Promise.all([pool.end(), redis.quit()]);
    }

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
