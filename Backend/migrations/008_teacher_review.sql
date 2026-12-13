-- Teacher review of a FLAGGED/REJECTED check-in: when the teacher decided, for the student's notifications.
-- Idempotent, safe to re-run.
ALTER TABLE attendance_log ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
