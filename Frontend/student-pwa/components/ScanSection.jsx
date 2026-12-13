'use client';

import { useEffect, useRef, useState } from 'react';
import { httpUrl } from '@/lib/qr';
import { trustText } from '@/lib/labels';

const SCAN_INTERVAL_MS = 300;

// Rear camera plus jsQR. The camera runs only on the scanner page; a QR found stops it and goes to onResult.
// The handlers are kept by the scan loop from the render that started it: they must not depend on render state.
// result: null | { kind: 'raw', text } | { kind: 'error', message } | { kind: 'attendance', scan }
export default function ScanSection({ onScannerPage, onOpenScanner, onScanStart, onResult, onScanError, result, attendanceStatus }) {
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
        <section id="scan" className="scan-section" aria-labelledby="scan-title">
            <div className="scan-mark" aria-hidden="true">
                <svg viewBox="0 0 64 64"><path d="M8 23V11a3 3 0 0 1 3-3h12M41 8h12a3 3 0 0 1 3 3v12M56 41v12a3 3 0 0 1-3 3H41M23 56H11a3 3 0 0 1-3-3V41" /></svg>
            </div>

            <div className="video-container">
                <video id="webcam" ref={video} autoPlay playsInline muted />
            </div>
            <div className="scan-actions">
                <button id="btn-start-camera" className="scan-button" onClick={onButton}>
                    <span id="qr-camera-button-label">{buttonLabel}</span>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3m8 0h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 10h6v4H9z" /></svg>
                </button>
            </div>
            <ScanResult result={onScannerPage ? result : null} attendanceStatus={attendanceStatus} />
        </section>
    );
}

function ScanResult({ result, attendanceStatus }) {
    const [copyLabel, setCopyLabel] = useState('คัดลอกข้อความ');
    useEffect(() => setCopyLabel('คัดลอกข้อความ'), [result]);

    const isError = result?.kind === 'error';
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
        <div id="qr-result-container" role="status" aria-live="polite" style={{ display: result ? 'flex' : 'none' }}>
            <div className="checkmark-circle" aria-hidden="true">✓</div>
            <div className={`qr-success-text${isError ? ' qr-error-text' : ''}`}>
                {isError ? 'เกิดข้อผิดพลาดในการอ่าน' : 'สแกนสำเร็จ'}
            </div>
            {!isError && <p id="attendance-status" className="attendance-status">{attendanceStatus}</p>}
            {result?.kind === 'attendance' ? (
                <ScanDetails scan={result.scan} />
            ) : (
                <>
                    {!isError && <div className="qr-data-label">{url ? 'กำลังเปิดลิงก์:' : 'ข้อมูลที่อ่านได้:'}</div>}
                    <div id="qr-data-value" className={`qr-data-text${url ? ' qr-url-text' : ''}`}>{text}</div>
                    {url && <a className="qr-open-link" href={url} target="_blank" rel="noopener noreferrer">เปิดลิงก์</a>}
                    {result?.kind === 'raw' && !url && (
                        <button type="button" className="qr-copy-button" onClick={copy}>{copyLabel}</button>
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
        <dl id="scan-details" className="scan-details">
            <dt>วิชา</dt>
            <dd id="scan-course">{course ? [course.course_code, course.course_name].filter(Boolean).join(' ') : waiting}</dd>
            <dt>ห้อง</dt>
            <dd id="scan-room">{course?.room_name ?? waiting}</dd>
            <dt>อาจารย์ผู้สอน</dt>
            <dd id="scan-teacher">{course?.teacher_name ?? waiting}</dd>
            <dt>คะแนนประเมิน</dt>
            <dd id="scan-trust" data-status={scan.status}>{trustText(scan) ?? waiting}</dd>
        </dl>
    );
}
