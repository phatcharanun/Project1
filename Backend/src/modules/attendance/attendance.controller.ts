import crypto from 'node:crypto';
import { Body, Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from '../../common/api-error.js';
import { NETWORK_CHECK, PG_POOL, QR_TOKENS } from '../../common/tokens.js';
import { sessionIdPattern, type Queryable } from '../../common/types.js';
import { AuthService, loadSigningKey } from '../auth/index.js';
import { mockCourses } from '../provider-bridge/index.js';
import {
    biometricNear, GPS_TOLERANCE_M, loadRiskConfig, scoreScan, travelPossible, type NetworkCheck, type QrTokens
} from '../risk/index.js';

const LIVE_MAX_ELAPSED_MS = 2 * 60 * 1000;
const MAX_ELAPSED_MS = 7 * 24 * 60 * 60 * 1000;
const SYNC_WINDOW_HOURS = 24;
// Other check-ins compared for impossible travel; farther apart in time, 50 km/h reaches anywhere near campus.
const TRAVEL_WINDOW_HOURS = 12;
// A later scan may replace an earlier result only with a better one: REJECTED < FLAGGED < PASSED,
// or the same status with a lower risk score. The INSERT's ON CONFLICT WHERE repeats this rule: change both together.
const RANK: Record<string, number> = { REJECTED: 0, FLAGGED: 1, PASSED: 2 };
const isBetter = (status: string, riskScore: number, existingStatus: string, existingRisk: unknown) =>
    RANK[status] > RANK[existingStatus]
    || (status === existingStatus && existingRisk != null && riskScore < Number(existingRisk));

const inRange = (value: unknown, min: number, max: number): value is number =>
    typeof value === 'number' && value >= min && value <= max;

// The exact text the device signs (Frontend/student-pwa/lib/attendance.js scanMessage): change both together.
export function scanMessage(body: any) {
    return ['cams-scan-v2', body.scan_id, body.student_id, body.session_id, body.latitude, body.longitude,
        body.scanned_at, body.qr_token ?? ''].join('|');
}

// True only for a P1363 (r||s) ECDSA P-256 SHA-256 signature, as WebCrypto makes, by the stored key.
function verifyScan(signingKey: unknown, body: any) {
    const key = loadSigningKey(signingKey);
    if (!key || typeof body.signature !== 'string' || typeof body.scan_id !== 'string'
        || !Number.isSafeInteger(body.scanned_at)) {
        return false;
    }
    return crypto.verify('sha256', Buffer.from(scanMessage(body)), { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(body.signature, 'base64url'));
}

// Course shown on the student's scan result card.
// shortcut: details come from the Student 360 mock schedule, as the teacher module does; use the live API when it exists.
function courseInfo(courseId: string) {
    const course = mockCourses().find(item => item.course_code === courseId);
    return {
        course_code: courseId,
        course_name: course?.course_name ?? null,
        section: course?.section ?? null,
        room_name: course?.schedule?.room_name ?? null,
        teacher_name: course?.teacher?.name ?? null
    };
}

// The score already saved for this check-in, for answers to a repeated scan.
const savedScore = (row: any) => ({
    risk_score: row.risk_score == null ? null : Number(row.risk_score),
    reasons: row.risk_reasons ?? []
});

// Check-in (/api/attendance): scores a signed Dynamic QR scan and keeps the best result per student and session.
@Controller('attendance')
export class AttendanceController {
    constructor(
        private readonly auth: AuthService,
        @Inject(PG_POOL) private readonly pool: Queryable,
        @Inject(QR_TOKENS) private readonly qr: QrTokens,
        @Inject(NETWORK_CHECK) private readonly network: NetworkCheck
    ) {}

    // elapsed_ms is the age of the scan on the student's own clock, so a wrong device clock does not matter.
    // A student can fake it, so only a fresh scan inside the area of a session that is open right now
    // becomes PASSED; a late or outside scan is FLAGGED for review, not refused.
    @Post()
    async checkIn(@Body() rawBody: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
        const receivedAt = Date.now();
        const body = rawBody ?? {};
        const {
            student_id: studentId, session_id: sessionId, latitude, longitude, elapsed_ms: elapsedMs
        } = body;
        if (typeof sessionId !== 'string' || !sessionIdPattern.test(sessionId)) {
            throw new ApiError(400, 'INVALID_SESSION_ID');
        }
        if (!inRange(latitude, -90, 90)) {
            throw new ApiError(400, 'INVALID_LATITUDE');
        }
        if (!inRange(longitude, -180, 180)) {
            throw new ApiError(400, 'INVALID_LONGITUDE');
        }
        if (!inRange(elapsedMs, 0, MAX_ELAPSED_MS)) {
            throw new ApiError(400, 'INVALID_ELAPSED_MS');
        }

        const login = await this.auth.readSession(req);
        if (!login) {
            throw new ApiError(401, 'LOGIN_REQUIRED');
        }
        // A shared phone may hold another student's queued scans.
        if (login.studentId !== studentId) {
            throw new ApiError(403, 'STUDENT_MISMATCH');
        }
        await this.auth.requireConsent(studentId);

        const found = await this.pool.query(
            `WITH scan AS (
                SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326) AS point,
                    NOW() - $4::double precision * INTERVAL '1 millisecond' AS scanned_at
            )
            SELECT s.course_id, l.status AS existing_status, l.risk_score, l.risk_reasons, scan.scanned_at,
                s.valid_time_range @> NOW() AS active,
                s.valid_time_range @> scan.scanned_at AS scanned_in_time,
                COALESCE(upper(s.valid_time_range) + $6::int * INTERVAL '1 hour' >= NOW(), TRUE) AS sync_open,
                point_in_geofence(scan.point, s.geofence_polygon) AS inside,
                (SELECT signing_key FROM user_device
                 WHERE external_user_id = $5 AND revoked_at IS NULL) AS signing_key,
                -- Fastest speed (m/s) to this student's other check-ins, before or after: offline scans sync late.
                (SELECT MAX(GREATEST(ST_DistanceSphere(p.location_point, scan.point) - $7::double precision, 0)
                        / GREATEST(ABS(EXTRACT(EPOCH FROM p.scanned_at - scan.scanned_at)), 1))
                 FROM attendance_log p
                 WHERE p.external_user_id = $5 AND p.session_id <> s.session_id
                    AND p.scanned_at BETWEEN scan.scanned_at - $8::int * INTERVAL '1 hour'
                        AND scan.scanned_at + $8::int * INTERVAL '1 hour') AS travel_mps
            FROM attendance_session s
            CROSS JOIN scan
            LEFT JOIN attendance_log l ON l.session_id = s.session_id AND l.external_user_id = $5
            WHERE s.session_id = $3::uuid`,
            [longitude, latitude, sessionId, elapsedMs, studentId, SYNC_WINDOW_HOURS, GPS_TOLERANCE_M,
                TRAVEL_WINDOW_HOURS]
        );
        const session = found.rows[0];
        if (!session) {
            throw new ApiError(404, 'SESSION_NOT_FOUND');
        }
        // Unsigned, or signed by a key that is not this student's registered device key: FLAGGED.
        const signatureVerified = verifyScan(session.signing_key, body);
        // Dynamic QR (anti-replay): the token must be the one on the teacher screen at the scan time.
        // shortcut: the scan time comes from elapsed_ms, so a forwarded photo can pass for up to
        // LIVE_MAX_ELAPSED_MS; check at server time instead once GPS is fast enough on real phones.
        const scannedAtMs = session.scanned_at.getTime();
        const { riskScore, status, reasons } = scoreScan({
            // From the arrival time on the clock that issued the token, so a slow database cannot expire a good QR.
            QR: this.qr.verify(sessionId, body.qr_token, receivedAt - elapsedMs),
            GEOFENCE: session.inside,
            // IP at sync time: a scan saved offline may arrive from another network (TIME flags it anyway).
            NETWORK: this.network(req.ip),
            BIOMETRIC: biometricNear(login.biometricAt, scannedAtMs),
            DEVICE_KEY: signatureVerified,
            TIME: session.active && session.scanned_in_time && elapsedMs <= LIVE_MAX_ELAPSED_MS,
            // NULL (no other check-in nearby in time) becomes 0 and passes.
            TRAVEL: travelPossible(Number(session.travel_mps))
        }, await loadRiskConfig(this.pool));
        // Checked first: a retry after a lost response must succeed even when the sync window has closed.
        // A student flagged outside may still walk in and scan again to pass.
        const canUpgrade = session.existing_status in RANK
            && isBetter(status, riskScore, session.existing_status, session.risk_score);
        if (session.existing_status && !canUpgrade) {
            res.status(200);
            return {
                status: session.existing_status, course_id: session.course_id, duplicate: true,
                course: courseInfo(session.course_id), ...savedScore(session)
            };
        }
        if (!session.scanned_in_time || !session.sync_open) {
            throw new ApiError(410, 'SESSION_NOT_ACTIVE');
        }

        const inserted = await this.pool.query(
            `INSERT INTO attendance_log
                (session_id, external_user_id, provider_used, risk_score, location_point, status, scanned_at,
                 device_verified, is_shared_device, signature_verified, risk_reasons, client_ip)
             VALUES ($1, $2, 'EMAIL_OTP', $3, ST_SetSRID(ST_MakePoint($4, $5), 4326), $6, $7, $8, $9, $10, $11,
                $12::inet)
             ON CONFLICT (session_id, external_user_id) DO UPDATE
                SET risk_score = EXCLUDED.risk_score, location_point = EXCLUDED.location_point,
                    status = EXCLUDED.status, scanned_at = EXCLUDED.scanned_at, created_at = NOW(),
                    device_verified = EXCLUDED.device_verified, is_shared_device = EXCLUDED.is_shared_device,
                    signature_verified = EXCLUDED.signature_verified, risk_reasons = EXCLUDED.risk_reasons,
                    client_ip = EXCLUDED.client_ip
                WHERE attendance_log.override_by IS NULL
                    AND (array_position(ARRAY['REJECTED', 'FLAGGED', 'PASSED'], EXCLUDED.status::text)
                            > array_position(ARRAY['REJECTED', 'FLAGGED', 'PASSED'], attendance_log.status::text)
                        OR (EXCLUDED.status = attendance_log.status
                            AND EXCLUDED.risk_score < attendance_log.risk_score))
             RETURNING status`,
            // client_ip: Network Context, kept for review. With TRUST_PROXY set it is the student's IP, not the proxy's. It is the IP at sync time:
            // a scan saved offline is sent later, maybe from another network.
            [sessionId, studentId, riskScore, longitude, latitude, status, session.scanned_at,
                login.deviceVerified, login.isSharedDevice, signatureVerified, reasons, req.ip ?? null]
        );
        if (inserted.rowCount === 0) {
            const existing = await this.pool.query(
                'SELECT status, risk_score, risk_reasons FROM attendance_log WHERE session_id = $1 AND external_user_id = $2',
                [sessionId, studentId]
            );
            res.status(200);
            return {
                status: existing.rows[0].status, course_id: session.course_id, duplicate: true,
                course: courseInfo(session.course_id), ...savedScore(existing.rows[0])
            };
        }
        res.status(201);
        return {
            status, course_id: session.course_id, duplicate: false, risk_score: riskScore, reasons,
            course: courseInfo(session.course_id)
        };
    }

    // Notifications: the teacher's decisions on this student's FLAGGED/REJECTED check-ins, newest first.
    // The teacher's id (override_by) is not sent to the student.
    @Get('reviews')
    async reviews(@Req() req: Request) {
        const login = await this.auth.readSession(req);
        if (!login) throw new ApiError(401, 'LOGIN_REQUIRED');
        const { rows } = await this.pool.query(
            `SELECT l.log_id, l.session_id, s.course_id, l.status, l.scanned_at, l.reviewed_at
             FROM attendance_log l
             JOIN attendance_session s ON s.session_id = l.session_id
             WHERE l.external_user_id = $1 AND l.override_by IS NOT NULL
             ORDER BY COALESCE(l.reviewed_at, l.created_at) DESC
             LIMIT 50`,
            [login.studentId]
        );
        return { reviews: rows };
    }
}
