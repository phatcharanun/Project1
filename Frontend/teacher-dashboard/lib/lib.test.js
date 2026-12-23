import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutCourses, toColumn } from './timetable.js';
import { lateText } from './labels.js';
import { attendanceCsv, csvName } from './csv.js';
import { rectFrom, rectPolygon } from './rect.js';

test('overlapping courses go to separate timetable rows', () => {
    const { placed, rowCount } = layoutCourses([
        { start_time: '09:00', end_time: '12:00' },
        { start_time: '11:00', end_time: '13:00' },
        { start_time: '13:00', end_time: '16:00' }
    ]);
    assert.deepEqual(placed.map(item => item.row), [0, 1, 0]);
    assert.equal(rowCount, 2);
});

test('times map to half-hour columns, clamped to the grid', () => {
    assert.equal(toColumn('08:00'), 2);
    assert.equal(toColumn('09:30'), 5);
    assert.equal(toColumn('07:00'), 2);
    assert.equal(toColumn('19:00'), 22);
});

test('a check-in sent on a later day is labelled late', () => {
    assert.equal(lateText({ scanned_at: '2026-12-13T09:00:00+07:00', synced_at: '2026-12-13T09:05:00+07:00' }), '');
    assert.match(lateText({ scanned_at: '2026-12-12T09:00:00+07:00', synced_at: '2026-12-13T08:00:00+07:00' }), /^ส่งย้อนหลัง /);
});

test('the CSV opens in Excel: BOM, Thai time, quoted commas, no formulas', () => {
    const csv = attendanceCsv([{
        student_id: '6610301000', name: '=HYPERLINK("x")', status: 'FLAGGED', risk_score: 0.45, reasons: ['GEOFENCE', 'TIME'],
        scanned_at: '2026-12-17T01:30:00Z', synced_at: '2026-12-17T01:30:05Z', override_by: null
    }]);
    assert.ok(csv.startsWith('\uFEFFรหัสนักศึกษา,'));
    assert.equal(csv.split('\r\n')[1], '6610301000,"\'=HYPERLINK(""x"")",⚠ ความเสี่ยงสูง,2026-12-17 08:30:00,'
        + '2026-12-17 08:30:05,0.45,"อยู่นอกพื้นที่ห้อง, สแกนนอกเวลา/ส่งช้า",');
    assert.equal(csvName('CS101', '2026-12-17T01:30:00Z'), 'attendance_CS101_2026-12-17_0830.csv');
});

test('a classroom frame turns into a closed polygon and back', () => {
    const at = { lat: 13.7672, lng: 100.5143 };
    const [sw, se, ne] = rectPolygon({ ...at, width: 8, length: 20, angle: 0 }).coordinates[0];
    assert.ok(sw[0] < se[0] && se[1] < ne[1], 'width east-west, length north-south');
    // Clockwise: the east side goes down.
    const turned = rectPolygon({ ...at, width: 8, length: 20, angle: 30 }).coordinates[0];
    assert.ok(turned[1][1] < turned[0][1]);
    for (const angle of [-60, 0, 27.5, 89]) {
        const polygon = rectPolygon({ ...at, width: 8, length: 20, angle });
        assert.deepEqual(polygon.coordinates[0][0], polygon.coordinates[0][4]);
        assert.deepEqual(rectFrom(polygon), { ...at, width: 8, length: 20, angle });
    }
    // Drawn by hand: the default geofence has five corners, the other is a skewed box.
    assert.equal(rectFrom({ coordinates: [[[0, 0], [2, 0], [3, 1], [1, 2], [0, 1], [0, 0]]] }), null);
    assert.equal(rectFrom({ coordinates: [[[0, 0], [0.001, 0], [0.002, 0.001], [0.001, 0.001], [0, 0]]] }), null);
});
