-- Network Context: the IP address each check-in came from (idempotent, safe to re-run).
-- Recorded only for now: the campus Wi-Fi CIDR ranges are not known yet, so no risk factor uses it.
-- INET, so a later check can use `client_ip <<= '10.0.0.0/8'::cidr`.
ALTER TABLE attendance_log ADD COLUMN IF NOT EXISTS client_ip INET;
