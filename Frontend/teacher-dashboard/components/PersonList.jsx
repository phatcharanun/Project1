// Check-in list of one session, used on the class page (live) and the members page.
import { lateText, reasonsText, STATUS_TEXT, timeText } from '@/lib/labels';
import { statusClass, ui } from '@/lib/ui';

export default function PersonList({ people, empty }) {
    return (
        <ul className={ui.people} aria-live="polite">
            {people.map(person => {
                const reasons = reasonsText(person.reasons);
                const late = lateText(person);
                return (
                    <li key={person.student_id} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 border-b border-gray-100 py-2">
                        <span>
                            <strong>{person.name ?? person.student_id}</strong>
                            <div className={ui.meta}>
                                {`${person.student_id} · ${timeText(person.scanned_at)} · risk ${person.risk_score.toFixed(2)}`}
                                {reasons ? ` · ${reasons}` : ''}{late ? ` · ${late}` : ''}
                            </div>
                        </span>
                        <span className={statusClass(person.status)}>{STATUS_TEXT[person.status] ?? person.status}</span>
                    </li>
                );
            })}
            {people.length === 0 && empty && <li className={ui.muted}>{empty}</li>}
        </ul>
    );
}
