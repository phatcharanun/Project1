'use client';

import { useRef, useState } from 'react';
import PrivacyConsent from './PrivacyNotice';
import { parseStudentEmail, requestOtp, STUDENT_EMAIL_DOMAIN, verifyOtp } from '@/lib/auth';

const FORM = 'grid w-full gap-3';
const TITLE = 'text-[1.1rem] font-[650]';
const TEXT = '-mt-2 mb-2 text-[0.9rem]';
const INPUT = 'min-h-12 w-full rounded-lg border border-[#dfe1e0] bg-white px-[18px] text-base text-ink focus:border-[#2563eb]';
const PRIMARY = 'min-h-12 cursor-pointer rounded-lg bg-black px-[1.2rem] py-[0.7rem] text-base text-white hover:bg-[#222]';

// Privacy Notice, then email OTP login. Remount it (new key) to start again from the notice.
// The notice comes first: asking for an OTP already sends the student's IP, and the login its device fingerprint.
export default function LoginScreen({ initialEmail = '', onLoggedIn }) {
    const [step, setStep] = useState('privacy');
    const [email, setEmail] = useState(initialEmail);
    const [otp, setOtp] = useState('');
    const [sentTo, setSentTo] = useState('');
    const [status, setStatus] = useState('');
    const studentIdRef = useRef(null);
    const otpInput = useRef(null);

    async function handleEmail(event) {
        event.preventDefault();
        const studentId = parseStudentEmail(email);
        if (!studentId) {
            setStatus(`กรุณาใช้อีเมลสถาบัน เช่น 6610301000@${STUDENT_EMAIL_DOMAIN}`);
            return;
        }
        try {
            setStatus('กำลังส่ง OTP...');
            const result = await requestOtp(studentId);
            studentIdRef.current = studentId;
            setSentTo(result.email);
            setStep('otp');
            setStatus('');
            setTimeout(() => otpInput.current?.focus());
        } catch (error) {
            setStatus(error.message);
        }
    }

    async function handleOtp(event) {
        event.preventDefault();
        try {
            setStatus('กำลังตรวจสอบ OTP...');
            await verifyOtp(studentIdRef.current, otp.trim());
            onLoggedIn();
        } catch (error) {
            setStatus(error.message);
        }
    }

    function useDifferentEmail() {
        setStep('email');
        setOtp('');
        setStatus('');
    }

    return (
        <section id="login-screen" aria-label="เข้าสู่ระบบ"
            className="hidden min-h-[inherit] flex-col items-center px-6 pb-8 pt-[72px] text-center in-[.logged-out]:flex">
            <p className={`${step === 'privacy' ? 'mb-6' : 'mb-24'} text-[1.6rem] font-[650]`}>For Students</p>

            {step === 'privacy' && <PrivacyConsent onAccept={() => setStep('email')} />}

            <form id="login-email-step" className={FORM} onSubmit={handleEmail} noValidate hidden={step !== 'email'}>
                <h1 id="login-title" className={TITLE}>Create an account</h1>
                <p className={TEXT}>Enter your email to sign up for this app</p>
                <label className="sr-only" htmlFor="login-email">อีเมลสถาบัน</label>
                <input id="login-email" className={INPUT} type="email" inputMode="email" autoComplete="username"
                    placeholder="namemail@cdti.ac.th" required value={email} onChange={e => setEmail(e.target.value)} />
                <button type="submit" className={PRIMARY}>Continue</button>
            </form>

            <form id="login-otp-step" className={FORM} onSubmit={handleOtp} noValidate hidden={step !== 'otp'}>
                <h1 className={TITLE}>Verify your email</h1>
                <p className={TEXT}>Enter the 6-digit code sent to <strong id="login-otp-email">{sentTo}</strong></p>
                <label className="sr-only" htmlFor="login-otp">รหัส OTP</label>
                <input id="login-otp" className={INPUT} ref={otpInput} type="text" inputMode="numeric" autoComplete="one-time-code"
                    maxLength={6} pattern="\d{6}" placeholder="000000" required value={otp}
                    onChange={e => setOtp(e.target.value)} />
                <button type="submit" className={PRIMARY}>Continue</button>
                <button type="button" className="cursor-pointer px-[1.2rem] py-[0.7rem] text-[0.85rem] text-muted underline" onClick={useDifferentEmail}>Use a different email</button>
            </form>

            <p id="login-status" className="mt-3 min-h-[1.6em] text-[0.85rem] text-[#b42318]" role="status" aria-live="polite">{status}</p>
        </section>
    );
}
