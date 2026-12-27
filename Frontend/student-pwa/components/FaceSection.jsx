'use client';

import { useEffect, useRef, useState } from 'react';
import { enrollFace, hasFaceTemplate, verifyFace, withdrawFace } from '@/lib/face';
import { FACE_CONSENT_ITEMS } from '@/lib/privacy';

const PHOTO_WIDTH = 640;
const PILL = 'min-h-[38px] w-full cursor-pointer rounded-full bg-white px-[13px] text-[0.74rem] font-[650] text-[#262a28] disabled:cursor-not-allowed disabled:opacity-60';
const TEXT_BUTTON = 'min-h-[38px] cursor-pointer text-[0.72rem] underline disabled:opacity-60';

// Provider 2 (PoC): enroll a face on this phone, then compare a new photo with it. The check-in does not use the result.
// step: 'idle' | 'consent' | 'camera'
export default function FaceSection({ onLoginRequired }) {
    const section = useRef(null);
    const video = useRef(null);
    const stream = useRef(null);
    const mounted = useRef(true);
    const [enrolled, setEnrolled] = useState(null); // null until read from IndexedDB
    const [step, setStep] = useState('idle');
    const [agreed, setAgreed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');

    function stopCamera() {
        stream.current?.getTracks().forEach(track => track.stop());
        stream.current = null;
    }

    async function readTemplate() {
        const found = await hasFaceTemplate().catch(() => false);
        setEnrolled(found);
        return found;
    }

    useEffect(() => {
        mounted.current = true;
        readTemplate();
        return () => {
            mounted.current = false;
            stopCamera();
        };
    }, []);

    // The <video> exists only in the camera step, so the stream is attached after it is rendered.
    // The section grows below the fold: bring its buttons into view, above the bottom menu (scroll-mb).
    useEffect(() => {
        if (step === 'camera') video.current.srcObject = stream.current;
        if (step !== 'idle') section.current.scrollIntoView({ block: 'end' });
    }, [step]);

    function close(message = '') {
        stopCamera();
        setStep('idle');
        setAgreed(false);
        setStatus(message);
    }

    async function openCamera() {
        setStatus('');
        setBusy(true);
        try {
            const opened = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false
            });
            stream.current = opened;
            // The student left the page while the permission prompt was open.
            if (!mounted.current) stopCamera();
            else setStep('camera');
        } catch (error) {
            console.error('[Face] Camera failed:', error);
            setStatus('เปิดกล้องไม่ได้ กรุณาตรวจสอบสิทธิ์กล้อง และเปิดเว็บผ่าน HTTPS หรือ localhost');
        } finally {
            setBusy(false);
        }
    }

    function takePhoto() {
        const frame = video.current;
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(PHOTO_WIDTH, frame.videoWidth);
        canvas.height = Math.round(canvas.width * frame.videoHeight / frame.videoWidth);
        canvas.getContext('2d').drawImage(frame, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
    }

    // Runs one server action; its message, or the error's, becomes the status line.
    async function run(action) {
        setBusy(true);
        try {
            close(await action());
            await readTemplate();
        } catch (error) {
            // A refused template is deleted: leave the camera, so enrolling again starts at the consent step.
            if (enrolled && !await readTemplate()) close(error.message);
            else setStatus(error.message);
            if (error.code === 'LOGIN_REQUIRED') onLoginRequired();
        } finally {
            setBusy(false);
        }
    }

    function capture() {
        if (!video.current?.videoWidth) return; // No frame yet.
        const image = takePhoto();
        setStatus('กำลังตรวจสอบใบหน้า...');
        run(async () => {
            if (!enrolled) {
                await enrollFace(image);
                return 'ลงทะเบียนใบหน้าในเครื่องนี้แล้ว';
            }
            const { match, score } = await verifyFace(image);
            return `${match ? '✓ ใบหน้าตรงกัน' : '✕ ใบหน้าไม่ตรงกัน'} (ความคล้าย ${score.toFixed(2)})`;
        });
    }

    function remove() {
        if (!confirm('ลบข้อมูลใบหน้าในเครื่องนี้และถอนความยินยอมใช่หรือไม่?')) return;
        run(async () => {
            await withdrawFace();
            return 'ลบข้อมูลใบหน้าแล้ว';
        });
    }

    return (
        <section id="face" ref={section} aria-labelledby="face-title"
            className="mx-auto scroll-mb-[calc(74px+env(safe-area-inset-bottom))] mt-2 grid w-[min(calc(100%-72px),300px)] gap-[7px] rounded-[17px] bg-panel px-[19px] pb-2.5 pt-[11px]">
            <h2 id="face-title" className="text-center text-[0.78rem] font-bold italic">AI Face (ทดลอง)</h2>

            {step === 'idle' && enrolled === false && (
                <button id="btn-face-enroll" type="button" className={PILL} onClick={() => { setStatus(''); setStep('consent'); }}>ลงทะเบียนใบหน้า</button>
            )}
            {step === 'idle' && enrolled && (
                <>
                    <button id="btn-face-verify" type="button" className={PILL} disabled={busy} onClick={openCamera}>ยืนยันใบหน้า</button>
                    <button id="btn-face-delete" type="button" className={`${TEXT_BUTTON} text-[#b42318]`} disabled={busy} onClick={remove}>ลบข้อมูลใบหน้า</button>
                </>
            )}

            {step === 'consent' && (
                <>
                    <ul className="list-disc pl-4 text-[0.72rem]">
                        {FACE_CONSENT_ITEMS.map(item => <li key={item}>{item}</li>)}
                    </ul>
                    <label className="flex cursor-pointer items-start gap-2 text-[0.74rem] font-[650]">
                        <input id="face-agree" type="checkbox" className="mt-0.5 size-5 shrink-0" checked={agreed}
                            onChange={event => setAgreed(event.target.checked)} />
                        <span>ฉันยินยอมให้ประมวลผลภาพใบหน้าของฉันตามข้างต้น</span>
                    </label>
                    <button id="btn-face-agree" type="button" className={PILL} disabled={!agreed || busy} onClick={openCamera}>ยินยอมและเปิดกล้อง</button>
                    <button type="button" className={TEXT_BUTTON} disabled={busy} onClick={() => close()}>ยกเลิก</button>
                </>
            )}

            {step === 'camera' && (
                <>
                    <video ref={video} autoPlay playsInline muted aria-label="ภาพจากกล้องหน้า"
                        className="aspect-square w-full -scale-x-100 rounded-[10px] bg-[#111] object-cover" />
                    <button id="btn-face-capture" type="button" className={PILL} disabled={busy} onClick={capture}>
                        {enrolled ? 'ถ่ายและยืนยัน' : 'ถ่ายและลงทะเบียน'}
                    </button>
                    <button type="button" className={TEXT_BUTTON} disabled={busy} onClick={() => close()}>ยกเลิก</button>
                </>
            )}

            <p id="face-status" className="text-[0.72rem]" role="status" aria-live="polite">{status}</p>
        </section>
    );
}
