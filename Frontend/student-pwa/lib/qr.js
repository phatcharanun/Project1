// What a scanned QR means. Pure functions, so they run under node --test too.

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Attendance QR: JSON {session_id, token} from the teacher screen (Backend/src/modules/teacher/teacher.util.ts qrMessage),
// or a bare session UUID from older QR codes (token null). Anything else: null.
export function parseAttendanceQr(text) {
    let sessionId = text.trim();
    let qrToken = null;
    try {
        const payload = JSON.parse(sessionId);
        if (payload && typeof payload === 'object') {
            sessionId = payload.session_id;
            qrToken = typeof payload.token === 'string' ? payload.token : null;
        }
    } catch {
        // A raw UUID is also a supported QR payload.
    }
    return typeof sessionId === 'string' && SESSION_ID_PATTERN.test(sessionId) ? { sessionId, qrToken } : null;
}

export function httpUrl(text) {
    try {
        const url = new URL(text.trim());
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
    } catch {
        return null;
    }
}
