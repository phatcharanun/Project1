import crypto from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Request, Response, CookieOptions } from 'express';
import { AUTH_CONFIG, PG_POOL, REDIS } from '../../common/tokens.js';
import { ApiError } from '../../common/api-error.js';
import type { Queryable, RedisLike } from '../../common/types.js';
import { hashToken, PRIVACY_VERSION, type AuthConfig } from './auth.util.js';

// One academic year: a student logs in once per device; logout or an admin device reset ends it sooner.
const SESSION_TTL_SECONDS = 365 * 24 * 60 * 60;
const SESSION_COOKIE = 'cams_session';

// biometricAt: time of the last WebAuthn fingerprint/face check, used by the risk score at check-in.
export interface StudentSession {
    studentId: string;
    deviceVerified: boolean;
    isSharedDevice: boolean;
    biometricAt?: number;
    // When the login was made, set by startSession; missing on logins older than this field.
    startedAt?: number;
}

export interface DeviceRow {
    credential_id: string | null;
    public_key: string | null;
    sign_count: string | number | null;
    transports: string[] | null;
}

// The student's login session (cookie + Redis) and the device binding in user_device.
@Injectable()
export class AuthService {
    private readonly cookieOptions: CookieOptions;

    constructor(
        @Inject(PG_POOL) private readonly pool: Queryable,
        @Inject(REDIS) private readonly redis: RedisLike,
        @Inject(AUTH_CONFIG) config: AuthConfig
    ) {
        this.cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.secureCookies, path: '/api' };
    }

    sessionKey(req: Request) {
        const prefix = `${SESSION_COOKIE}=`;
        const cookie = (req.headers.cookie || '').split('; ').find(part => part.startsWith(prefix));
        return cookie ? `session:${hashToken(cookie.slice(prefix.length))}` : null;
    }

    // The logged-in student, or null when there is no login.
    async readSession(req: Request): Promise<StudentSession | null> {
        const key = this.sessionKey(req);
        const stored = key && await this.redis.get(key);
        if (!stored) return null;
        const session = JSON.parse(stored);
        // Sessions from the old passkey login carry no device flags: log in again.
        if (typeof session.deviceVerified !== 'boolean') return null;
        // Logged in before an admin reset the student's device (endAllSessions).
        const endedAt = Number(await this.redis.get(`session-reset:${session.studentId}`));
        return (session.startedAt ?? 0) < endedAt ? null : session;
    }

    // A new login; the one this browser had before ends.
    async startSession(req: Request, res: Response, session: StudentSession) {
        const token = crypto.randomBytes(32).toString('base64url');
        await this.redis.set(`session:${hashToken(token)}`, JSON.stringify({ ...session, startedAt: Date.now() }),
            'EX', SESSION_TTL_SECONDS);
        const previous = this.sessionKey(req);
        if (previous) await this.redis.del(previous);
        res.cookie(SESSION_COOKIE, token, { ...this.cookieOptions, maxAge: SESSION_TTL_SECONDS * 1000 });
    }

    // Replaces the stored session in place, keeping its TTL. XX: never brings back one that just ended.
    async updateSession(req: Request, session: StudentSession) {
        await this.redis.set(this.sessionKey(req)!, JSON.stringify(session), 'KEEPTTL', 'XX');
    }

    // Ends every login the student has now, on any phone. Kept as long as the oldest of them could live.
    async endAllSessions(studentId: string) {
        await this.redis.set(`session-reset:${studentId}`, String(Date.now()), 'EX', SESSION_TTL_SECONDS);
    }

    async endSession(req: Request, res: Response) {
        const key = this.sessionKey(req);
        if (key) await this.redis.del(key);
        res.clearCookie(SESSION_COOKIE, this.cookieOptions);
    }

    // PDPA: the student accepted the current Privacy Notice and has not withdrawn.
    // The AI Face provider passes its own consent version and error code.
    async requireConsent(studentId: string, version = PRIVACY_VERSION, error = 'CONSENT_REQUIRED') {
        const result = await this.pool.query(
            `SELECT 1 FROM privacy_consent
             WHERE external_user_id = $1 AND notice_version = $2 AND withdrawn_at IS NULL`,
            [studentId, version]
        );
        if (!result.rowCount) throw new ApiError(403, error);
    }

    async saveConsent(studentId: string, version = PRIVACY_VERSION) {
        await this.pool.query(
            `INSERT INTO privacy_consent (external_user_id, notice_version) VALUES ($1, $2)
             ON CONFLICT (external_user_id, notice_version) WHERE withdrawn_at IS NULL DO NOTHING`,
            [studentId, version]
        );
    }

    // Without a version: every consent of the student, the face one included.
    async withdrawConsent(studentId: string, version: string | null = null) {
        await this.pool.query(
            `UPDATE privacy_consent SET withdrawn_at = NOW()
             WHERE external_user_id = $1 AND withdrawn_at IS NULL AND ($2::text IS NULL OR notice_version = $2)`,
            [studentId, version]
        );
    }

    async getActiveDevice(studentId: string): Promise<DeviceRow | null> {
        const result = await this.pool.query(
            `SELECT credential_id, public_key, sign_count, transports
             FROM user_device
             WHERE external_user_id = $1 AND revoked_at IS NULL`,
            [studentId]
        );
        return result.rows[0] || null;
    }

    // Soft binding: never blocks a login, only flags it for the Risk Engine.
    // The first visitorId seen for a student becomes the primary device; it is also filled in
    // for students bound by the old passkey login, whose rows have no fingerprint yet.
    async checkDevice(studentId: string, visitorId: string | null, ip: string | undefined) {
        if (!visitorId) return { deviceVerified: false, isSharedDevice: false };
        const primary = await this.pool.query(
            `INSERT INTO user_device (external_user_id, device_fingerprint, last_ip)
             VALUES ($1, $2, $3)
             ON CONFLICT (external_user_id) WHERE revoked_at IS NULL DO UPDATE
                SET device_fingerprint = COALESCE(user_device.device_fingerprint, EXCLUDED.device_fingerprint),
                    last_ip = EXCLUDED.last_ip
             RETURNING device_fingerprint`,
            [studentId, visitorId, ip]
        );
        const shared = await this.pool.query(
            `SELECT 1 FROM user_device
             WHERE device_fingerprint = $1 AND external_user_id <> $2 AND revoked_at IS NULL
             LIMIT 1`,
            [visitorId, studentId]
        );
        return {
            deviceVerified: primary.rows[0]?.device_fingerprint === visitorId,
            isSharedDevice: (shared.rowCount ?? 0) > 0
        };
    }
}
