const crypto = require('node:crypto');
const express = require('express');
const {
    generateRegistrationOptions,
    verifyRegistrationResponse,
    generateAuthenticationOptions,
    verifyAuthenticationResponse
} = require('@simplewebauthn/server');

const studentIdPattern = /^\d{10}$/;
const otpPattern = /^\d{6}$/;
// FingerprintJS visitorId: 32 hex characters.
const visitorIdPattern = /^[0-9a-f]{32}$/;

const OTP_TTL_SECONDS = 300;
const OTP_MAX_TRIES = 5;
const OTP_RESEND_COOLDOWN_SECONDS = 60;
// A whole campus shares one Wi-Fi IP; the 60 s cooldown per student is the main limit.
const OTP_MAX_PER_IP_PER_HOUR = 200;
const CHALLENGE_TTL_SECONDS = 300;
// One academic year: a student logs in once per device; logout or an admin device reset ends it sooner.
const SESSION_TTL_SECONDS = 365 * 24 * 60 * 60;
const SESSION_COOKIE = 'cams_session';

function createAuthConfig(env) {
    if (env.NODE_ENV === 'production' && !env.OTP_PEPPER) {
        throw new Error('OTP_PEPPER must be set in production');
    }
    return {
        rpID: env.RP_ID || 'localhost',
        rpName: env.RP_NAME || 'CAMS Attendance',
        origins: (env.WEBAUTHN_ORIGIN || 'http://localhost:3000').split(',').map(s => s.trim()),
        emailDomain: env.STUDENT_EMAIL_DOMAIN || 'cdti.ac.th',
        otpPepper: env.OTP_PEPPER || 'dev-only-pepper',
        secureCookies: env.NODE_ENV === 'production'
    };
}

// null is allowed: a browser that blocks FingerprintJS still logs in, as an unverified device.
function isVisitorId(value) {
    return value === null || (typeof value === 'string' && visitorIdPattern.test(value));
}

// The device signing key: an ECDSA P-256 public key in base64url SPKI, as WebCrypto exports it.
// Returns a KeyObject, or null for anything else.
function loadSigningKey(value) {
    if (typeof value !== 'string' || value.length > 200) return null;
    try {
        const key = crypto.createPublicKey({ key: Buffer.from(value, 'base64url'), format: 'der', type: 'spki' });
        return key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
    } catch {
        return null;
    }
}

// The challenge the browser signed, read from the WebAuthn response; verifyAuthenticationResponse
// checks it again against the stored one. null for anything malformed.
function challengeOf(response) {
    try {
        const clientData = JSON.parse(Buffer.from(response.response.clientDataJSON, 'base64url').toString('utf8'));
        return typeof clientData.challenge === 'string' && clientData.challenge.length <= 200
            ? clientData.challenge
            : null;
    } catch {
        return null;
    }
}

function hashOtp(pepper, studentId, code) {
    return crypto.createHmac('sha256', pepper).update(`${studentId}:${code}`).digest();
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function sessionKey(req) {
    const prefix = `${SESSION_COOKIE}=`;
    const cookie = (req.headers.cookie || '').split('; ').find(part => part.startsWith(prefix));
    return cookie ? `session:${hashToken(cookie.slice(prefix.length))}` : null;
}

// Returns { studentId, deviceVerified, isSharedDevice, biometricAt? }, or null when there is no login.
// biometricAt: time of the last WebAuthn fingerprint/face check, used by the risk score at check-in.
async function readSession(redis, req) {
    const key = sessionKey(req);
    const stored = key && await redis.get(key);
    if (!stored) return null;
    const session = JSON.parse(stored);
    // Sessions from the old passkey login carry no device flags: log in again.
    return typeof session.deviceVerified === 'boolean' ? session : null;
}

function createAuthRouter({ pool, redis, sendMail, config, student360 }) {
    const router = express.Router();

    const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.secureCookies, path: '/api' };

    async function startSession(res, session) {
        const token = crypto.randomBytes(32).toString('base64url');
        await redis.set(`session:${hashToken(token)}`, JSON.stringify(session), 'EX', SESSION_TTL_SECONDS);
        res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_TTL_SECONDS * 1000 });
    }

    async function getActiveDevice(studentId) {
        const result = await pool.query(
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
    async function checkDevice(studentId, visitorId, ip) {
        if (!visitorId) return { deviceVerified: false, isSharedDevice: false };
        const primary = await pool.query(
            `INSERT INTO user_device (external_user_id, device_fingerprint, last_ip)
             VALUES ($1, $2, $3)
             ON CONFLICT (external_user_id) WHERE revoked_at IS NULL DO UPDATE
                SET device_fingerprint = COALESCE(user_device.device_fingerprint, EXCLUDED.device_fingerprint),
                    last_ip = EXCLUDED.last_ip
             RETURNING device_fingerprint`,
            [studentId, visitorId, ip]
        );
        const shared = await pool.query(
            `SELECT 1 FROM user_device
             WHERE device_fingerprint = $1 AND external_user_id <> $2 AND revoked_at IS NULL
             LIMIT 1`,
            [visitorId, studentId]
        );
        return {
            deviceVerified: primary.rows[0]?.device_fingerprint === visitorId,
            isSharedDevice: shared.rowCount > 0
        };
    }

    router.post('/otp/request', async (req, res, next) => {
        const studentId = req.body?.student_id;
        if (typeof studentId !== 'string' || !studentIdPattern.test(studentId)) {
            return res.status(400).json({ error: 'INVALID_STUDENT_ID' });
        }
        try {
            const ipKey = `otp:ip:${req.ip}`;
            const ipCount = await redis.incr(ipKey);
            if (ipCount === 1) await redis.expire(ipKey, 3600);
            if (ipCount > OTP_MAX_PER_IP_PER_HOUR) {
                return res.status(429).json({ error: 'TOO_MANY_REQUESTS' });
            }

            const cooldownKey = `otp:cool:${studentId}`;
            const allowed = await redis.set(cooldownKey, '1', 'EX', OTP_RESEND_COOLDOWN_SECONDS, 'NX');
            if (!allowed) {
                return res.status(429).json({ error: 'OTP_COOLDOWN', retry_after: OTP_RESEND_COOLDOWN_SECONDS });
            }

            const email = `${studentId}@${config.emailDomain}`;
            let student;
            try {
                student = await student360.lookupStudent(email);
            } catch (error) {
                console.error('Student 360 lookup failed:', error.message);
                await redis.del(cooldownKey);
                return res.status(503).json({ error: 'STUDENT360_UNAVAILABLE' });
            }
            // Same reply as a sent OTP, so the reply does not reveal who is an active student.
            if (student?.student_status !== 'ACTIVE') {
                return res.status(202).json({ email, expires_in: OTP_TTL_SECONDS });
            }

            const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
            await redis.set(`otp:${studentId}`, hashOtp(config.otpPepper, studentId, code).toString('hex'),
                'EX', OTP_TTL_SECONDS);
            await redis.del(`otp:tries:${studentId}`);

            try {
                await sendMail({
                    to: student.email || email,
                    subject: 'รหัส OTP สำหรับลงทะเบียน CAMS',
                    text: `รหัส OTP ของคุณคือ ${code}\nรหัสนี้หมดอายุใน 5 นาที ห้ามบอกรหัสนี้กับผู้อื่น`
                });
            } catch (error) {
                console.error('OTP email failed:', error.message);
                await redis.del(cooldownKey, `otp:${studentId}`);
                return res.status(502).json({ error: 'EMAIL_SEND_FAILED' });
            }

            return res.status(202).json({ email, expires_in: OTP_TTL_SECONDS });
        } catch (error) {
            return next(error);
        }
    });

    router.post('/otp/verify', async (req, res, next) => {
        const { student_id: studentId, code, visitor_id: visitorId = null } = req.body || {};
        if (typeof studentId !== 'string' || !studentIdPattern.test(studentId)) {
            return res.status(400).json({ error: 'INVALID_STUDENT_ID' });
        }
        if (typeof code !== 'string' || !otpPattern.test(code)) {
            return res.status(400).json({ error: 'INVALID_OTP_FORMAT' });
        }
        if (!isVisitorId(visitorId)) {
            return res.status(400).json({ error: 'INVALID_VISITOR_ID' });
        }
        try {
            const otpKey = `otp:${studentId}`;
            const triesKey = `otp:tries:${studentId}`;
            const stored = await redis.get(otpKey);
            if (!stored) {
                return res.status(400).json({ error: 'OTP_EXPIRED' });
            }
            const tries = await redis.incr(triesKey);
            if (tries === 1) await redis.expire(triesKey, OTP_TTL_SECONDS);
            if (tries > OTP_MAX_TRIES) {
                await redis.del(otpKey, triesKey);
                return res.status(429).json({ error: 'OTP_TOO_MANY_ATTEMPTS' });
            }
            const expected = Buffer.from(stored, 'hex');
            const actual = hashOtp(config.otpPepper, studentId, code);
            if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
                return res.status(400).json({ error: 'OTP_INCORRECT', attempts_left: OTP_MAX_TRIES - tries });
            }

            await redis.del(otpKey, triesKey);
            const device = await checkDevice(studentId, visitorId, req.ip);
            await startSession(res, { studentId, ...device });
            return res.json({
                student_id: studentId,
                device_verified: device.deviceVerified,
                is_shared_device: device.isSharedDevice
            });
        } catch (error) {
            return next(error);
        }
    });

    // Biometrics: after an OTP login the student binds one passkey with the "ยืนยันตัวตน" button,
    // then scans it there. A scan also logs in again without OTP, e.g. after the session expired.
    router.post('/webauthn/register/options', async (req, res, next) => {
        try {
            const login = await readSession(redis, req);
            if (!login) {
                return res.status(401).json({ error: 'LOGIN_REQUIRED' });
            }
            if ((await getActiveDevice(login.studentId))?.credential_id) {
                return res.status(409).json({ error: 'DEVICE_ALREADY_BOUND' });
            }
            const options = await generateRegistrationOptions({
                rpName: config.rpName,
                rpID: config.rpID,
                userName: login.studentId,
                userDisplayName: `Student: ${login.studentId}`,
                attestationType: 'none',
                authenticatorSelection: {
                    authenticatorAttachment: 'platform',
                    residentKey: 'preferred',
                    userVerification: 'required'
                }
            });
            await redis.set(`reg:${login.studentId}`, options.challenge, 'EX', CHALLENGE_TTL_SECONDS);
            return res.json(options);
        } catch (error) {
            return next(error);
        }
    });

    router.post('/webauthn/register/verify', async (req, res, next) => {
        const response = req.body?.response;
        if (!response || typeof response !== 'object') {
            return res.status(400).json({ error: 'INVALID_REQUEST' });
        }
        try {
            const login = await readSession(redis, req);
            if (!login) {
                return res.status(401).json({ error: 'LOGIN_REQUIRED' });
            }
            const expectedChallenge = await redis.getdel(`reg:${login.studentId}`);
            if (!expectedChallenge) {
                return res.status(401).json({ error: 'CHALLENGE_EXPIRED' });
            }

            let verification;
            try {
                verification = await verifyRegistrationResponse({
                    response,
                    expectedChallenge,
                    expectedOrigin: config.origins,
                    expectedRPID: config.rpID,
                    requireUserVerification: true
                });
            } catch (error) {
                return res.status(400).json({ error: 'WEBAUTHN_VERIFICATION_FAILED', detail: error.message });
            }
            if (!verification.verified) {
                return res.status(400).json({ error: 'WEBAUTHN_VERIFICATION_FAILED' });
            }

            // Adds the passkey to the student's device row, next to its visitorId; never replaces a passkey.
            const { credential } = verification.registrationInfo;
            let saved;
            try {
                saved = await pool.query(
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
                if (error.code === '23505') {
                    return res.status(409).json({ error: 'DEVICE_ALREADY_BOUND' });
                }
                throw error;
            }
            if (saved.rowCount === 0) {
                return res.status(409).json({ error: 'DEVICE_ALREADY_BOUND' });
            }
            // Registering also checked the fingerprint/face, so the first check-in needs no second prompt.
            await redis.set(sessionKey(req), JSON.stringify({ ...login, biometricAt: Date.now() }), 'KEEPTTL');
            return res.status(201).json({ verified: true, student_id: login.studentId });
        } catch (error) {
            return next(error);
        }
    });

    router.post('/webauthn/login/options', async (req, res, next) => {
        const studentId = req.body?.student_id;
        if (typeof studentId !== 'string' || !studentIdPattern.test(studentId)) {
            return res.status(400).json({ error: 'INVALID_STUDENT_ID' });
        }
        try {
            const device = await getActiveDevice(studentId);
            if (!device?.credential_id) {
                return res.status(404).json({ error: 'DEVICE_NOT_BOUND' });
            }
            const options = await generateAuthenticationOptions({
                rpID: config.rpID,
                allowCredentials: [{ id: device.credential_id, transports: device.transports || undefined }],
                userVerification: 'required'
            });
            // Keyed by the challenge, not the student: anyone may ask for options, and keying by student
            // let them overwrite (and so break) the student's own scan in progress.
            await redis.set(`auth:${options.challenge}`, studentId, 'EX', CHALLENGE_TTL_SECONDS);
            return res.json(options);
        } catch (error) {
            return next(error);
        }
    });

    router.post('/webauthn/login/verify', async (req, res, next) => {
        const { student_id: studentId, response, visitor_id: visitorId = null } = req.body || {};
        if (typeof studentId !== 'string' || !studentIdPattern.test(studentId)
            || !response || typeof response !== 'object' || !isVisitorId(visitorId)) {
            return res.status(400).json({ error: 'INVALID_REQUEST' });
        }
        try {
            const expectedChallenge = challengeOf(response);
            // Single use, and only for the student it was issued to.
            if (!expectedChallenge || await redis.getdel(`auth:${expectedChallenge}`) !== studentId) {
                return res.status(401).json({ error: 'CHALLENGE_EXPIRED' });
            }
            const device = await getActiveDevice(studentId);
            if (!device?.credential_id || device.credential_id !== response.id) {
                return res.status(401).json({ error: 'DEVICE_NOT_BOUND' });
            }

            let verification;
            try {
                verification = await verifyAuthenticationResponse({
                    response,
                    expectedChallenge,
                    expectedOrigin: config.origins,
                    expectedRPID: config.rpID,
                    credential: {
                        id: device.credential_id,
                        publicKey: Buffer.from(device.public_key, 'base64url'),
                        counter: Number(device.sign_count),
                        transports: device.transports || undefined
                    },
                    requireUserVerification: true
                });
            } catch (error) {
                return res.status(401).json({ error: 'WEBAUTHN_VERIFICATION_FAILED', detail: error.message });
            }
            if (!verification.verified) {
                return res.status(401).json({ error: 'WEBAUTHN_VERIFICATION_FAILED' });
            }

            await pool.query(
                `UPDATE user_device SET sign_count = $1, last_ip = $2
                 WHERE credential_id = $3 AND revoked_at IS NULL`,
                [verification.authenticationInfo.newCounter, req.ip, device.credential_id]
            );
            // Device flags come from FingerprintJS, the same as for an OTP login.
            const deviceFlags = await checkDevice(studentId, visitorId, req.ip);
            await startSession(res, { studentId, ...deviceFlags, biometricAt: Date.now() });
            return res.json({ verified: true, student_id: studentId });
        } catch (error) {
            return next(error);
        }
    });

    // Key Storage: the first key a student registers is kept until an admin revokes the device, and a key
    // serves one student. A key from another browser, after site data was cleared, or one another student
    // registered, is refused, so check-ins signed by it are FLAGGED.
    router.post('/device-key', async (req, res, next) => {
        const publicKey = req.body?.public_key;
        if (!loadSigningKey(publicKey)) {
            return res.status(400).json({ error: 'INVALID_PUBLIC_KEY' });
        }
        try {
            const login = await readSession(redis, req);
            if (!login) {
                return res.status(401).json({ error: 'LOGIN_REQUIRED' });
            }
            let saved;
            try {
                saved = await pool.query(
                    `INSERT INTO user_device (external_user_id, signing_key, last_ip)
                     VALUES ($1, $2, $3)
                     ON CONFLICT (external_user_id) WHERE revoked_at IS NULL DO UPDATE
                        SET signing_key = COALESCE(user_device.signing_key, EXCLUDED.signing_key)
                     RETURNING signing_key`,
                    [login.studentId, publicKey, req.ip]
                );
            } catch (error) {
                // one_student_per_signing_key: this browser's key already belongs to another student.
                if (error.code === '23505') return res.status(409).json({ error: 'DEVICE_KEY_IN_USE' });
                throw error;
            }
            if (saved.rows[0].signing_key !== publicKey) {
                return res.status(409).json({ error: 'DEVICE_KEY_MISMATCH' });
            }
            return res.json({ registered: true });
        } catch (error) {
            return next(error);
        }
    });

    // Profile page: name and status come from Student 360 (API 1), not from CAMS.
    router.get('/me', async (req, res, next) => {
        try {
            const login = await readSession(redis, req);
            if (!login) {
                return res.status(401).json({ error: 'LOGIN_REQUIRED' });
            }
            const email = `${login.studentId}@${config.emailDomain}`;
            let student;
            try {
                student = await student360.lookupStudent(email);
            } catch (error) {
                console.error('Student 360 lookup failed:', error.message);
                return res.status(503).json({ error: 'STUDENT360_UNAVAILABLE' });
            }
            return res.json({
                student_id: login.studentId,
                email: student?.email || email,
                first_name_th: student?.first_name_th ?? null,
                last_name_th: student?.last_name_th ?? null,
                student_status: student?.student_status ?? null
            });
        } catch (error) {
            return next(error);
        }
    });

    router.post('/logout', async (req, res, next) => {
        try {
            const key = sessionKey(req);
            if (key) await redis.del(key);
            res.clearCookie(SESSION_COOKIE, cookieOptions);
            return res.json({ logged_out: true });
        } catch (error) {
            return next(error);
        }
    });

    return router;
}

module.exports = { createAuthRouter, createAuthConfig, hashOtp, hashToken, readSession, loadSigningKey };
