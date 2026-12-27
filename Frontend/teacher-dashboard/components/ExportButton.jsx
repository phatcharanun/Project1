// Document icon: downloads the check-in list on screen as CSV (opens in Excel).
import { attendanceCsv, csvName } from '@/lib/csv';
import { ui } from '@/lib/ui';

// at: when the session opened, for the file name; now when not given.
export default function ExportButton({ course, people, at }) {
    function download() {
        const url = URL.createObjectURL(new Blob([attendanceCsv(people)], { type: 'text/csv;charset=utf-8' }));
        const link = Object.assign(document.createElement('a'), { href: url, download: csvName(course.course_code, at ?? Date.now()) });
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    return (
        <button type="button" onClick={download} disabled={people.length === 0}
            aria-label="ส่งออกรายชื่อเป็นไฟล์ CSV" title="ส่งออกรายชื่อเป็นไฟล์ CSV (เปิดด้วย Excel ได้)"
            className={`cursor-pointer rounded-md p-1 hover:enabled:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-30 ${ui.focus}`}>
            <svg viewBox="0 0 24 24" className="size-7" fill="none" stroke="currentColor" strokeWidth="1.6"
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M11 21H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1v8M8 7.5h7M8 11h7M8 14.5h3" />
                <rect x="14" y="14" width="8" height="8" rx="1.5" fill="currentColor" />
                <path d="M18 20v-4m-1.7 1.6L18 16l1.7 1.6" stroke="#fff" />
            </svg>
        </button>
    );
}
