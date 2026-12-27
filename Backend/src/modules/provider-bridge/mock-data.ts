import data from './mock-data.json' with { type: 'json' };

export type MockCourse = (typeof data.active_schedule)[number];

// shortcut: courses, teachers and names come from the Student 360 mock (mock-data.json, one class a day, no
// weekday); switch the callers to the live Student 360 API once it offers schedules and names.
export const mockCourses = (): MockCourse[] => data.active_schedule;

export const mockStudentNames = () => new Map(data.students
    .map(student => [student.student_id, `${student.first_name_th} ${student.last_name_th}`]));

export const mockStudents = () => data.students;
