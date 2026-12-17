-- PDPA consent: which Privacy Notice version a student accepted, when, and when it was withdrawn.
-- Rows are kept as proof, never deleted: accepting again after a withdrawal adds a new row. Idempotent, safe to re-run.
CREATE TABLE IF NOT EXISTS privacy_consent (
    consent_id BIGSERIAL PRIMARY KEY,
    external_user_id VARCHAR(255) NOT NULL,
    notice_version VARCHAR(20) NOT NULL,
    consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    withdrawn_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_consent
    ON privacy_consent (external_user_id, notice_version) WHERE withdrawn_at IS NULL;
