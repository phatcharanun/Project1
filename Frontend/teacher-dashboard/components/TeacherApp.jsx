'use client';

// Teacher Classroom Dashboard: #/ (courses + timetable), #/class/<code> (Dynamic QR + live list),
// #/members/<code> (members), #/review (anomaly review). An admin login shows the #/admin/... pages instead.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, AUTH_EVENT, hasToken, loadFailed, setToken } from '@/lib/api';
import { ui } from '@/lib/ui';
import LoginPage from './LoginPage';
import HomePage from './HomePage';
import ClassPage from './ClassPage';
import MembersPage from './MembersPage';
import ReviewPage from './ReviewPage';
import { ADMIN_PAGES, AdminNav } from './admin/AdminPages';

const readRole = () => (hasToken('admin') ? 'admin' : hasToken('teacher') ? 'teacher' : null);

export default function TeacherApp() {
    const [hash, setHash] = useState(null); // null until read after load: the static page has no hash
    const [role, setRole] = useState(null);
    const [courses, setCourses] = useState(null);
    const [who, setWho] = useState('');
    // The session last open on the class page: the members page shows it first.
    const lastSession = useRef(null);

    useEffect(() => {
        const onHash = () => setHash(location.hash);
        const onAuth = () => {
            const next = readRole();
            setRole(next);
            if (next !== 'teacher') setCourses(null);
            if (!next) setWho('');
        };
        onHash();
        onAuth();
        window.addEventListener('hashchange', onHash);
        window.addEventListener(AUTH_EVENT, onAuth);
        return () => {
            window.removeEventListener('hashchange', onHash);
            window.removeEventListener(AUTH_EVENT, onAuth);
        };
    }, []);

    const [, page, code] = (hash ?? '').split('/');

    const loadCourses = useCallback(async () => {
        try {
            const data = await api('/courses');
            setCourses(data.courses);
            setWho(data.teacher.name ?? data.teacher.teacher_id);
        } catch (error) {
            loadFailed(error);
        }
    }, []);

    // The home page reloads the courses, to show which ones have a session open now.
    useEffect(() => {
        if (role === 'teacher' && (!page || courses === null)) loadCourses();
    }, [role, page]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (role !== 'admin') return;
        api('/me', {}, 'admin').then(me => setWho(me.email)).catch(() => {});
    }, [role]);

    const setOpenSession = useCallback((courseCode, sessionId) => {
        if (sessionId) lastSession.current = sessionId;
        setCourses(list => list?.map(course => (course.course_code === courseCode
            ? { ...course, open_session_id: sessionId } : course)));
    }, []);

    async function logout() {
        if (role === 'admin') await api('/logout', { method: 'POST' }, 'admin').catch(() => {});
        sessionStorage.clear();
        lastSession.current = null;
        location.hash = '#/';
        setToken('teacher', null);
    }

    if (hash === null) return null;

    const admin = role === 'admin';
    const adminPage = ADMIN_PAGES[code] ? code : 'geofence';
    let view;
    if (!role) {
        view = <LoginPage />;
    } else if (admin) {
        const AdminPage = ADMIN_PAGES[adminPage].Page;
        view = <AdminPage />;
    } else if (courses === null) {
        view = null;
    } else {
        const course = courses.find(item => item.course_code === code);
        if (page === 'class' && course) {
            view = <ClassPage key={course.course_code} course={course} onSession={setOpenSession} />;
        } else if (page === 'members' && course) {
            view = <MembersPage key={course.course_code} course={course} lastSession={lastSession.current} />;
        } else if (page === 'review') {
            view = <ReviewPage />;
        } else {
            view = <HomePage courses={courses} />;
        }
    }

    const link = `text-blue-600 no-underline ${ui.focus}`;
    return (
        <>
            <header className="flex flex-wrap items-center gap-4 border-b border-gray-200 bg-white px-6 py-3 md:flex-nowrap">
                <a href={admin ? '#/admin/geofence' : '#/'} className={`font-bold text-inherit no-underline ${ui.focus}`}>
                    {admin ? 'CAMS · ผู้ดูแลระบบ' : 'CAMS · ผู้สอน'}
                </a>
                {role === 'teacher' && <a href="#/review" className={link}>ตรวจสอบความผิดปกติ</a>}
                {admin && <AdminNav current={adminPage} />}
                <span className="ml-auto text-gray-600">{who}</span>
                {role && (
                    <button type="button" onClick={logout} className={`cursor-pointer text-blue-600 ${ui.focus}`}>ออกจากระบบ</button>
                )}
            </header>
            {view}
        </>
    );
}
