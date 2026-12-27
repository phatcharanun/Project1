'use client';

// Login: shortcut until Microsoft SSO (teacher token from TEACHER_TOKENS, admin Email OTP to ADMIN_EMAILS).
import { useRef, useState } from 'react';
import { api, setToken, TOKEN_KEY } from '@/lib/api';
import { adminError } from '@/lib/labels';
import { ui } from '@/lib/ui';

const form = `${ui.card} mx-auto my-16 grid max-w-[380px] gap-3`;

export default function LoginPage() {
    const [role, setRole] = useState('teacher');
    return (
        <main className={ui.page}>
            <div className="-mb-10 mt-8 flex flex-wrap justify-center gap-2" role="group" aria-label="เลือกประเภทผู้ใช้">
                <button type="button" className={ui.filter} aria-pressed={role === 'teacher'} onClick={() => setRole('teacher')}>ผู้สอน</button>
                <button type="button" className={ui.filter} aria-pressed={role === 'admin'} onClick={() => setRole('admin')}>ผู้ดูแลระบบ</button>
            </div>
            {role === 'teacher' ? <TeacherLogin /> : <AdminLogin />}
        </main>
    );
}

function TeacherLogin() {
    const [token, setTokenValue] = useState('');
    const [show, setShow] = useState(false);
    const [error, setError] = useState('');

    async function submit(event) {
        event.preventDefault();
        const value = token;
        setTokenValue('');
        sessionStorage.setItem(TOKEN_KEY, value); // api() reads it; the app sees it after the check below
        try {
            await api('/courses');
            setToken('teacher', value);
        } catch {
            setToken('teacher', null);
            setError('รหัสไม่ถูกต้อง');
        }
    }

    return (
        <form className={form} onSubmit={submit}>
            <h1 className={ui.h1}>เข้าสู่ระบบผู้สอน</h1>
            <label htmlFor="token">รหัสเข้าใช้งานผู้สอน</label>
            <input id="token" className={ui.input} type={show ? 'text' : 'password'} autoComplete="current-password"
                required minLength={16} value={token} onChange={e => setTokenValue(e.target.value)} />
            <label className="flex cursor-pointer items-center gap-2.5">
                <input type="checkbox" className="size-5 accent-blue-600" aria-controls="token" checked={show}
                    onChange={e => setShow(e.target.checked)} />
                แสดงรหัสผ่าน
            </label>
            <button type="submit" className={ui.button}>เข้าสู่ระบบ</button>
            <p className={ui.error} role="alert">{error}</p>
        </form>
    );
}

function AdminLogin() {
    const [email, setEmail] = useState('');
    const [otp, setOtp] = useState('');
    const [requested, setRequested] = useState(false);
    const [cooldown, setCooldown] = useState(false);
    const [info, setInfo] = useState('');
    const [error, setError] = useState('');
    const emailInput = useRef(null);
    const otpInput = useRef(null);

    async function requestOtp() {
        setError('');
        if (!emailInput.current.reportValidity()) return;
        const address = email.trim();
        setCooldown(true);
        try {
            await api('/otp/request', { method: 'POST', body: JSON.stringify({ email: address }) }, 'admin');
            setInfo(`ถ้า ${address} เป็นอีเมลผู้ดูแลระบบ จะได้รับรหัส OTP (หมดอายุใน 5 นาที)`);
            setRequested(true);
            setTimeout(() => otpInput.current?.focus());
        } catch (err) {
            setError(adminError(err));
        }
        setTimeout(() => setCooldown(false), 60_000);
    }

    async function submit(event) {
        event.preventDefault();
        setError('');
        try {
            const { token } = await api('/otp/verify', {
                method: 'POST', body: JSON.stringify({ email: email.trim(), code: otp.trim() })
            }, 'admin');
            location.hash = '#/admin/geofence';
            setToken('admin', token);
        } catch (err) {
            setError(adminError(err));
        }
    }

    return (
        <form className={form} onSubmit={submit}>
            <h1 className={ui.h1}>เข้าสู่ระบบผู้ดูแลระบบ</h1>
            <label htmlFor="admin-email">อีเมลผู้ดูแลระบบ</label>
            <input id="admin-email" ref={emailInput} className={ui.input} type="email" autoComplete="email" required
                value={email} onChange={e => setEmail(e.target.value)} />
            <button type="button" className={ui.secondary} disabled={cooldown} onClick={requestOtp}>ส่งรหัส OTP ไปที่อีเมล</button>
            <label htmlFor="admin-otp">รหัส OTP 6 หลัก</label>
            <input id="admin-otp" ref={otpInput} className={ui.input} inputMode="numeric" autoComplete="one-time-code"
                pattern="\d{6}" maxLength={6} required disabled={!requested} value={otp} onChange={e => setOtp(e.target.value)} />
            <button type="submit" className={ui.button} disabled={!requested}>เข้าสู่ระบบ</button>
            <p className={ui.muted} aria-live="polite">{info}</p>
            <p className={ui.error} role="alert">{error}</p>
        </form>
    );
}
