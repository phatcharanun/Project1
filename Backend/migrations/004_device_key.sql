-- Key Storage: each device keeps a non-extractable ECDSA P-256 private key in IndexedDB and signs every
-- check-in with it; the server keeps the matching public key (idempotent, safe to re-run).
ALTER TABLE user_device ADD COLUMN IF NOT EXISTS signing_key TEXT;

-- Whether the check-in carried a valid signature from the student's registered device key.
ALTER TABLE attendance_log ADD COLUMN IF NOT EXISTS signature_verified BOOLEAN;

-- One device key belongs to one student: a second student registering the same browser's key is refused.
CREATE UNIQUE INDEX IF NOT EXISTS one_student_per_signing_key
    ON user_device (signing_key)
    WHERE revoked_at IS NULL;
