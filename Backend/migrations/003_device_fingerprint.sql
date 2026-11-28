-- Email OTP + FingerprintJS soft device binding replaces WebAuthn (idempotent, safe to re-run).
-- user_device.device_fingerprint holds the primary device's visitorId; passkey columns are no longer filled.
ALTER TABLE user_device ALTER COLUMN credential_id DROP NOT NULL;
ALTER TABLE user_device ALTER COLUMN public_key DROP NOT NULL;
CREATE INDEX IF NOT EXISTS user_device_fingerprint
    ON user_device (device_fingerprint)
    WHERE revoked_at IS NULL;

-- Copied from the login session into each check-in for the Risk Engine.
ALTER TABLE attendance_log ADD COLUMN IF NOT EXISTS device_verified BOOLEAN;
ALTER TABLE attendance_log ADD COLUMN IF NOT EXISTS is_shared_device BOOLEAN;
