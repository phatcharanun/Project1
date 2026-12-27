'use client';

import { useEffect, useRef, useState } from 'react';
import { httpUrl } from '@/lib/qr';
import { trustText } from '@/lib/labels';

const SCAN_INTERVAL_MS = 300;
const LINK_BUTTON = 'mt-3 self-stretch rounded-lg bg-[#2563eb] px-4 py-[0.7rem] text-center text-white no-underline hover:bg-[#1d4ed8]';

// Rear camera plus jsQR. The camera runs only on the scanner page; a QR found stops it and goes to onResult.
// The handlers are kept by the scan loop from the render that started it: they must not depend on render state.
// result: null | { kind: 'raw', text } | { kind: 'error', message } | { kind: 'attendance', scan }
export default function ScanSection({ hidden, panelClass, onScannerPage, onOpenScanner, onScanStart, onResult, onScanError, result, attendanceStatus }) {
    const video = useRef(null);
    const stream = useRef(null);
    const timer = useRef(null);
    const [cameraOn, setCameraOn] = useState(false);

    function stopCamera() {
        clearTimeout(timer.current);
        timer.current = null;
        stream.current?.getTracks().forEach(track => track.stop());
        stream.current = null;
        if (video.current) video.current.srcObject = null;
        setCameraOn(false);
    }

    async function startCamera() {
        if (stream.current) return;
        try {
            if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
                throw new Error('SECURE_CONTEXT_REQUIRED');
            }
            stream.current = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
                audio: false
            });
            video.current.srcObject = stream.current;
            setCameraOn(true);
            onScanStart(); // Hides the previous result while scanning again.
        } catch (error) {
            stream.current = null;
            console.error('ไม่สามารถเข้าถึงกล้องได้: ', error);
            alert(error.message === 'SECURE_CONTEXT_REQUIRED'
                ? 'ต้องเปิดเว็บไซต์ผ่าน HTTPS หรือ localhost จึงจะใช้กล้องได้'
                : 'ไม่สามารถเปิดกล้องได้ กรุณาตรวจสอบการอนุญาตสิทธิ์ (Permission)');
            return;
        }

        let jsQR;
        try {
            jsQR = (await import('jsqr')).default;
        } catch {
            stopCamera();
            onScanError('ระบบอ่าน QR Code ยังไม่พร้อม');
            return;
        }
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const scanFrame = () => {
            const frame = video.current;
            if (!stream.current || !frame) return;
            if (frame.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && frame.videoWidth) {
                canvas.width = frame.videoWidth;
                canvas.height = frame.videoHeight;
                context.drawImage(frame, 0, 0, canvas.width, canvas.height);
                const image = context.getImageData(0, 0, canvas.width, canvas.height);
                const code = jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' });
                if (code?.data) {
                    stopCamera();
                    onResult(code.data);
                    return;
                }
            }
            timer.current = setTimeout(() => requestAnimationFrame(scanFrame), SCAN_INTERVAL_MS);
        };
        scanFrame();
    }

    // Opening the scanner page starts the camera; leaving it stops the camera.
    useEffect(() => {
        if (onScannerPage) startCamera();
        else stopCamera();
    }, [onScannerPage]);
    useEffect(() => stopCamera, []);

    const buttonLabel = !onScannerPage ? 'สแกนคิวอาร์โค้ด' : cameraOn ? 'ปิดกล้อง' : 'เปิดกล้อง';
    const onButton = !onScannerPage ? onOpenScanner : cameraOn ? stopCamera : startCamera;

    return (
        <section id="scan" aria-label="สแกนคิวอาร์โค้ด" hidden={hidden}
            className={`flex flex-col items-center ${onScannerPage ? panelClass : 'px-[18px] pt-3'}`}>
            <div className="grid size-[82px] place-items-center rounded-2xl bg-[#e6e7e5] text-[#080a09]" aria-hidden="true">
                <svg className="icon w-[62px] stroke-5" viewBox="0 0 64 64"><path d="M8 23V11a3 3 0 0 1 3-3h12M41 8h12a3 3 0 0 1 3 3v12M56 41v12a3 3 0 0 1-3 3H41M23 56H11a3 3 0 0 1-3-3V41" /></svg>
            </div>

            {/* Kept in the page when hidden: the camera stream is attached to this element. */}
            <div className={`mt-4 w-full text-center ${onScannerPage ? 'block' : 'hidden'}`}>
                <video id="webcam" ref={video} autoPlay playsInline muted
                    className="mx-auto aspect-4/3 max-h-[min(56vh,460px)] w-full rounded-[10px] bg-[#111] object-cover" />
            </div>
            <div className={`w-[min(100%,300px)] rounded-[18px] bg-panel px-[18px] py-3 ${onScannerPage ? 'mt-3.5' : 'mt-3'}`}>
                <button id="btn-start-camera" onClick={onButton}
                    className="flex min-h-[42px] w-full cursor-pointer items-center justify-center gap-[9px] rounded-full bg-white px-[1.2rem] py-[0.7rem] text-[0.82rem] font-[650] text-[#262a28] transition hover:-translate-y-px hover:brightness-97">
                    <span id="qr-camera-button-label">{buttonLabel}</span>
                    <svg className="icon size-[22px]" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3m8 0h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 10h6v4H9z" /></svg>
                </button>
            </div>
            <ScanResult result={onScannerPage ? result : null} attendanceStatus={attendanceStatus} />
        </section>
    );
}

// Icon, colour and heading of the result card: only a passed check-in shows success.
// The line under the heading (attendanceStatus) says what happened, so the headings do not repeat it.
const TONES = {
    success: { icon: '✓', color: 'bg-[#28a745]', text: 'text-[#28a745]', heading: 'สแกนสำเร็จ' },
    warning: { icon: '!', color: 'bg-[#d97706]', text: 'text-[#b45309]', heading: 'ความเสี่ยงสูง' },
    error: { icon: '✕', color: 'bg-[#dc3545]', text: 'text-[#dc3545]', heading: 'ไม่สำเร็จ' },
    info: { icon: 'i', color: 'bg-[#6b7280]', text: 'text-[#374151]', heading: 'อ่าน QR แล้ว' }
};

function resultTone(result) {
    if (result?.kind === 'error') return { ...TONES.error, heading: 'เกิดข้อผิดพลาดในการอ่าน' };
    if (result?.kind !== 'attendance') return TONES.info;
    const status = result.scan.status;
    if (status === 'PASSED') return TONES.success;
    if (status === 'FLAGGED') return TONES.warning;
    if (status === 'REJECTED' || status === 'FAILED') return TONES.error;
    return TONES.info; // PENDING: waiting for GPS or the server, or GPS failed (attendanceStatus says which).
}

function ScanResult({ result, attendanceStatus }) {
    const [copyLabel, setCopyLabel] = useState('คัดลอกข้อความ');
    const card = useRef(null);
    useEffect(() => setCopyLabel('คัดลอกข้อความ'), [result]);
    // The card opens below the camera: bring it into view, above the bottom menu (scroll-mb).
    useEffect(() => {
        if (!result) return;
        const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
        card.current?.scrollIntoView({ block: 'end', behavior: smooth ? 'smooth' : 'auto' });
    }, [result]);

    const isError = result?.kind === 'error';
    const tone = resultTone(result);
    const text = result?.kind === 'raw' ? result.text : isError ? result.message : '';
    const url = result?.kind === 'raw' ? httpUrl(text) : null;

    async function copy() {
        try {
            await navigator.clipboard.writeText(text);
            setCopyLabel('คัดลอกแล้ว');
        } catch {
            setCopyLabel('คัดลอกไม่สำเร็จ');
        }
    }

    return (
        <div id="qr-result-container" ref={card} role="status" aria-live="polite" hidden={!result}
            className="mt-[15px] flex scroll-mb-[calc(74px+env(safe-area-inset-bottom))] animate-slide-up flex-col items-center justify-center rounded-xl bg-white/95 p-4 text-center shadow-[0_4px_15px_rgba(0,0,0,0.1)] sm:p-5">
            <div className={`relative inline-block size-[60px] animate-scale-in rounded-full align-top text-[2.25rem] font-bold leading-[60px] text-white ${tone.color}`} aria-hidden="true">{tone.icon}</div>
            <div id="scan-heading" className={`mt-2.5 text-[1.2rem] font-bold ${tone.text}`}>{tone.heading}</div>
            {!isError && <p id="attendance-status" className="mt-1.5 font-semibold">{attendanceStatus}</p>}
            {result?.kind === 'attendance' ? (
                <ScanDetails scan={result.scan} />
            ) : (
                <>
                    {!isError && <div className="mt-[0.85rem] font-semibold">{url ? 'กำลังเปิดลิงก์:' : 'ข้อมูลที่อ่านได้:'}</div>}
                    <div id="qr-data-value"
                        className={`mt-2.5 max-h-48 w-full overflow-auto rounded-lg border border-[#ddd] bg-[#f8f9fa] p-2.5 text-left text-base whitespace-pre-wrap break-all text-[#333] sm:max-h-none sm:overflow-visible sm:text-center sm:whitespace-normal ${url ? 'wrap-anywhere' : ''}`}>
                        {text}
                    </div>
                    {url && <a className={LINK_BUTTON} href={url} target="_blank" rel="noopener noreferrer">เปิดลิงก์</a>}
                    {result?.kind === 'raw' && !url && (
                        <button type="button" className={`cursor-pointer ${LINK_BUTTON}`} onClick={copy}>{copyLabel}</button>
                    )}
                </>
            )}
        </div>
    );
}

// An attendance QR shows the course and score instead of the raw QR text.
function ScanDetails({ scan }) {
    const course = scan.course;
    const waiting = scan.status === 'PENDING' ? 'รอข้อมูลจากเซิร์ฟเวอร์' : '-';
    return (
        <dl id="scan-details"
            className="mt-3 grid w-full grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-[#ddd] bg-[#f8f9fa] px-3 py-2.5 text-left [&_dd]:font-semibold [&_dd]:text-[#333] [&_dt]:text-gray-500">
            <dt>วิชา</dt>
            <dd id="scan-course">{course ? [course.course_code, course.course_name].filter(Boolean).join(' ') : waiting}</dd>
            <dt>ห้อง</dt>
            <dd id="scan-room">{course?.room_name ?? waiting}</dd>
            <dt>อาจารย์ผู้สอน</dt>
            <dd id="scan-teacher">{course?.teacher_name ?? waiting}</dd>
            <dt>คะแนนประเมิน</dt>
            <dd id="scan-trust" data-status={scan.status}
                className="data-[status=FAILED]:text-red-700! data-[status=FLAGGED]:text-amber-700! data-[status=PASSED]:text-green-700! data-[status=REJECTED]:text-red-700!">{trustText(scan) ?? waiting}</dd>
        </dl>
    );
}
