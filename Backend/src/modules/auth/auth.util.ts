import crypto from 'node:crypto';

export const studentIdPattern = /^\d{10}$/;
export const otpPattern = /^\d{6}$/;
// FingerprintJS visitorId: 32 hex characters.
const visitorIdPattern = /^[0-9a-f]{32}$/;

// Version of the Privacy Notice text in Frontend/student-pwa/lib/privacy.js: change both together.
// A new version asks every student for consent again.
export const PRIVACY_VERSION = '2026-12-16';

export interface AuthConfig {
    rpID: string;
    rpName: string;
    origins: string[];
    emailDomain: string;
    otpPepper: string;
    secureCookies: boolean;
}

export function createAuthConfig(env: NodeJS.ProcessEnv): AuthConfig {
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
export function isVisitorId(value: unknown): value is string | null {
    return value === null || (typeof value === 'string' && visitorIdPattern.test(value));
}

// The device signing key: an ECDSA P-256 public key in base64url SPKI, as WebCrypto exports it.
// Returns a KeyObject, or null for anything else.
export function loadSigningKey(value: unknown) {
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
export function challengeOf(response: any): string | null {
    try {
        const clientData = JSON.parse(Buffer.from(response.response.clientDataJSON, 'base64url').toString('utf8'));
        return typeof clientData.challenge === 'string' && clientData.challenge.length <= 200
            ? clientData.challenge
            : null;
    } catch {
        return null;
    }
}

export function hashOtp(pepper: string, studentId: string, code: string) {
    return crypto.createHmac('sha256', pepper).update(`${studentId}:${code}`).digest();
}

export function hashToken(token: string) {
    return crypto.createHash('sha256').update(token).digest('hex');
}
