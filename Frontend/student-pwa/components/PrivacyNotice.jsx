'use client';

import { useState } from 'react';
import { PRIVACY_SECTIONS, PRIVACY_VERSION } from '@/lib/privacy';

export function PrivacyText() {
    return (
        <div className="grid gap-3 text-left text-[0.85rem]">
            {PRIVACY_SECTIONS.map(({ title, items, note }) => (
                <section key={title}>
                    <h2 className="font-[650]">{title}</h2>
                    <ul className="list-disc pl-5">
                        {items.map(item => <li key={item}>{item}</li>)}
                    </ul>
                    {note && <p className="mt-1">{note}</p>}
                </section>
            ))}
            <p className="text-[0.75rem] text-muted">ฉบับวันที่ {PRIVACY_VERSION}</p>
        </div>
    );
}

// The notice and the consent checkbox. onAccept may be async; the message of an error it throws is shown.
export default function PrivacyConsent({ onAccept, children }) {
    const [agreed, setAgreed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');

    async function handleSubmit(event) {
        event.preventDefault();
        setBusy(true);
        setStatus('');
        try {
            await onAccept();
        } catch (error) {
            setStatus(error.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <form id="privacy-consent" className="grid w-full gap-4" onSubmit={handleSubmit}>
            <h1 className="text-[1.1rem] font-[650]">ประกาศความเป็นส่วนตัว</h1>
            <PrivacyText />
            <label className="flex cursor-pointer items-start gap-3 rounded-lg bg-[#f0f2f1] p-3 text-left text-[0.85rem]">
                <input id="privacy-agree" type="checkbox" className="mt-0.5 size-5 shrink-0" checked={agreed}
                    onChange={e => setAgreed(e.target.checked)} />
                <span>ฉันได้อ่านประกาศนี้แล้ว และยินยอมให้เก็บและใช้ข้อมูลข้างต้นเพื่อตรวจสอบการเช็คชื่อ</span>
            </label>
            <button type="submit" disabled={!agreed || busy}
                className="min-h-12 cursor-pointer rounded-lg bg-black px-[1.2rem] py-[0.7rem] text-base text-white hover:bg-[#222] disabled:cursor-not-allowed disabled:bg-[#8a8f8c]">
                ยินยอมและดำเนินการต่อ
            </button>
            {children}
            <p className="min-h-[1.6em] text-[0.85rem] text-[#b42318]" role="status" aria-live="polite">{status}</p>
        </form>
    );
}
