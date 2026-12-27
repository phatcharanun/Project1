// Page 1: courses + today's timetable. A course or a timetable slot opens its class page.
import { FIRST_HOUR, HALF_HOURS, LAST_HOUR, layoutCourses, toColumn } from '@/lib/timetable';
import { ui } from '@/lib/ui';

const open = course => { location.hash = `#/class/${course.course_code}`; };

export default function HomePage({ courses }) {
    const today = new Date().toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' });
    return (
        <main className="mx-auto grid max-w-[1800px] gap-6 p-6 md:grid-cols-[220px_minmax(0,1fr)]">
            <section className="min-w-0">
                <h1 className={ui.h1}>รายวิชา</h1>
                <ul className={`${ui.card} p-2`}>
                    {courses.map(course => (
                        <li key={course.course_code}>
                            <button type="button" onClick={() => open(course)}
                                className={`flex w-full cursor-pointer justify-between gap-2 border-b border-gray-100 p-3 text-left hover:bg-gray-100 ${ui.focus}`}>
                                <span>
                                    <strong>{course.course_code}</strong>
                                    <small className="block text-gray-500">{course.course_name}</small>
                                    <small className="block text-gray-500">{`sec ${course.section} · ห้อง ${course.room_name}`}</small>
                                    {course.open_session_id && <small className="block text-[.8rem] text-green-700">● เปิดเช็คชื่ออยู่</small>}
                                </span>
                                <span className="shrink-0 whitespace-nowrap" aria-label={`${course.total_students} คน`}>{`👤 ${course.total_students}`}</span>
                            </button>
                        </li>
                    ))}
                    {courses.length === 0 && <li className={ui.muted}>ไม่มีรายวิชา</li>}
                </ul>
            </section>
            <section className="min-w-0">
                <h1 className={ui.h1}>ตารางสอน</h1>
                <div className={ui.card}>
                    <p className={ui.muted}>วันนี้ {today} · กดคาบเรียนเพื่อเปิดเช็คชื่อ</p>
                    <Timetable courses={courses} />
                </div>
            </section>
        </main>
    );
}

// One row for today: the schedule has no weekday yet.
function Timetable({ courses }) {
    const { placed, rowCount } = layoutCourses(courses);
    const hours = Array.from({ length: LAST_HOUR - FIRST_HOUR }, (_, i) => FIRST_HOUR + i);
    const head = 'whitespace-nowrap bg-gray-600 p-1.5 text-center text-white';
    return (
        <div className="grid gap-1 overflow-x-auto text-[.85rem]"
            style={{ gridTemplateColumns: `80px repeat(${HALF_HOURS}, minmax(48px, 1fr))` }}>
            <div className={head}>Day/Time</div>
            {hours.map(hour => <div key={hour} className={`${head} col-span-2`}>{`${hour}:00-${hour + 1}:00`}</div>)}
            {Array.from({ length: rowCount }, (_, row) => (
                <div key={`day-${row}`} className="bg-gray-400 p-1.5 text-white" style={{ gridRow: row + 2, gridColumn: 1 }}>
                    {row === 0 ? 'วันนี้' : ''}
                </div>
            ))}
            {placed.map(({ course, row }) => (
                <button key={course.course_code} type="button" onClick={() => open(course)}
                    className={`cursor-pointer rounded border border-blue-300 bg-blue-200 p-1.5 text-center hover:bg-blue-300 ${ui.focus}`}
                    style={{ gridRow: row + 2, gridColumn: `${toColumn(course.start_time)}/${toColumn(course.end_time)}` }}>
                    <strong>{course.course_code}</strong><br />
                    {`${course.room_name} (${course.start_time}-${course.end_time})`}
                </button>
            ))}
        </div>
    );
}
