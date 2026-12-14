import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutCourses, toColumn } from './timetable.js';
import { lateText } from './labels.js';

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
