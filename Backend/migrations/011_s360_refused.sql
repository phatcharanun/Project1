-- Student 360 outbox: when Student 360 last refused this check-in (4xx). It is sent again an hour later, so one
-- refused record does not hold back the others. Idempotent, safe to re-run.
ALTER TABLE attendance_log ADD COLUMN IF NOT EXISTS s360_refused_at TIMESTAMPTZ;
