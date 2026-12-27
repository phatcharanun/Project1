import { Inject, Injectable } from '@nestjs/common';
import { AUTH_CONFIG, PG_POOL } from '../../common/tokens.js';
import type { Queryable } from '../../common/types.js';
import type { AuthConfig } from '../auth/index.js';
import { mockStudentNames } from '../provider-bridge/index.js';

// Anomaly review page: a check-in is an anomaly when it was not PASSED by the risk engine (FLAGGED/REJECTED,
// or PASSED later by a teacher) or came from a phone shared with another student.
const ANOMALY_LIMIT = 200;

// Check-in lists for the dashboard, shared by the REST controller and the WebSocket gateway.
// shortcut: names from the Student 360 mock; use Student 360 API 1 per student once it is live.
@Injectable()
export class TeacherService {
    constructor(
        @Inject(PG_POOL) private readonly pool: Queryable,
        @Inject(AUTH_CONFIG) private readonly config: AuthConfig
    ) {}

    async readAttendance(sessionId: string) {
        const { rows } = await this.pool.query(
            `SELECT external_user_id AS student_id, status, risk_score, risk_reasons AS reasons,
                    scanned_at, created_at AS synced_at, override_by
             FROM attendance_log WHERE session_id = $1::uuid
             ORDER BY (status = 'PASSED'), scanned_at DESC`,
            [sessionId]
        );
        const names = mockStudentNames();
        return rows.map(row => ({ ...row, risk_score: Number(row.risk_score), name: names.get(row.student_id) ?? null }));
    }

    async readAnomalies(courseCodes: string[]) {
        const { rows } = await this.pool.query(
            `SELECT l.log_id, l.external_user_id AS student_id, s.course_id, l.status, l.risk_score,
                    COALESCE(l.risk_reasons, '{}') AS reasons, l.scanned_at, l.created_at AS synced_at, l.override_by,
                    COALESCE(l.is_shared_device, FALSE) AS is_shared_device
             FROM attendance_log l
             JOIN attendance_session s ON s.session_id = l.session_id
             WHERE s.course_id = ANY($1::text[])
                AND (l.status <> 'PASSED' OR l.override_by IS NOT NULL OR l.is_shared_device)
             ORDER BY l.scanned_at DESC
             LIMIT ${ANOMALY_LIMIT}`,
            [courseCodes]
        );
        const names = mockStudentNames();
        const anomalies = rows.map(row => ({
            ...row, risk_score: Number(row.risk_score), name: names.get(row.student_id) ?? null,
            email: `${row.student_id}@${this.config.emailDomain}`
        }));
        return {
            anomalies,
            summary: {
                total: anomalies.length,
                shared_device: anomalies.filter(row => row.is_shared_device).length,
                qr: anomalies.filter(row => row.reasons.includes('QR')).length,
                pending: anomalies.filter(row => row.status === 'FLAGGED' && !row.override_by).length
            }
        };
    }
}
