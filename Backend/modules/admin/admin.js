// Admin page API (/api/admin): per-course classroom geofence, risk weights, student device reset, audit log.
// An admin logs in with an Email OTP sent to an address in ADMIN_EMAILS; the dashboard keeps the token.
const crypto = require('node:crypto');
const express = require('express');
const { WEIGHTS, SOFT, loadRiskConfig } = require('../risk');

const OTP_TTL_SECONDS = 300;
const OTP_MAX_TRIES = 5;
const OTP_COOLDOWN_SECONDS = 60;
const ADMIN_SESSION_SECONDS = 8 * 60 * 60;
const AUDIT_LIMIT = 200;
const emailPattern = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
const otpPattern = /^\d{6}$/;
const studentIdPattern = /^\d{10}$/;
const courseCodePattern = /^[A-Za-z0-9_-]{1,100}$/;

// shortcut: admins are the addresses in ADMIN_EMAILS; take the admin role from Microsoft SSO (an Entra ID
// group) once the institute's app is registered.
function parseAdminEmails(value) {
    return new Set(String(value ?? '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
}

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const inRange = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

// A failed audit write is logged, not thrown: the change it describes is already saved.
async function audit(pool, { actor, role, action, target = null, detail = null }) {
    try {
        await pool.query(
            'INSERT INTO audit_log (actor, role, action, target, detail) VALUES ($1, $2, $3, $4, $5)',
            [actor, role, action, target, detail === null ? null : JSON.stringify(detail)]
        );
    } catch (error) {
        console.error('[audit] write failed:', error.message);
    }
}

// The polygon from what geojson.io shows: a FeatureCollection, a Feature or a bare geometry; the first
// Polygon wins. null unless every ring is closed, has 4+ points and stays in longitude/latitude range.
function polygonFrom(geojson) {
    const geometry = geojson?.type === 'FeatureCollection'
        ? geojson.features?.find?.(feature => feature?.geometry?.type === 'Polygon')?.geometry
        : geojson?.type === 'Feature' ? geojson.geometry : geojson;
    const rings = geometry?.type === 'Polygon' ? geometry.coordinates : null;
    if (!Array.isArray(rings) || rings.length === 0) return null;
    const valid = rings.every(ring => Array.isArray(ring) && ring.length >= 4 && ring.length <= 1000
        && ring.every(point => Array.isArray(point) && inRange(point[0], -180, 180) && inRange(point[1], -90, 90))
        && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]);
    return valid ? { type: 'Polygon', coordinates: rings.map(ring => ring.map(([lng, lat]) => [lng, lat])) } : null;
}

// shortcut: courses and names from the Student 360 mock, as teacher.js; use the live API once it exists.
function loadMock() {
    return require('../provider-bridge/mock-data.json');
}

function createAdminRouter({ pool, redis, sendMail, adminEmails, mock = loadMock }) {
    const router = express.Router();

    router.post('/otp/request', async (req, res, next) => {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        if (!emailPattern.test(email)) return res.status(400).json({ error: 'INVALID_EMAIL' });
        try {
            // Same reply for any address, so the reply does not reveal who is an admin.
            if (!adminEmails.has(email)) return res.status(202).json({ expires_in: OTP_TTL_SECONDS });
            const cooldownKey = `admin-otp:cool:${email}`;
            if (!await redis.set(cooldownKey, '1', 'EX', OTP_COOLDOWN_SECONDS, 'NX')) {
                return res.status(429).json({ error: 'OTP_COOLDOWN', retry_after: OTP_COOLDOWN_SECONDS });
            }
            const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
            await redis.set(`admin-otp:${email}`, sha256(`${email}:${code}`), 'EX', OTP_TTL_SECONDS);
            await redis.del(`admin-otp:tries:${email}`);
            try {
                await sendMail({
                    to: email,
                    subject: 'รหัส OTP ผู้ดูแลระบบ CAMS',
                    text: `รหัส OTP ของคุณคือ ${code}\nรหัสนี้หมดอายุใน 5 นาที ห้ามบอกรหัสนี้กับผู้อื่น`
                });
            } catch (error) {
                console.error('Admin OTP email failed:', error.message);
                await redis.del(cooldownKey, `admin-otp:${email}`);
                return res.status(502).json({ error: 'EMAIL_SEND_FAILED' });
            }
            return res.status(202).json({ expires_in: OTP_TTL_SECONDS });
        } catch (error) {
            return next(error);
        }
    });

    router.post('/otp/verify', async (req, res, next) => {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        const code = req.body?.code;
        if (!emailPattern.test(email)) return res.status(400).json({ error: 'INVALID_EMAIL' });
        if (typeof code !== 'string' || !otpPattern.test(code)) return res.status(400).json({ error: 'INVALID_OTP_FORMAT' });
        try {
            const otpKey = `admin-otp:${email}`;
            const triesKey = `admin-otp:tries:${email}`;
            const stored = await redis.get(otpKey);
            if (!stored || !adminEmails.has(email)) return res.status(400).json({ error: 'OTP_EXPIRED' });
            const tries = await redis.incr(triesKey);
            if (tries === 1) await redis.expire(triesKey, OTP_TTL_SECONDS);
            if (tries > OTP_MAX_TRIES) {
                await redis.del(otpKey, triesKey);
                return res.status(429).json({ error: 'OTP_TOO_MANY_ATTEMPTS' });
            }
            const actual = Buffer.from(sha256(`${email}:${code}`), 'hex');
            const expected = Buffer.from(stored, 'hex');
            if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
                return res.status(400).json({ error: 'OTP_INCORRECT', attempts_left: OTP_MAX_TRIES - tries });
            }
            await redis.del(otpKey, triesKey);
            const token = crypto.randomBytes(32).toString('base64url');
            await redis.set(`admin:${sha256(token)}`, email, 'EX', ADMIN_SESSION_SECONDS);
            await audit(pool, { actor: email, role: 'admin', action: 'ADMIN_LOGIN', detail: { ip: req.ip ?? null } });
            return res.json({ token, email, expires_in: ADMIN_SESSION_SECONDS });
        } catch (error) {
            return next(error);
        }
    });

    // Everything below needs a logged-in admin whose address is still in ADMIN_EMAILS.
    router.use(async (req, res, next) => {
        try {
            const token = req.get('authorization')?.replace(/^Bearer /, '');
            const email = token && await redis.get(`admin:${sha256(token)}`);
            if (!email || !adminEmails.has(email)) return res.status(401).json({ error: 'ADMIN_LOGIN_REQUIRED' });
            req.adminEmail = email;
            req.adminKey = `admin:${sha256(token)}`;
            return next();
        } catch (error) {
            return next(error);
        }
    });

    const log = (req, action, target, detail) => audit(pool, { actor: req.adminEmail, role: 'admin', action, target, detail });

    router.get('/me', (req, res) => res.json({ email: req.adminEmail }));

    router.post('/logout', async (req, res, next) => {
        try {
            await redis.del(req.adminKey);
            return res.json({ logged_out: true });
        } catch (error) {
            return next(error);
        }
    });

    // ---------- Geofence per course ----------
    router.get('/courses', async (req, res, next) => {
        try {
            const [own, fallback] = await Promise.all([
                pool.query(`SELECT course_code, ST_AsGeoJSON(geofence_polygon)::json AS polygon,
                        ST_Area(geofence_polygon::geography) AS area_m2, updated_by, updated_at
                    FROM course_geofence`),
                pool.query(`SELECT ST_AsGeoJSON(geofence_polygon)::json AS polygon,
                        ST_Area(geofence_polygon::geography) AS area_m2
                    FROM geofence_config WHERE config_id = 1`)
            ]);
            const byCode = new Map(own.rows.map(row => [row.course_code, row]));
            return res.json({
                default_geofence: fallback.rows[0] ? { ...fallback.rows[0], area_m2: Number(fallback.rows[0].area_m2) } : null,
                courses: mock().active_schedule.map(course => {
                    const geofence = byCode.get(course.course_code);
                    return {
                        course_code: course.course_code,
                        course_name: course.course_name,
                        section: course.section,
                        teacher_name: course.teacher?.name ?? null,
                        room_name: course.schedule.room_name,
                        start_time: course.schedule.start_time,
                        end_time: course.schedule.end_time,
                        geofence: geofence ? { ...geofence, area_m2: Number(geofence.area_m2) } : null
                    };
                })
            });
        } catch (error) {
            return next(error);
        }
    });

    router.put('/courses/:code/geofence', async (req, res, next) => {
        const code = req.params.code;
        if (!courseCodePattern.test(code) || !mock().active_schedule.some(course => course.course_code === code)) {
            return res.status(404).json({ error: 'COURSE_NOT_FOUND' });
        }
        const polygon = polygonFrom(req.body?.geojson);
        if (!polygon) return res.status(400).json({ error: 'INVALID_GEOJSON' });
        try {
            const { rows } = await pool.query(
                `WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($2), 4326) AS polygon)
                 INSERT INTO course_geofence (course_code, geofence_polygon, updated_by)
                 SELECT $1, polygon, $3 FROM g WHERE ST_IsValid(polygon)
                 ON CONFLICT (course_code) DO UPDATE
                    SET geofence_polygon = EXCLUDED.geofence_polygon, updated_by = EXCLUDED.updated_by, updated_at = NOW()
                 RETURNING ST_Area(geofence_polygon::geography) AS area_m2`,
                [code, JSON.stringify(polygon), req.adminEmail]
            );
            // Self-intersecting (a bow tie) or otherwise invalid: point_in_geofence refuses those.
            if (!rows[0]) return res.status(400).json({ error: 'INVALID_POLYGON' });
            const areaM2 = Number(rows[0].area_m2);
            await log(req, 'GEOFENCE_SET', code, { polygon, area_m2: Math.round(areaM2) });
            return res.json({ course_code: code, area_m2: areaM2 });
        } catch (error) {
            return next(error);
        }
    });

    // Back to the default geofence (geofence_config).
    router.delete('/courses/:code/geofence', async (req, res, next) => {
        try {
            const { rowCount } = await pool.query('DELETE FROM course_geofence WHERE course_code = $1', [req.params.code]);
            if (rowCount === 0) return res.status(404).json({ error: 'GEOFENCE_NOT_SET' });
            await log(req, 'GEOFENCE_CLEAR', req.params.code, null);
            return res.json({ course_code: req.params.code, cleared: true });
        } catch (error) {
            return next(error);
        }
    });

    // ---------- Risk weights ----------
    async function riskFactors() {
        const { weights, soft } = await loadRiskConfig(pool);
        return Object.keys(WEIGHTS).map(factor => ({
            factor, weight: weights[factor], soft: soft.has(factor),
            default_weight: WEIGHTS[factor], default_soft: SOFT.has(factor)
        }));
    }

    router.get('/risk', async (req, res, next) => {
        try {
            return res.json({ factors: await riskFactors() });
        } catch (error) {
            return next(error);
        }
    });

    // Body: { factors: [{ factor, weight 0-1 (2 decimals), soft }] }, one or more factors.
    router.put('/risk', async (req, res, next) => {
        const factors = req.body?.factors;
        const valid = Array.isArray(factors) && factors.length > 0 && factors.length <= Object.keys(WEIGHTS).length
            && factors.every(item => Object.hasOwn(WEIGHTS, item?.factor) && inRange(item.weight, 0, 1)
                && Math.abs(item.weight * 100 - Math.round(item.weight * 100)) < 1e-9 && typeof item.soft === 'boolean')
            && new Set(factors.map(item => item.factor)).size === factors.length;
        if (!valid) return res.status(400).json({ error: 'INVALID_RISK_CONFIG' });
        try {
            const before = await riskFactors();
            await pool.query(
                `INSERT INTO risk_config (factor, weight, soft, updated_by)
                 SELECT factor, weight, soft, $4 FROM unnest($1::text[], $2::numeric[], $3::boolean[]) AS t(factor, weight, soft)
                 ON CONFLICT (factor) DO UPDATE
                    SET weight = EXCLUDED.weight, soft = EXCLUDED.soft, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
                [factors.map(item => item.factor), factors.map(item => item.weight), factors.map(item => item.soft), req.adminEmail]
            );
            const changes = factors.map(item => {
                const old = before.find(row => row.factor === item.factor);
                return { factor: item.factor, weight: [old.weight, item.weight], soft: [old.soft, item.soft] };
            }).filter(change => change.weight[0] !== change.weight[1] || change.soft[0] !== change.soft[1]);
            if (changes.length > 0) await log(req, 'RISK_UPDATE', null, { changes });
            return res.json({ factors: await riskFactors() });
        } catch (error) {
            return next(error);
        }
    });

    // ---------- Student devices ----------
    // q: a student id or its first digits; empty = the newest registered devices.
    router.get('/devices', async (req, res, next) => {
        const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
        if (!/^\d{0,10}$/.test(q)) return res.status(400).json({ error: 'INVALID_QUERY' });
        try {
            const { rows } = await pool.query(
                `SELECT external_user_id AS student_id, created_at, last_ip,
                        credential_id IS NOT NULL AS has_passkey, signing_key IS NOT NULL AS has_signing_key,
                        device_fingerprint IS NOT NULL AS has_fingerprint,
                        EXISTS (SELECT 1 FROM user_device o WHERE o.device_fingerprint = d.device_fingerprint
                            AND o.external_user_id <> d.external_user_id AND o.revoked_at IS NULL) AS is_shared_device
                 FROM user_device d
                 WHERE revoked_at IS NULL AND external_user_id LIKE $1 || '%'
                 ORDER BY created_at DESC LIMIT 50`,
                [q]
            );
            const names = new Map(mock().students.map(s => [s.student_id, `${s.first_name_th} ${s.last_name_th}`]));
            return res.json({ devices: rows.map(row => ({ ...row, name: names.get(row.student_id) ?? null })) });
        } catch (error) {
            return next(error);
        }
    });

    // Revokes the student's device (passkey, device key, fingerprint): the next login binds a new one.
    // shortcut: the student's current login session stays until it expires or they log out; index sessions by
    // student in Redis to end them here too. Check-ins signed by the old device key are FLAGGED meanwhile.
    router.post('/devices/:studentId/reset', async (req, res, next) => {
        const studentId = req.params.studentId;
        if (!studentIdPattern.test(studentId)) return res.status(400).json({ error: 'INVALID_STUDENT_ID' });
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
        try {
            const { rows } = await pool.query(
                `UPDATE user_device SET revoked_at = NOW()
                 WHERE external_user_id = $1 AND revoked_at IS NULL
                 RETURNING device_id`,
                [studentId]
            );
            if (!rows[0]) return res.status(404).json({ error: 'DEVICE_NOT_FOUND' });
            await log(req, 'DEVICE_RESET', studentId, { device_id: rows[0].device_id, reason: reason || null });
            return res.json({ student_id: studentId, reset: true });
        } catch (error) {
            return next(error);
        }
    });

    // ---------- Audit log ----------
    // shortcut: the newest AUDIT_LIMIT rows only; add paging (before=<audit_id>) once the log grows.
    router.get('/audit', async (req, res, next) => {
        const action = typeof req.query.action === 'string' && /^[A-Z_]{1,50}$/.test(req.query.action) ? req.query.action : null;
        try {
            const { rows } = await pool.query(
                `SELECT audit_id, at, actor, role, action, target, detail FROM audit_log
                 WHERE $1::text IS NULL OR action = $1
                 ORDER BY at DESC, audit_id DESC LIMIT ${AUDIT_LIMIT}`,
                [action]
            );
            return res.json({ entries: rows });
        } catch (error) {
            return next(error);
        }
    });

    return router;
}

module.exports = { createAdminRouter, parseAdminEmails, polygonFrom, audit };
