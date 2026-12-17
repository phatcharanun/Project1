// Check-in list of one session as CSV that Excel opens directly. Pure functions, so they run under node --test too.
import { reasonsText, STATUS_TEXT } from './labels.js';

const HEADER = ['รหัสนักศึกษา', 'ชื่อ-นามสกุล', 'สถานะ', 'เวลาสแกน', 'เวลาส่งข้อมูล', 'Risk', 'เหตุผล', 'ตรวจโดย'];

// 2026-12-17 08:30:00 in Thai time: the format Excel reads as a date. A Thai-year date would not sort or calculate.
const dateTime = value => (value ? new Date(value).toLocaleString('sv-SE', { timeZone: 'Asia/Bangkok' }) : '');

// Text starting with = + - @ would run as a formula in Excel: a leading ' keeps it text.
function cell(value) {
    const text = String(value ?? '').replace(/^[=+\-@\t\r]/, "'$&");
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function attendanceCsv(people) {
    const rows = people.map(person => [
        person.student_id, person.name, STATUS_TEXT[person.status] ?? person.status, dateTime(person.scanned_at),
        dateTime(person.synced_at), person.risk_score.toFixed(2), reasonsText(person.reasons), person.override_by
    ]);
    // The BOM makes Excel read the file as UTF-8, else Thai text is garbled.
    return `﻿${[HEADER, ...rows].map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

// attendance_CS101_2026-12-17_0830.csv
export const csvName = (courseCode, at) => `attendance_${courseCode}_${dateTime(at).slice(0, 16).replace(' ', '_').replace(':', '')}.csv`;
