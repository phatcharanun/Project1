// Outbox: sends PASSED check-ins to Student 360 (API 3) after they are saved, and retries until delivered.
// The check-in itself never waits for Student 360, so a Student 360 outage cannot block attendance.
import type { Queryable } from '../../common/types.js';
import { Student360Error, type Student360 } from './client.js';

const BATCH_SIZE = 200; // one full classroom

// Student 360 refused this one record (e.g. 422 for an unknown course). Anything else, such as no connection,
// a bad token, a rate limit or a 5xx, would stop the next record too.
const refusedRecord = (error: unknown) => error instanceof Student360Error && error.status !== null
    && error.status >= 400 && error.status < 500 && ![401, 403, 408, 429].includes(error.status);

// shortcut: no row lock, so only one API instance may run flush(); use FOR UPDATE SKIP LOCKED when scaling out.
export function createAttendanceOutbox(
    { pool, student360, log = console }: { pool: Queryable; student360: Student360; log?: Pick<Console, 'warn'> }
) {
    let running = false;

    // Returns how many check-ins Student 360 accepted in this run.
    async function flush() {
        if (running) return 0;
        running = true;
        let sent = 0;
        try {
            const pending = await pool.query(
                `SELECT l.log_id, l.external_user_id, l.session_id, l.risk_score, l.scanned_at, s.course_id
                 FROM attendance_log l
                 JOIN attendance_session s ON s.session_id = l.session_id
                 WHERE l.status = 'PASSED' AND l.s360_sent_at IS NULL
                    AND (l.s360_refused_at IS NULL OR l.s360_refused_at < NOW() - INTERVAL '1 hour')
                 ORDER BY l.created_at
                 LIMIT $1`,
                [BATCH_SIZE]
            );
            for (const row of pending.rows) {
                // shortcut: field names guessed, API.pdf does not list the API 3 body yet; fix here only.
                const record = {
                    student_id: row.external_user_id,
                    course_code: row.course_id,
                    session_id: row.session_id,
                    status: 'PRESENT',
                    risk_score: Number(row.risk_score),
                    check_in_method: 'CAMS_QR',
                    scanned_at: row.scanned_at?.toISOString() ?? null
                };
                let receipt;
                try {
                    // log_id is the idempotency key, so a retry after a lost response is not recorded twice.
                    receipt = await student360.submitAttendance(record, row.log_id);
                } catch (error) {
                    log.warn(`[Student360 outbox] ${row.log_id} not sent: ${(error as Error).message}`);
                    if (!refusedRecord(error)) break; // Retried next run.
                    // Tried again in an hour, so it never holds back the rows after it.
                    await pool.query('UPDATE attendance_log SET s360_refused_at = NOW() WHERE log_id = $1', [row.log_id]);
                    continue;
                }
                await pool.query(
                    `UPDATE attendance_log SET s360_transaction_id = $2, s360_sent_at = NOW()
                     WHERE log_id = $1`,
                    [row.log_id, receipt.transaction_id ?? null]
                );
                sent += 1;
            }
            return sent;
        } finally {
            running = false;
        }
    }

    return { flush };
}
