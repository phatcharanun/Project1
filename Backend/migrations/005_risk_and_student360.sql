-- Multi-factor risk score: which factors failed (GEOFENCE, QR, BIOMETRIC, DEVICE_KEY, TIME), for teacher review.
-- Student 360 outbox: a PASSED check-in is sent to Student 360 (API 3) until s360_sent_at is set.
-- Idempotent, safe to re-run.
ALTER TABLE attendance_log ADD COLUMN IF NOT EXISTS risk_reasons TEXT[];
ALTER TABLE attendance_log ADD COLUMN IF NOT EXISTS s360_transaction_id TEXT;
ALTER TABLE attendance_log ADD COLUMN IF NOT EXISTS s360_sent_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS attendance_log_s360_pending
    ON attendance_log (created_at)
    WHERE status = 'PASSED' AND s360_sent_at IS NULL;
