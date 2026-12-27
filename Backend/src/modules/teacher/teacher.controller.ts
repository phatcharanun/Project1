import { Body, Controller, Get, HttpCode, Inject, Param, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiError } from '../../common/api-error.js';
import { PG_POOL } from '../../common/tokens.js';
import { sessionIdPattern, type Queryable } from '../../common/types.js';
import { AuditService } from '../admin/index.js';
import { TeacherGuard, TeacherId } from './teacher.guard.js';
import { TeacherService } from './teacher.service.js';
import { teacherCourses } from './teacher.util.js';

// Teacher Classroom Dashboard API (Feature 4): courses, open/close an attendance session, live check-ins,
// anomaly review. The Dynamic QR is pushed over WebSocket (teacher.gateway.ts).
@Controller('teacher')
@UseGuards(TeacherGuard)
export class TeacherController {
    constructor(
        private readonly teacher: TeacherService,
        private readonly audit: AuditService,
        @Inject(PG_POOL) private readonly pool: Queryable
    ) {}

    // The session's course must be one of this teacher's courses.
    private async ownedSession(teacherId: string, id: string) {
        if (!sessionIdPattern.test(id)) throw new ApiError(400, 'INVALID_SESSION_ID');
        const { rows } = await this.pool.query(
            `SELECT session_id, course_id, lower(valid_time_range) AS opens_at, upper(valid_time_range) AS closes_at,
                    valid_time_range @> NOW() AS active
             FROM attendance_session WHERE session_id = $1::uuid`,
            [id]
        );
        const session = rows[0];
        if (!session || !teacherCourses(teacherId).some(c => c.course_code === session.course_id)) {
            throw new ApiError(404, 'SESSION_NOT_FOUND');
        }
        return session;
    }

    @Get('courses')
    async courses(@TeacherId() teacherId: string) {
        const mine = teacherCourses(teacherId);
        // The newest session of each course, so a reloaded dashboard finds the open one again.
        const { rows } = await this.pool.query(
            `SELECT DISTINCT ON (course_id) course_id, session_id, valid_time_range @> NOW() AS active
             FROM attendance_session WHERE course_id = ANY($1::text[])
             ORDER BY course_id, created_at DESC`,
            [mine.map(course => course.course_code)]
        );
        const latest = new Map(rows.map(row => [row.course_id, row]));
        return {
            teacher: { teacher_id: teacherId, name: mine[0]?.teacher.name ?? null },
            courses: mine.map(course => ({
                course_code: course.course_code,
                course_name: course.course_name,
                section: course.section,
                room_name: course.schedule.room_name,
                start_time: course.schedule.start_time,
                end_time: course.schedule.end_time,
                total_students: course.total_students,
                open_session_id: latest.get(course.course_code)?.active ? latest.get(course.course_code).session_id : null
            }))
        };
    }

    // Opens scanning from now for `minutes` (default: until the class ends, at least 5 minutes).
    @Post('sessions')
    async openSession(@TeacherId() teacherId: string, @Body() body: any, @Res({ passthrough: true }) res: Response) {
        const { course_code: courseCode, minutes } = body ?? {};
        const course = teacherCourses(teacherId).find(c => c.course_code === courseCode);
        if (!course) throw new ApiError(404, 'COURSE_NOT_FOUND');
        if (minutes !== undefined && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 360)) {
            throw new ApiError(400, 'INVALID_MINUTES');
        }
        // One open session per course: starting again returns the open one.
        const open = await this.pool.query(
            `SELECT session_id FROM attendance_session
             WHERE course_id = $1 AND valid_time_range @> NOW() ORDER BY created_at DESC LIMIT 1`,
            [courseCode]
        );
        if (open.rows[0]) {
            res.status(200);
            return { session_id: open.rows[0].session_id, already_open: true };
        }

        // Class end in Thai time (UTC+7), as the schedule is written.
        const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
        const classEnd = Date.parse(`${today}T${course.schedule.end_time}:00+07:00`);
        const untilEnd = Math.round((classEnd - Date.now()) / 60_000);
        const length = minutes ?? Math.max(untilEnd, 5);
        // The course's own polygon set on the admin page (course_geofence), else the default geofence_config.
        const { rows } = await this.pool.query(
            `INSERT INTO attendance_session (course_id, geofence_polygon, valid_time_range, qr_secret_seed)
             -- $1::text in both places: course_id is VARCHAR, course_code TEXT, and Postgres needs one type.
             SELECT $1::text, COALESCE((SELECT geofence_polygon FROM course_geofence WHERE course_code = $1::text),
                geofence_polygon),
                tstzrange(NOW(), NOW() + $2::int * INTERVAL '1 minute'), 'unused'
             FROM geofence_config WHERE config_id = 1
             RETURNING session_id, upper(valid_time_range) AS closes_at`,
            // qr_secret_seed is NOT NULL but unused: QR tokens come from QR_SECRET (risk/qr-token.ts).
            [courseCode, length]
        );
        if (!rows[0]) throw new ApiError(503, 'GEOFENCE_NOT_CONFIGURED');
        await this.audit.log({ actor: teacherId, role: 'teacher', action: 'SESSION_OPEN', target: courseCode,
            detail: { session_id: rows[0].session_id, minutes: length } });
        res.status(201);
        return { session_id: rows[0].session_id, closes_at: rows[0].closes_at };
    }

    // Past and open sessions of one course, newest first, so the members page still finds a closed session's
    // check-ins after a reload. A closed session nobody checked in to is left out (opened by mistake).
    @Get('courses/:code/sessions')
    async courseSessions(@TeacherId() teacherId: string, @Param('code') code: string) {
        if (!teacherCourses(teacherId).some(c => c.course_code === code)) {
            throw new ApiError(404, 'COURSE_NOT_FOUND');
        }
        const { rows } = await this.pool.query(
            `SELECT s.session_id, lower(s.valid_time_range) AS opens_at, upper(s.valid_time_range) AS closes_at,
                    s.valid_time_range @> NOW() AS active, COUNT(l.session_id)::int AS checked_in
             FROM attendance_session s
             LEFT JOIN attendance_log l ON l.session_id = s.session_id
             WHERE s.course_id = $1
             GROUP BY s.session_id
             HAVING COUNT(l.session_id) > 0 OR s.valid_time_range @> NOW()
             ORDER BY lower(s.valid_time_range) DESC
             LIMIT 50`,
            [code]
        );
        return { sessions: rows };
    }

    // Anomalies across this teacher's courses, newest first.
    @Get('anomalies')
    anomalies(@TeacherId() teacherId: string) {
        return this.teacher.readAnomalies(teacherCourses(teacherId).map(course => course.course_code));
    }

    // Teacher decision on a FLAGGED or REJECTED check-in: PASSED or REJECTED, recorded in override_by.
    // A PASSED check-in is final: it may already be sent to Student 360, which has no undo.
    @Post('attendance/:logId/review')
    @HttpCode(200)
    async review(@TeacherId() teacherId: string, @Param('logId') logId: string, @Body() body: any) {
        const { status } = body ?? {};
        if (!sessionIdPattern.test(logId)) throw new ApiError(400, 'INVALID_LOG_ID');
        if (status !== 'PASSED' && status !== 'REJECTED') throw new ApiError(400, 'INVALID_STATUS');
        const codes = teacherCourses(teacherId).map(course => course.course_code);
        const { rows } = await this.pool.query(
            `UPDATE attendance_log l SET status = $2, override_by = $3, reviewed_at = NOW()
             FROM attendance_session s
             WHERE l.log_id = $1::uuid AND s.session_id = l.session_id AND s.course_id = ANY($4::text[])
                AND l.status <> 'PASSED'
             RETURNING l.log_id, l.status, l.override_by`,
            [logId, status, teacherId, codes]
        );
        if (!rows[0]) throw new ApiError(404, 'CHECK_IN_NOT_REVIEWABLE');
        await this.audit.log({ actor: teacherId, role: 'teacher', action: 'CHECKIN_REVIEW', target: logId,
            detail: { status } });
        return rows[0];
    }

    @Get('sessions/:id')
    async session(@TeacherId() teacherId: string, @Param('id') id: string) {
        const session = await this.ownedSession(teacherId, id);
        return { ...session, attendance: await this.teacher.readAttendance(session.session_id) };
    }

    // Ends scanning now. Scans made before this keep syncing (attendance accepts scans inside the range).
    @Post('sessions/:id/close')
    @HttpCode(200)
    async close(@TeacherId() teacherId: string, @Param('id') id: string) {
        const session = await this.ownedSession(teacherId, id);
        const closed = await this.pool.query(
            `UPDATE attendance_session SET valid_time_range = tstzrange(lower(valid_time_range), NOW())
             WHERE session_id = $1::uuid AND valid_time_range @> NOW()`,
            [session.session_id]
        );
        if ((closed.rowCount ?? 0) > 0) {
            await this.audit.log({ actor: teacherId, role: 'teacher', action: 'SESSION_CLOSE', target: session.course_id,
                detail: { session_id: session.session_id } });
        }
        return { session_id: session.session_id, closed: true };
    }
}
