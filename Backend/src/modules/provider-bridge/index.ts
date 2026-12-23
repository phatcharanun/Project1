import { createStudent360Client, Student360Error, type Student360 } from './client.js';
import { createFaceProvider, type FaceProvider } from './face.js';
import { createStudent360Mock } from './mock.js';
import { createAttendanceOutbox } from './outbox.js';
import { mockCourses, mockStudentNames, mockStudents, type MockCourse } from './mock-data.js';

// STUDENT360_MODE=mock (default) uses mock-data.json; live calls the real API.
export function createStudent360(env: NodeJS.ProcessEnv): Student360 {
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

export {
    createAttendanceOutbox, createFaceProvider, createStudent360Mock, Student360Error, mockCourses, mockStudentNames, mockStudents,
    type FaceProvider, type MockCourse, type Student360
};
