import crypto from 'node:crypto';
import {
    Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, UseGuards
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from '../../common/api-error.js';
import { ADMIN_EMAILS, PG_POOL, REDIS, SEND_MAIL } from '../../common/tokens.js';
import type { Queryable, RedisLike, SendMail } from '../../common/types.js';
import { AuthService } from '../auth/index.js';
import { mockCourses, mockStudentNames } from '../provider-bridge/index.js';
import { loadRiskConfig, SOFT, WEIGHTS } from '../risk/index.js';
import { AdminEmail, AdminGuard, type AdminRequest } from './admin.guard.js';
import { inRange, polygonFrom, sha256 } from './admin.util.js';
import { AuditService } from './audit.service.js';

// Admin page API (/api/admin): per-course classroom geofence, risk weights, student device reset, audit log.
// An admin logs in with an Email OTP sent to an address in ADMIN_EMAILS; the dashboard keeps the token.
const OTP_TTL_SECONDS = 300;
const OTP_MAX_TRIES = 5;
const OTP_COOLDOWN_SECONDS = 60;
const ADMIN_SESSION_SECONDS = 8 * 60 * 60;
const AUDIT_LIMIT = 200;
const emailPattern = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
const otpPattern = /^\d{6}$/;
const studentIdPattern = /^\d{10}$/;
const courseCodePattern = /^[A-Za-z0-9_-]{1,100}$/;

const emailOf = (body: any) => typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';

@Controller('admin/otp')
export class AdminLoginController {
    constructor(
        private readonly audit: AuditService,
        @Inject(REDIS) private readonly redis: RedisLike,
        @Inject(SEND_MAIL) private readonly sendMail: SendMail,
        @Inject(ADMIN_EMAILS) private readonly adminEmails: Set<string>
    ) {}

    @Post('request')
    @HttpCode(202)
    async request(@Body() body: any) {
        const email = emailOf(body);
        if (!emailPattern.test(email)) throw new ApiError(400, 'INVALID_EMAIL');
        // Same reply for any address, so the reply does not reveal who is an admin.
        if (!this.adminEmails.has(email)) return { expires_in: OTP_TTL_SECONDS };
        const cooldownKey = `admin-otp:cool:${email}`;
        if (!await this.redis.set(cooldownKey, '1', 'EX', OTP_COOLDOWN_SECONDS, 'NX')) {
            throw new ApiError(429, 'OTP_COOLDOWN', { retry_after: OTP_COOLDOWN_SECONDS });
        }
        const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
        await this.redis.set(`admin-otp:${email}`, sha256(`${email}:${code}`), 'EX', OTP_TTL_SECONDS);
        await this.redis.del(`admin-otp:tries:${email}`);
        try {
            await this.sendMail({
                to: email,
                subject: 'รหัส OTP ผู้ดูแลระบบ CAMS',
                text: `รหัส OTP ของคุณคือ ${code}\nรหัสนี้หมดอายุใน 5 นาที ห้ามบอกรหัสนี้กับผู้อื่น`
            });
        } catch (error) {
            console.error('Admin OTP email failed:', (error as Error).message);
            await this.redis.del(cooldownKey, `admin-otp:${email}`);
            throw new ApiError(502, 'EMAIL_SEND_FAILED');
        }
        return { expires_in: OTP_TTL_SECONDS };
    }

    @Post('verify')
    @HttpCode(200)
    async verify(@Body() body: any, @Req() req: Request) {
        const email = emailOf(body);
        const code = body?.code;
        if (!emailPattern.test(email)) throw new ApiError(400, 'INVALID_EMAIL');
        if (typeof code !== 'string' || !otpPattern.test(code)) throw new ApiError(400, 'INVALID_OTP_FORMAT');
        const otpKey = `admin-otp:${email}`;
        const triesKey = `admin-otp:tries:${email}`;
        const stored = await this.redis.get(otpKey);
        if (!stored || !this.adminEmails.has(email)) throw new ApiError(400, 'OTP_EXPIRED');
        const tries = await this.redis.incr(triesKey);
        if (tries === 1) await this.redis.expire(triesKey, OTP_TTL_SECONDS);
        if (tries > OTP_MAX_TRIES) {
            await this.redis.del(otpKey, triesKey);
            throw new ApiError(429, 'OTP_TOO_MANY_ATTEMPTS');
        }
        const actual = Buffer.from(sha256(`${email}:${code}`), 'hex');
        const expected = Buffer.from(stored, 'hex');
        if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
            throw new ApiError(400, 'OTP_INCORRECT', { attempts_left: OTP_MAX_TRIES - tries });
        }
        await this.redis.del(otpKey, triesKey);
        const token = crypto.randomBytes(32).toString('base64url');
        await this.redis.set(`admin:${sha256(token)}`, email, 'EX', ADMIN_SESSION_SECONDS);
        await this.audit.log({ actor: email, role: 'admin', action: 'ADMIN_LOGIN', detail: { ip: req.ip ?? null } });
        return { token, email, expires_in: ADMIN_SESSION_SECONDS };
    }
}

// Everything here needs a logged-in admin (AdminGuard).
@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
    constructor(
        private readonly audit: AuditService,
        private readonly auth: AuthService,
        @Inject(PG_POOL) private readonly pool: Queryable,
        @Inject(REDIS) private readonly redis: RedisLike
    ) {}

    private log(actor: string, action: string, target: string | null, detail: unknown) {
        return this.audit.log({ actor, role: 'admin', action, target, detail });
    }

    @Get('me')
    me(@AdminEmail() email: string) {
        return { email };
    }

    @Post('logout')
    @HttpCode(200)
    async logout(@Req() req: AdminRequest) {
        await this.redis.del(req.adminKey);
        return { logged_out: true };
    }

    // ---------- Geofence per course ----------
    @Get('courses')
    async courses() {
        const [own, fallback] = await Promise.all([
            this.pool.query(`SELECT course_code, ST_AsGeoJSON(geofence_polygon)::json AS polygon,
                    ST_Area(geofence_polygon::geography) AS area_m2, updated_by, updated_at
                FROM course_geofence`),
            this.pool.query(`SELECT ST_AsGeoJSON(geofence_polygon)::json AS polygon,
                    ST_Area(geofence_polygon::geography) AS area_m2
                FROM geofence_config WHERE config_id = 1`)
        ]);
        const byCode = new Map(own.rows.map(row => [row.course_code, row]));
        return {
            default_geofence: fallback.rows[0] ? { ...fallback.rows[0], area_m2: Number(fallback.rows[0].area_m2) } : null,
            courses: mockCourses().map(course => {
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
        };
    }

    @Put('courses/:code/geofence')
    async setGeofence(@Param('code') code: string, @Body() body: any, @AdminEmail() admin: string) {
        if (!courseCodePattern.test(code) || !mockCourses().some(course => course.course_code === code)) {
            throw new ApiError(404, 'COURSE_NOT_FOUND');
        }
        const polygon = polygonFrom(body?.geojson);
        if (!polygon) throw new ApiError(400, 'INVALID_GEOJSON');
        const { rows } = await this.pool.query(
            `WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($2), 4326) AS polygon)
             INSERT INTO course_geofence (course_code, geofence_polygon, updated_by)
             SELECT $1, polygon, $3 FROM g WHERE ST_IsValid(polygon)
             ON CONFLICT (course_code) DO UPDATE
                SET geofence_polygon = EXCLUDED.geofence_polygon, updated_by = EXCLUDED.updated_by, updated_at = NOW()
             RETURNING ST_Area(geofence_polygon::geography) AS area_m2`,
            [code, JSON.stringify(polygon), admin]
        );
        // Self-intersecting (a bow tie) or otherwise invalid: point_in_geofence refuses those.
        if (!rows[0]) throw new ApiError(400, 'INVALID_POLYGON');
        const areaM2 = Number(rows[0].area_m2);
        await this.log(admin, 'GEOFENCE_SET', code, { polygon, area_m2: Math.round(areaM2) });
        return { course_code: code, area_m2: areaM2 };
    }

    // Back to the default geofence (geofence_config).
    @Delete('courses/:code/geofence')
    async clearGeofence(@Param('code') code: string, @AdminEmail() admin: string) {
        const { rowCount } = await this.pool.query('DELETE FROM course_geofence WHERE course_code = $1', [code]);
        if (rowCount === 0) throw new ApiError(404, 'GEOFENCE_NOT_SET');
        await this.log(admin, 'GEOFENCE_CLEAR', code, null);
        return { course_code: code, cleared: true };
    }

    // ---------- Risk weights ----------
    private async riskFactors() {
        const { weights, soft } = await loadRiskConfig(this.pool);
        return Object.keys(WEIGHTS).map(factor => ({
            factor, weight: weights[factor], soft: soft.has(factor),
            default_weight: WEIGHTS[factor], default_soft: SOFT.has(factor)
        }));
    }

    @Get('risk')
    async risk() {
        return { factors: await this.riskFactors() };
    }

    // Body: { factors: [{ factor, weight 0-1 (2 decimals), soft }] }, one or more factors.
    @Put('risk')
    async setRisk(@Body() body: any, @AdminEmail() admin: string) {
        const factors = body?.factors;
        const valid = Array.isArray(factors) && factors.length > 0 && factors.length <= Object.keys(WEIGHTS).length
            && factors.every(item => Object.hasOwn(WEIGHTS, item?.factor) && inRange(item.weight, 0, 1)
                && Math.abs(item.weight * 100 - Math.round(item.weight * 100)) < 1e-9 && typeof item.soft === 'boolean')
            && new Set(factors.map(item => item.factor)).size === factors.length;
        if (!valid) throw new ApiError(400, 'INVALID_RISK_CONFIG');
        const before = await this.riskFactors();
        await this.pool.query(
            `INSERT INTO risk_config (factor, weight, soft, updated_by)
             SELECT factor, weight, soft, $4 FROM unnest($1::text[], $2::numeric[], $3::boolean[]) AS t(factor, weight, soft)
             ON CONFLICT (factor) DO UPDATE
                SET weight = EXCLUDED.weight, soft = EXCLUDED.soft, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
            [factors.map(item => item.factor), factors.map(item => item.weight), factors.map(item => item.soft), admin]
        );
        const changes = factors.map(item => {
            const old = before.find(row => row.factor === item.factor)!;
            return { factor: item.factor, weight: [old.weight, item.weight], soft: [old.soft, item.soft] };
        }).filter(change => change.weight[0] !== change.weight[1] || change.soft[0] !== change.soft[1]);
        if (changes.length > 0) await this.log(admin, 'RISK_UPDATE', null, { changes });
        return { factors: await this.riskFactors() };
    }

    // ---------- Student devices ----------
    // q: a student id or its first digits; empty = the newest registered devices.
    @Get('devices')
    async devices(@Query('q') query: unknown) {
        const q = typeof query === 'string' ? query.trim() : '';
        if (!/^\d{0,10}$/.test(q)) throw new ApiError(400, 'INVALID_QUERY');
        const { rows } = await this.pool.query(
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
        const names = mockStudentNames();
        return { devices: rows.map(row => ({ ...row, name: names.get(row.student_id) ?? null })) };
    }

    // Revokes the student's device (passkey, device key, fingerprint): the next login binds a new one.
    // Also ends the student's logins: an old phone still logged in could bind itself again before the new one.
    @Post('devices/:studentId/reset')
    @HttpCode(200)
    async resetDevice(@Param('studentId') studentId: string, @Body() body: any, @AdminEmail() admin: string) {
        if (!studentIdPattern.test(studentId)) throw new ApiError(400, 'INVALID_STUDENT_ID');
        const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
        // First: if this fails nothing has changed yet, and the admin can press reset again.
        await this.auth.endAllSessions(studentId);
        const { rows } = await this.pool.query(
            `UPDATE user_device SET revoked_at = NOW()
             WHERE external_user_id = $1 AND revoked_at IS NULL
             RETURNING device_id`,
            [studentId]
        );
        if (!rows[0]) throw new ApiError(404, 'DEVICE_NOT_FOUND');
        await this.log(admin, 'DEVICE_RESET', studentId, { device_id: rows[0].device_id, reason: reason || null });
        return { student_id: studentId, reset: true };
    }

    // ---------- Audit log ----------
    // shortcut: the newest AUDIT_LIMIT rows only; add paging (before=<audit_id>) once the log grows.
    @Get('audit')
    async auditLog(@Query('action') query: unknown) {
        const action = typeof query === 'string' && /^[A-Z_]{1,50}$/.test(query) ? query : null;
        const { rows } = await this.pool.query(
            `SELECT audit_id, at, actor, role, action, target, detail FROM audit_log
             WHERE $1::text IS NULL OR action = $1
             ORDER BY at DESC, audit_id DESC LIMIT ${AUDIT_LIMIT}`,
            [action]
        );
        return { entries: rows };
    }
}
