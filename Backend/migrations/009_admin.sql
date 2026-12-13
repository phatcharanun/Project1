-- Admin page: per-course geofence, admin-set risk weights, and the audit log (idempotent, safe to re-run).

-- A course's own classroom polygon, drawn on geojson.io; a course without one uses geofence_config.
-- A new attendance session copies it, so a change applies from the next session opened.
CREATE TABLE IF NOT EXISTS course_geofence (
    course_code VARCHAR(100) PRIMARY KEY,
    geofence_polygon GEOMETRY(Polygon, 4326) NOT NULL,
    updated_by VARCHAR(255) NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Risk weight per factor (GEOFENCE, NETWORK, ...); soft = only raises the score, never FLAGGED on its own.
-- A factor with no row keeps its default from Backend/modules/risk/score.js.
CREATE TABLE IF NOT EXISTS risk_config (
    factor VARCHAR(20) PRIMARY KEY,
    weight NUMERIC(3,2) NOT NULL CHECK (weight >= 0 AND weight <= 1),
    soft BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by VARCHAR(255) NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Who did what: admin logins and changes, teacher session open/close and check-in reviews.
CREATE TABLE IF NOT EXISTS audit_log (
    audit_id BIGSERIAL PRIMARY KEY,
    at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actor VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL,
    action VARCHAR(50) NOT NULL,
    target VARCHAR(255),
    detail JSONB
);
CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log (at DESC);
