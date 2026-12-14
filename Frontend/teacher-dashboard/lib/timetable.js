// Timetable grid: one column per half hour from FIRST_HOUR, one row per set of courses that do not overlap.
export const FIRST_HOUR = 8;
// Exclusive: one column per hour from FIRST_HOUR, ending with the 17:00-18:00 slot.
export const LAST_HOUR = 18;
export const HALF_HOURS = (LAST_HOUR - FIRST_HOUR) * 2;

const minutes = time => {
    const [h, m] = time.split(':').map(Number);
    return h * 60 + m;
};

// Grid column (1 is the day label) of a time, clamped to the grid.
export function toColumn(time) {
    const halfHourOffset = Math.round((minutes(time) - FIRST_HOUR * 60) / 30);
    return Math.min(Math.max(halfHourOffset, 0), HALF_HOURS) + 2;
}

// Each course goes in the first row it does not overlap; returns [{ course, row }] and the row count.
export function layoutCourses(courses) {
    const rows = [];
    const placed = courses.map(course => {
        const start = minutes(course.start_time);
        const end = minutes(course.end_time);
        let row = rows.findIndex(intervals => intervals.every(other => end <= other.start || start >= other.end));
        if (row === -1) {
            row = rows.length;
            rows.push([]);
        }
        rows[row].push({ start, end });
        return { course, row };
    });
    return { placed, rowCount: rows.length };
}
