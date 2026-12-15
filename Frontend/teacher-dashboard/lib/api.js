// /api/teacher and /api/admin (Backend/src/modules/teacher, Backend/src/modules/admin), each with its own Bearer token.
// Login: shortcut until Microsoft SSO (teacher token from TEACHER_TOKENS, admin Email OTP to ADMIN_EMAILS).
export const TOKEN_KEY = 'cams_teacher_token';
export const ADMIN_TOKEN_KEY = 'cams_admin_token';
// Fired when a token is saved or dropped, so the app shows the right pages.
export const AUTH_EVENT = 'cams-auth-change';

const keyOf = role => (role === 'admin' ? ADMIN_TOKEN_KEY : TOKEN_KEY);

export const hasToken = role => Boolean(sessionStorage.getItem(keyOf(role)));

export function setToken(role, token) {
    if (token) sessionStorage.setItem(keyOf(role), token);
    else sessionStorage.removeItem(keyOf(role));
    window.dispatchEvent(new Event(AUTH_EVENT));
}

export async function api(path, options = {}, role = 'teacher') {
    const token = sessionStorage.getItem(keyOf(role));
    const response = await fetch(`/api/${role}${path}`, {
        ...options,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }
    });
    const body = await response.json().catch(() => ({}));
    // Expired or revoked: back to the login page.
    if (response.status === 401 && token) setToken(role, null);
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    return body;
}

// A load that failed: say so, unless the token just expired and the login page is back.
export function loadFailed(error, role = 'teacher') {
    if (hasToken(role)) alert(`โหลดข้อมูลไม่ได้: ${error.message}`);
}
