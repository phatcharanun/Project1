// Demo only: turns the Student 360 mock schedule (src/modules/provider-bridge/mock-data.json active_schedule) into an
// attendance_session row, so a QR from `npm run qr` has a session to check in to.
// Usage (from Backend/): npm run session -- <course_code> [<latitude> <longitude> [radius_m]]
// shortcut: reads the mock schedule only; switch to student360.getActiveSchedule() when the live API exists.
import path from 'node:path';
import { createPool } from '../infra/database.js';
import { mockCourses } from '../modules/provider-bridge/index.js';

try {
    // dist/scripts/ -> the repository root.
    process.loadEnvFile(path.join(import.meta.dirname, '..', '..', '..', '.env'));
} catch {
    // No .env: DB settings must come from the shell.
}
// Same database docker compose starts, reached from this computer.
process.env.DB_USER ??= process.env.POSTGRES_USER || 'cams_admin';
process.env.DB_PASSWORD ??= process.env.POSTGRES_PASSWORD || 'cams_1234';
process.env.DB_NAME ??= process.env.POSTGRES_DB || 'cams_db';

const courses = mockCourses();
const [courseCode, ...coords] = process.argv.slice(2);
const schedule = courses.find(course => course.course_code.toLowerCase() === (courseCode || '').toLowerCase());
if (!schedule) {
    console.error(`Usage: npm run session -- <course_code> [<latitude> <longitude> [radius_m]]`);
    console.error(`course_code: ${courses.map(course => course.course_code).join(', ')}`);
    process.exit(1);
}

// No coordinates: the room polygon in geofence_config (init.sql), the same area the app shows by default.
const [latitude, longitude, radius = 100] = coords.map(Number);
const custom = latitude !== undefined;
if (custom && (!(latitude >= -90 && latitude <= 90) || !(longitude >= -180 && longitude <= 180)
    || !(radius >= 10 && radius <= 5000))) {
    console.error('Usage: npm run session -- <course_code> [<latitude> <longitude> [radius_m 10-5000]]');
    process.exit(1);
}

// Schedule times are Thai local time (UTC+7). Outside today's class time the session opens from now
// for the same length, so the demo works at any hour.
const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
let start = new Date(`${today}T${schedule.schedule.start_time}:00+07:00`);
let end = new Date(`${today}T${schedule.schedule.end_time}:00+07:00`);
if (Date.now() < start.getTime() || Date.now() > end.getTime()) {
    end = new Date(Date.now() + (end.getTime() - start.getTime()));
    start = new Date();
    console.warn(`WARNING: now is outside ${schedule.course_code} class time `
        + `${schedule.schedule.start_time}-${schedule.schedule.end_time}; the session opens from now (demo only).`);
}

const main = async () => {
    const pool = createPool(process.env);
    try {
        const { rows } = await pool.query(
            `INSERT INTO attendance_session (course_id, geofence_polygon, valid_time_range, qr_secret_seed)
             SELECT $1, CASE WHEN $2::float8 IS NULL
                        THEN (SELECT geofence_polygon FROM geofence_config WHERE config_id = 1)
                        ELSE ST_Buffer(ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4)::geometry END,
                    tstzrange($5, $6), 'unused'
             RETURNING session_id`,
            // qr_secret_seed is NOT NULL but unused: QR tokens come from QR_SECRET (risk/qr-token.js).
            [schedule.course_code, custom ? longitude : null, custom ? latitude : null, radius, start, end]
        );
        const sessionId = rows[0].session_id;
        console.log(`${schedule.course_code} ${schedule.course_name} sec ${schedule.section} room ${schedule.schedule.room_name}`);
        console.log(`Open ${start.toLocaleString()} - ${end.toLocaleString()}, `
            + (custom ? `${radius} m around ${latitude}, ${longitude}` : 'room polygon from geofence_config'));
        console.log(`session_id: ${sessionId}`);
        console.log(`Next: npm run qr -- ${schedule.course_code}`);
    } finally {
        await pool.end();
    }
};

main().catch(error => {
    console.error('Could not create the session:', error.message);
    process.exit(1);
});
