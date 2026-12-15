// Stand-in for Student 360 until its API is live: same functions and return shapes as client.ts.
import crypto from 'node:crypto';
import type { Student360 } from './client.js';
import { mockCourses, mockStudents } from './mock-data.js';

export function createStudent360Mock({ emailDomain }: { emailDomain: string }): Student360 {
    const delivered = new Map<string, { transaction_id: string; recorded_at: string }>();
    return {
        // Fixture students as listed; any other 10-digit ID at the institution domain is an ACTIVE student.
        async lookupStudent(email) {
            const match = /^(\d{10})@(.+)$/.exec(email);
            if (!match || match[2] !== emailDomain) return null;
            const known = mockStudents().find(student => student.student_id === match[1]);
            return {
                student_id: match[1],
                email,
                first_name_th: 'นักศึกษา',
                last_name_th: 'ทดสอบ',
                student_status: 'ACTIVE',
                ...known
            };
        },

        // shortcut: always the same class whatever the time, replace with a timetable if a test needs gaps.
        async getActiveSchedule() {
            return mockCourses();
        },

        async submitAttendance(record, idempotencyKey) {
            if (delivered.has(idempotencyKey)) return { ...delivered.get(idempotencyKey), duplicate: true };
            const receipt = {
                transaction_id: `MOCK-${crypto.randomUUID()}`,
                recorded_at: new Date().toISOString()
            };
            delivered.set(idempotencyKey, receipt);
            return { ...receipt, duplicate: false };
        }
    };
}
