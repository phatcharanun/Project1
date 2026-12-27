import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { mockCourses, type MockCourse } from '../provider-bridge/index.js';
import type { QrTokens } from '../risk/index.js';

// shortcut: teachers log in with a per-teacher token from TEACHER_TOKENS ("T001=secret,T002=secret");
// replace with Microsoft SSO (teacher role) once the institute's Entra ID app is registered.
export function parseTeacherTokens(value: unknown) {
    const tokens = new Map<string, string>();
    for (const pair of String(value ?? '').split(',').map(item => item.trim()).filter(Boolean)) {
        const [teacherId, token] = pair.split('=');
        if (!teacherId || !token || token.length < 16) {
            throw new Error('TEACHER_TOKENS: use "T001=<16+ char token>,T002=..."');
        }
        tokens.set(token, teacherId);
    }
    return tokens;
}

export function teacherFromToken(tokens: Map<string, string>, given: unknown) {
    if (typeof given !== 'string') return null;
    const givenHash = crypto.createHash('sha256').update(given).digest();
    for (const [token, teacherId] of tokens) {
        if (crypto.timingSafeEqual(givenHash, crypto.createHash('sha256').update(token).digest())) return teacherId;
    }
    return null;
}

export function teacherCourses(teacherId: string, courses: MockCourse[] = mockCourses()) {
    return courses.filter(course => course.teacher?.teacher_id === teacherId);
}

export async function qrMessage(qr: QrTokens, sessionId: string) {
    const { token, expiresAt } = qr.issue(sessionId);
    // Same payload Frontend/student-pwa/lib/qr.js parseAttendanceQr reads.
    const svg = await QRCode.toString(JSON.stringify({ session_id: sessionId, token }), { type: 'svg', margin: 2 });
    return { type: 'qr', svg, expires_at: expiresAt, step_ms: qr.stepMs };
}
