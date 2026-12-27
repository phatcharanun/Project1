import crypto from 'node:crypto';

const DEFAULT_STEP_MS = 10 * 1000; // SRS: a new QR every 5-10 s
const TOKEN_LENGTH = 16; // base64url chars = 96 bits of HMAC-SHA256

export interface QrTokens {
    issue(sessionId: string, now?: number): { token: string; expiresAt: number };
    verify(sessionId: unknown, token: unknown, at?: number): boolean;
    stepMs: number;
}

// Dynamic anti-replay QR token, TOTP-style (RFC 6238 idea): token = HMAC(sessionKey, floor(time / step)).
// sessionKey = HMAC(secret, session_id), so each session gets its own key and nothing is stored in the DB.
export function createQrTokens(secret: unknown, { stepMs = DEFAULT_STEP_MS } = {}): QrTokens {
    if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
        throw new Error('QR_SECRET must be a string of at least 32 bytes');
    }
    if (!Number.isSafeInteger(stepMs) || stepMs < 1000) {
        throw new Error('stepMs must be an integer of at least 1000');
    }

    const tokenAt = (sessionId: string, counter: number) => {
        const sessionKey = crypto.createHmac('sha256', secret).update(`cams-qr-v1|${sessionId}`).digest();
        return crypto.createHmac('sha256', sessionKey).update(String(counter)).digest('base64url')
            .slice(0, TOKEN_LENGTH);
    };

    // For the teacher screen: show token, redraw the QR at expiresAt.
    function issue(sessionId: string, now = Date.now()) {
        const counter = Math.floor(now / stepMs);
        return { token: tokenAt(sessionId, counter), expiresAt: (counter + 1) * stepMs };
    }

    // Accepts only the token on screen at that time: once the QR changes, the old one is dead.
    function verify(sessionId: unknown, token: unknown, at = Date.now()) {
        if (typeof sessionId !== 'string' || typeof token !== 'string' || token.length !== TOKEN_LENGTH
            || !Number.isFinite(at)) {
            return false;
        }
        const given = Buffer.from(token);
        const expected = Buffer.from(tokenAt(sessionId, Math.floor(at / stepMs)));
        // timingSafeEqual throws on different byte lengths (16 non-ASCII characters are more than 16 bytes).
        return given.length === expected.length && crypto.timingSafeEqual(given, expected);
    }

    return { issue, verify, stepMs };
}
