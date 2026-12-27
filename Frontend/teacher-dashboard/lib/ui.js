// Tailwind class sets shared by the pages, so a button or a card looks the same everywhere.
const focus = 'focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const button = `block w-full rounded-md px-4 py-2.5 text-center text-white cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ${focus}`;

export const ui = {
    focus,
    page: 'mx-auto max-w-7xl p-6',
    h1: 'mb-4 text-[2rem] font-bold',
    h2: 'mb-2 text-lg font-bold',
    card: 'mb-4 rounded-lg border border-gray-200 bg-white p-4',
    tableCard: 'mb-4 overflow-x-auto rounded-lg border border-gray-200 bg-white',
    muted: 'text-[.9rem] text-gray-500',
    meta: 'text-[.8rem] text-gray-500',
    error: 'min-h-[1.2em] text-red-700',
    input: 'rounded-md border border-gray-300 bg-white p-2.5',
    button: `${button} bg-gray-500 hover:enabled:bg-gray-600`,
    danger: `${button} bg-red-700 hover:enabled:bg-red-800`,
    secondary: `block w-full rounded-md border border-gray-300 bg-white px-4 py-2.5 text-center text-gray-900 cursor-pointer hover:enabled:bg-gray-100 disabled:opacity-45 ${focus}`,
    filter: `rounded-lg border border-gray-300 bg-white px-4 py-2 cursor-pointer aria-pressed:border-gray-900 aria-pressed:bg-gray-900 aria-pressed:text-white ${focus}`,
    table: 'w-full min-w-[760px] border-collapse text-left [&_td]:border-b [&_td]:border-gray-100 [&_td]:p-3 [&_td]:align-middle '
        + '[&_th]:border-b [&_th]:border-gray-100 [&_th]:p-3 [&_th]:text-[.9rem] [&_th]:text-gray-600',
    action: `rounded-md border border-gray-300 bg-white px-2.5 py-1.5 whitespace-nowrap cursor-pointer ${focus}`,
    approve: 'border-green-600! text-green-800',
    reject: 'border-red-600! text-red-800',
    people: 'max-h-[60vh] overflow-y-auto',
    avatar: 'grid size-9 shrink-0 place-items-center rounded-full bg-gray-200 font-bold text-gray-700'
};

const STATUS_COLORS = {
    PASSED: 'bg-green-100 text-green-800',
    FLAGGED: 'bg-amber-100 text-amber-800',
    REJECTED: 'bg-red-100 text-red-800'
};
export const statusClass = status => `rounded-full px-2 py-0.5 text-[.8rem] font-bold whitespace-nowrap ${STATUS_COLORS[status] ?? ''}`;
