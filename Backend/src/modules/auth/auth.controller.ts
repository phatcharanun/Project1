import crypto from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse
} from '@simplewebauthn/server';
import { ApiError } from '../../common/api-error.js';
import { AUTH_CONFIG, PG_POOL, REDIS, SEND_MAIL, STUDENT360 } from '../../common/tokens.js';
import type { Queryable, RedisLike, SendMail } from '../../common/types.js';
import type { Student360 } from '../provider-bridge/index.js';
import { AuthService, type StudentSession } from './auth.service.js';
import {
    challengeOf, hashOtp, isVisitorId, loadSigningKey, otpPattern, PRIVACY_VERSION, studentIdPattern, type AuthConfig
} from './auth.util.js';

const OTP_TTL_SECONDS = 300;
const OTP_MAX_TRIES = 5;
const OTP_RESEND_COOLDOWN_SECONDS = 60;
// A whole campus shares one Wi-Fi IP and may log in on the same morning; the two limits per student are the main ones.
const OTP_MAX_PER_IP_PER_HOUR = 2000;
// 20 codes x 5 tries: at most 100 guesses a day at one student's 6-digit code, from any number of IPs.
const OTP_MAX_PER_STUDENT_PER_DAY = 20;
const CHALLENGE_TTL_SECONDS = 300;

// Student login (/api/auth): Email OTP, the WebAuthn passkey, and the device signing key.
@Controller('auth')
export class AuthController {
    constructor(
        private readonly auth: AuthService,
        @Inject(PG_POOL) private readonly pool: Queryable,
        @Inject(REDIS) private readonly redis: RedisLike,
        @Inject(SEND_MAIL) private readonly sendMail: SendMail,
        @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
        @Inject(STUDENT360) private readonly student360: Student360
    ) {}

    private async requireLogin(req: Request): Promise<StudentSession> {
        const login = await this.auth.readSession(req);
        if (!login) throw new ApiError(401, 'LOGIN_REQUIRED');
        return login;
    }

    // The Privacy Notice version the student just accepted must be the current one.
    private checkPrivacyVersion(body: any) {
        if (body?.privacy_version !== PRIVACY_VERSION) throw new ApiError(400, 'CONSENT_REQUIRED');
    }

    @Post('otp/request')
    @HttpCode(202)
    async requestOtp(@Body() body: any, @Req() req: Request) {
        const studentId = body?.student_id;
        if (typeof studentId !== 'string' || !studentIdPattern.test(studentId)) {
            throw new ApiError(400, 'INVALID_STUDENT_ID');
        }
        this.checkPrivacyVersion(body);
        const ipKey = `otp:ip:${req.ip}`;
        const ipCount = await this.redis.incr(ipKey);
        if (ipCount === 1) await this.redis.expire(ipKey, 3600);
        if (ipCount > OTP_MAX_PER_IP_PER_HOUR) {
            throw new ApiError(429, 'TOO_MANY_REQUESTS');
        }

        const cooldownKey = `otp:cool:${studentId}`;
        const allowed = await this.redis.set(cooldownKey, '1', 'EX', OTP_RESEND_COOLDOWN_SECONDS, 'NX');
        if (!allowed) {
            throw new ApiError(429, 'OTP_COOLDOWN', { retry_after: OTP_RESEND_COOLDOWN_SECONDS });
        }

        const email = `${studentId}@${this.config.emailDomain}`;
        let student;
        try {
            student = await this.student360.lookupStudent(email);
        } catch (error) {
            console.error('Student 360 lookup failed:', (error as Error).message);
            await this.redis.del(cooldownKey);
            throw new ApiError(503, 'STUDENT360_UNAVAILABLE');
        }
        // Counted for every student ID, so this limit does not reveal who is an active student either.
        const dayKey = `otp:day:${studentId}`;
        await this.redis.set(dayKey, '0', 'EX', 24 * 60 * 60, 'NX');
        if (await this.redis.incr(dayKey) > OTP_MAX_PER_STUDENT_PER_DAY) {
            throw new ApiError(429, 'TOO_MANY_REQUESTS');
        }
        // Same reply as a sent OTP, so the reply does not reveal who is an active student.
        if (student?.student_status !== 'ACTIVE') {
            return { email, expires_in: OTP_TTL_SECONDS };
        }

        const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
        await this.redis.set(`otp:${studentId}`, hashOtp(this.config.otpPepper, studentId, code).toString('hex'),
            'EX', OTP_TTL_SECONDS);
        await this.redis.del(`otp:tries:${studentId}`);

        try {
            await this.sendMail({
                to: student.email || email,
                subject: 'รหัส OTP สำหรับลงทะเบียน CAMS',
                text: `รหัส OTP ของคุณคือ ${code}\nรหัสนี้หมดอายุใน 5 นาที ห้ามบอกรหัสนี้กับผู้อื่น`
            });
        } catch (error) {
            console.error('OTP email failed:', (error as Error).message);
            await this.redis.del(cooldownKey, `otp:${studentId}`);
            throw new ApiError(502, 'EMAIL_SEND_FAILED');
        }

        return { email, expires_in: OTP_TTL_SECONDS };
    }

    @Post('otp/verify')
    @HttpCode(200)
    async verifyOtp(@Body() body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
        const { student_id: studentId, code, visitor_id: visitorId = null } = body ?? {};
        if (typeof studentId !== 'string' || !studentIdPattern.test(studentId)) {
            throw new ApiError(400, 'INVALID_STUDENT_ID');
        }
        if (typeof code !== 'string' || !otpPattern.test(code)) {
            throw new ApiError(400, 'INVALID_OTP_FORMAT');
        }
        if (!isVisitorId(visitorId)) {
            throw new ApiError(400, 'INVALID_VISITOR_ID');
        }
        this.checkPrivacyVersion(body);
        const otpKey = `otp:${studentId}`;
        const triesKey = `otp:tries:${studentId}`;
        const stored = await this.redis.get(otpKey);
        if (!stored) {
            throw new ApiError(400, 'OTP_EXPIRED');
        }
        const tries = await this.redis.incr(triesKey);
        if (tries === 1) await this.redis.expire(triesKey, OTP_TTL_SECONDS);
        if (tries > OTP_MAX_TRIES) {
            await this.redis.del(otpKey, triesKey);
            throw new ApiError(429, 'OTP_TOO_MANY_ATTEMPTS');
        }
        const expected = Buffer.from(stored, 'hex');
        const actual = hashOtp(this.config.otpPepper, studentId, code);
        if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
            throw new ApiError(400, 'OTP_INCORRECT', { attempts_left: OTP_MAX_TRIES - tries });
        }

        await this.redis.del(otpKey, triesKey);
        // Saved only now: the OTP proves who accepted, and checkDevice stores the first personal data.
        await this.auth.saveConsent(studentId);
        const device = await this.auth.checkDevice(studentId, visitorId, req.ip);
        await this.auth.startSession(req, res, { studentId, ...device });
        return {
            student_id: studentId,
            device_verified: device.deviceVerified,
            is_shared_device: device.isSharedDevice
        };
    }

    // Biometrics: after an OTP login the student binds one passkey with the "ยืนยันตัวตน" button,
    // then scans it there. A scan also logs in again without OTP, e.g. after the session expired.
    @Post('webauthn/register/options')
    @HttpCode(200)
    async registerOptions(@Req() req: Request) {
        const login = await this.requireLogin(req);
        await this.auth.requireConsent(login.studentId);
        if ((await this.auth.getActiveDevice(login.studentId))?.credential_id) {
            throw new ApiError(409, 'DEVICE_ALREADY_BOUND');
        }
        const options = await generateRegistrationOptions({
            rpName: this.config.rpName,
            rpID: this.config.rpID,
            userName: login.studentId,
            userDisplayName: `Student: ${login.studentId}`,
            attestationType: 'none',
            authenticatorSelection: {
                authenticatorAttachment: 'platform',
                residentKey: 'preferred',
                userVerification: 'required'
            }
        });
        await this.redis.set(`reg:${login.studentId}`, options.challenge, 'EX', CHALLENGE_TTL_SECONDS);
        return options;
    }

    @Post('webauthn/register/verify')
    @HttpCode(201)
    async registerVerify(@Body() body: any, @Req() req: Request) {
        const response = body?.response;
        if (!response || typeof response !== 'object') {
            throw new ApiError(400, 'INVALID_REQUEST');
        }
        const login = await this.requireLogin(req);
        const expectedChallenge = await this.redis.getdel(`reg:${login.studentId}`);
        if (!expectedChallenge) {
            throw new ApiError(401, 'CHALLENGE_EXPIRED');
        }

        let verification;
        try {
            verification = await verifyRegistrationResponse({
                response,
                expectedChallenge,
                expectedOrigin: this.config.origins,
                expectedRPID: this.config.rpID,
                requireUserVerification: true
            });
        } catch (error) {
            throw new ApiError(400, 'WEBAUTHN_VERIFICATION_FAILED', { detail: (error as Error).message });
        }
        if (!verification.verified) {
            throw new ApiError(400, 'WEBAUTHN_VERIFICATION_FAILED');
        }

        // Adds the passkey to the student's device row, next to its visitorId; never replaces a passkey.
        const { credential } = verification.registrationInfo!;
        let saved;
        try {
            saved = await this.pool.query(
                `INSERT INTO user_device
                    (external_user_id, credential_id, public_key, sign_count, transports, last_ip)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (external_user_id) WHERE revoked_at IS NULL DO UPDATE
                    SET credential_id = EXCLUDED.credential_id, public_key = EXCLUDED.public_key,
                        sign_count = EXCLUDED.sign_count, transports = EXCLUDED.transports,
                        last_ip = EXCLUDED.last_ip
                    WHERE user_device.credential_id IS NULL`,
                [
                    login.studentId,
                    credential.id,
                    Buffer.from(credential.publicKey).toString('base64url'),
                    credential.counter,
                    credential.transports || null,
                    req.ip
                ]
            );
        } catch (error) {
            if ((error as { code?: string }).code === '23505') {
                throw new ApiError(409, 'DEVICE_ALREADY_BOUND');
            }
            throw error;
        }
        if (saved.rowCount === 0) {
            throw new ApiError(409, 'DEVICE_ALREADY_BOUND');
        }
        // Registering also checked the fingerprint/face, so the first check-in needs no second prompt.
        await this.auth.updateSession(req, { ...login, biometricAt: Date.now() });
        return { verified: true, student_id: login.studentId };
    }

    @Post('webauthn/login/options')
    @HttpCode(200)
    async loginOptions(@Body() body: any) {
        const studentId = body?.student_id;
        if (typeof studentId !== 'string' || !studentIdPattern.test(studentId)) {
            throw new ApiError(400, 'INVALID_STUDENT_ID');
        }
        const device = await this.auth.getActiveDevice(studentId);
        if (!device?.credential_id) {
            throw new ApiError(404, 'DEVICE_NOT_BOUND');
        }
        const options = await generateAuthenticationOptions({
            rpID: this.config.rpID,
            allowCredentials: [{ id: device.credential_id, transports: (device.transports || undefined) as any }],
            userVerification: 'required'
        });
        // Keyed by the challenge, not the student: anyone may ask for options, and keying by student
        // let them overwrite (and so break) the student's own scan in progress.
        await this.redis.set(`auth:${options.challenge}`, studentId, 'EX', CHALLENGE_TTL_SECONDS);
        return options;
    }

    @Post('webauthn/login/verify')
    @HttpCode(200)
    async loginVerify(@Body() body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
        const { student_id: studentId, response, visitor_id: visitorId = null } = body ?? {};
        if (typeof studentId !== 'string' || !studentIdPattern.test(studentId)
            || !response || typeof response !== 'object' || !isVisitorId(visitorId)) {
            throw new ApiError(400, 'INVALID_REQUEST');
        }
        const expectedChallenge = challengeOf(response);
        // Single use, and only for the student it was issued to.
        if (!expectedChallenge || await this.redis.getdel(`auth:${expectedChallenge}`) !== studentId) {
            throw new ApiError(401, 'CHALLENGE_EXPIRED');
        }
        const device = await this.auth.getActiveDevice(studentId);
        if (!device?.credential_id || device.credential_id !== response.id) {
            throw new ApiError(401, 'DEVICE_NOT_BOUND');
        }

        let verification;
        try {
            verification = await verifyAuthenticationResponse({
                response,
                expectedChallenge,
                expectedOrigin: this.config.origins,
                expectedRPID: this.config.rpID,
                credential: {
                    id: device.credential_id,
                    publicKey: Buffer.from(device.public_key!, 'base64url'),
                    counter: Number(device.sign_count),
                    transports: (device.transports || undefined) as any
                },
                requireUserVerification: true
            });
        } catch (error) {
            throw new ApiError(401, 'WEBAUTHN_VERIFICATION_FAILED', { detail: (error as Error).message });
        }
        if (!verification.verified) {
            throw new ApiError(401, 'WEBAUTHN_VERIFICATION_FAILED');
        }

        await this.auth.requireConsent(studentId);
        await this.pool.query(
            `UPDATE user_device SET sign_count = $1, last_ip = $2
             WHERE credential_id = $3 AND revoked_at IS NULL`,
            [verification.authenticationInfo.newCounter, req.ip, device.credential_id]
        );
        // Device flags come from FingerprintJS, the same as for an OTP login.
        const deviceFlags = await this.auth.checkDevice(studentId, visitorId, req.ip);
        const session = { studentId, ...deviceFlags, biometricAt: Date.now() };
        // Every check-in scans a fingerprint: keep the login the phone has, so logins do not pile up in Redis
        // and a reply lost on bad Wi-Fi does not log the student out.
        const current = await this.auth.readSession(req);
        if (current?.studentId === studentId) await this.auth.updateSession(req, { ...current, ...session });
        else await this.auth.startSession(req, res, session);
        return { verified: true, student_id: studentId };
    }

    // Key Storage: the first key a student registers is kept until an admin revokes the device, and a key
    // serves one student. A key from another browser, after site data was cleared, or one another student
    // registered, is refused, so check-ins signed by it are FLAGGED.
    @Post('device-key')
    @HttpCode(200)
    async deviceKey(@Body() body: any, @Req() req: Request) {
        const publicKey = body?.public_key;
        if (!loadSigningKey(publicKey)) {
            throw new ApiError(400, 'INVALID_PUBLIC_KEY');
        }
        const login = await this.requireLogin(req);
        await this.auth.requireConsent(login.studentId);
        let saved;
        try {
            saved = await this.pool.query(
                `INSERT INTO user_device (external_user_id, signing_key, last_ip)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (external_user_id) WHERE revoked_at IS NULL DO UPDATE
                    SET signing_key = COALESCE(user_device.signing_key, EXCLUDED.signing_key)
                 RETURNING signing_key`,
                [login.studentId, publicKey, req.ip]
            );
        } catch (error) {
            // one_student_per_signing_key: this browser's key already belongs to another student.
            if ((error as { code?: string }).code === '23505') throw new ApiError(409, 'DEVICE_KEY_IN_USE');
            throw error;
        }
        if (saved.rows[0].signing_key !== publicKey) {
            throw new ApiError(409, 'DEVICE_KEY_MISMATCH');
        }
        return { registered: true };
    }

    // For a student already logged in when the notice is new or changed.
    @Post('consent')
    @HttpCode(200)
    async consent(@Body() body: any, @Req() req: Request) {
        this.checkPrivacyVersion(body);
        await this.auth.saveConsent((await this.requireLogin(req)).studentId);
        return { consented: true };
    }

    // Stops further collection and logs out. Attendance already recorded stays.
    @Post('consent/withdraw')
    @HttpCode(200)
    async withdrawConsent(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
        await this.auth.withdrawConsent((await this.requireLogin(req)).studentId);
        await this.auth.endSession(req, res);
        return { consented: false };
    }

    // Profile page: name and status come from Student 360 (API 1), not from CAMS.
    @Get('me')
    async me(@Req() req: Request) {
        const login = await this.requireLogin(req);
        const email = `${login.studentId}@${this.config.emailDomain}`;
        let student;
        try {
            student = await this.student360.lookupStudent(email);
        } catch (error) {
            console.error('Student 360 lookup failed:', (error as Error).message);
            throw new ApiError(503, 'STUDENT360_UNAVAILABLE');
        }
        return {
            student_id: login.studentId,
            email: student?.email || email,
            first_name_th: student?.first_name_th ?? null,
            last_name_th: student?.last_name_th ?? null,
            student_status: student?.student_status ?? null
        };
    }

    @Post('logout')
    @HttpCode(200)
    async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
        await this.auth.endSession(req, res);
        return { logged_out: true };
    }
}
