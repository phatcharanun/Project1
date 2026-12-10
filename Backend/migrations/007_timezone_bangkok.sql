-- Show timestamps in Thai time (UTC+7) in psql and other DB tools (idempotent, safe to re-run).
-- Display only: TIMESTAMPTZ values are stored as UTC and do not change; applies to new connections.
DO $$
BEGIN
    EXECUTE format('ALTER DATABASE %I SET timezone = %L', current_database(), 'Asia/Bangkok');
END $$;
