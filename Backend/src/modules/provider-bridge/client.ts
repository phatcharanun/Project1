// The only code that calls Student 360 (https://api.student360.ac.th). Contract: API.pdf, see README.md.
const TIMEOUT_MS = 5000;

export const PATHS = {
    // API.pdf still lists /v1/schedules/active for API 1 (same as API 2); change here once Student 360 confirms.
    studentLookup: '/v1/students',
    activeSchedule: '/v1/schedules/active',
    attendanceRecords: '/v1/attendance/records'
};

export class Student360Error extends Error {
    status: number | null;
    code: string | null;

    constructor(message: string, { status = null, code = null }: { status?: number | null; code?: string | null } = {}) {
        super(message);
        this.name = 'Student360Error';
        this.status = status;
        this.code = code;
    }
}

// What the rest of CAMS calls; client.ts and mock.ts both return this shape.
export interface Student360 {
    lookupStudent(email: string): Promise<any>;
    getActiveSchedule(userId?: string, role?: string, timestamp?: string): Promise<any>;
    submitAttendance(record: Record<string, unknown>, idempotencyKey: string): Promise<any>;
}

interface CallOptions {
    query?: Record<string, string | null | undefined>;
    body?: unknown;
    headers?: Record<string, string>;
}

export function createStudent360Client(
    { baseUrl, token, fetchImpl = fetch }: { baseUrl: string; token: string; fetchImpl?: typeof fetch }
): Student360 {
    async function call(method: string, path: string, { query = {}, body, headers = {} }: CallOptions = {}) {
        const url = new URL(path, baseUrl);
        for (const [name, value] of Object.entries(query)) {
            if (value != null) url.searchParams.set(name, value);
        }
        let response: Response;
        try {
            response = await fetchImpl(url, {
                method,
                headers: {
                    authorization: `Bearer ${token}`,
                    ...(body ? { 'content-type': 'application/json' } : {}),
                    ...headers
                },
                body: body ? JSON.stringify(body) : undefined,
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
        } catch (error) {
            throw new Student360Error(`Student 360 unreachable: ${(error as Error).message}`, { code: 'UNREACHABLE' });
        }
        return { status: response.status, data: await response.json().catch(() => null) as any };
    }

    function fail({ status, data }: { status: number; data: any }): never {
        throw new Student360Error(data?.message || `Student 360 HTTP ${status}`, { status, code: data?.error_code });
    }

    return {
        // API 1 Student Lookup: the student's record, or null when Student 360 has none.
        async lookupStudent(email) {
            const result = await call('GET', PATHS.studentLookup, { query: { email } });
            if (result.status === 404) return null;
            if (result.status !== 200) fail(result);
            return result.data.data;
        },

        // API 2 Get Active Schedule: the class running at `timestamp` (ISO 8601, default now), or null.
        async getActiveSchedule(userId, role, timestamp) {
            const result = await call('GET', PATHS.activeSchedule, { query: { user_id: userId, role, timestamp } });
            if (result.status === 404 && result.data?.error_code === 'NO_ACTIVE_SCHEDULE') return null;
            if (result.status !== 200) fail(result);
            return result.data.data;
        },

        // API 3 Submit Attendance Record. Retries must reuse idempotencyKey (the CAMS log_id).
        // 409 means Student 360 already holds this record, so it counts as delivered.
        async submitAttendance(record, idempotencyKey) {
            const result = await call('POST', PATHS.attendanceRecords, {
                body: record,
                headers: { 'idempotency-key': idempotencyKey }
            });
            if (result.status === 201 || result.status === 200) return { ...result.data.data, duplicate: false };
            if (result.status === 409) return { ...result.data?.data, duplicate: true };
            return fail(result);
        }
    };
}
