'use client';

import { useRef, useState } from 'react';
import { parseStudentEmail, requestOtp, STUDENT_EMAIL_DOMAIN, verifyOtp } from '@/lib/auth';

// Email OTP login. Remount it (new key) to start again from the email step.
export default function LoginScreen({ initialEmail = '', onLoggedIn }) {
    const [step, setStep] = useState('email');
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
        <section id="login-screen" className="login-screen" aria-labelledby="login-title">
            <p className="login-brand">For Students</p>

            <form id="login-email-step" className="login-form" onSubmit={handleEmail} noValidate hidden={step !== 'email'}>
                <h1 id="login-title">Create an account</h1>
                <p>Enter your email to sign up for this app</p>
                <label className="visually-hidden" htmlFor="login-email">อีเมลสถาบัน</label>
                <input id="login-email" type="email" inputMode="email" autoComplete="username"
                    placeholder="namemail@cdti.ac.th" required value={email} onChange={e => setEmail(e.target.value)} />
                <button type="submit" className="login-primary">Continue</button>
            </form>

            <form id="login-otp-step" className="login-form" onSubmit={handleOtp} noValidate hidden={step !== 'otp'}>
                <h1>Verify your email</h1>
                <p>Enter the 6-digit code sent to <strong id="login-otp-email">{sentTo}</strong></p>
                <label className="visually-hidden" htmlFor="login-otp">รหัส OTP</label>
                <input id="login-otp" ref={otpInput} type="text" inputMode="numeric" autoComplete="one-time-code"
                    maxLength={6} pattern="\d{6}" placeholder="000000" required value={otp}
                    onChange={e => setOtp(e.target.value)} />
                <button type="submit" className="login-primary">Continue</button>
                <button type="button" className="login-link" onClick={useDifferentEmail}>Use a different email</button>
            </form>

            <p id="login-status" className="login-status" role="status" aria-live="polite">{status}</p>
            <p className="login-terms">By clicking continue, you agree to our <strong>Terms of Service</strong> and <strong>Privacy Policy</strong></p>
        </section>
    );
}
