const { createStudent360Client, Student360Error } = require('./client');
const { createStudent360Mock } = require('./mock');
const { createAttendanceOutbox } = require('./outbox');

// STUDENT360_MODE=mock (default) uses mock-data.json; live calls the real API.
function createStudent360(env) {
    const mode = env.STUDENT360_MODE || 'mock';
    const emailDomain = env.STUDENT_EMAIL_DOMAIN || 'cdti.ac.th';
    if (mode === 'live') {
        if (!env.STUDENT360_BASE_URL || !env.STUDENT360_API_TOKEN) {
            throw new Error('STUDENT360_BASE_URL and STUDENT360_API_TOKEN must be set when STUDENT360_MODE=live');
        }
        return createStudent360Client({ baseUrl: env.STUDENT360_BASE_URL, token: env.STUDENT360_API_TOKEN });
    }
    if (mode !== 'mock') {
        throw new Error('STUDENT360_MODE must be "mock" or "live"');
    }
    if (env.NODE_ENV === 'production') {
        console.warn('Student 360 runs in mock mode: every 10-digit student ID counts as an ACTIVE student');
    }
    return createStudent360Mock({ emailDomain });
}

module.exports = { createStudent360, createAttendanceOutbox, Student360Error };
