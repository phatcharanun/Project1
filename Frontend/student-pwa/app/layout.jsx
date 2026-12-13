import './globals.css';
import './scanner.css';
import ServiceWorker from '@/components/ServiceWorker';

export const metadata = {
    title: 'For Students',
    manifest: '/pwa/manifest.json',
    icons: { icon: { url: '/pwa/icons/icon1.svg', type: 'image/svg+xml' }, apple: '/pwa/icons/icon-192.png' }
};

export const viewport = { width: 'device-width', initialScale: 1, themeColor: '#ffffff' };

// Show the login screen before first paint when this device has no bound student.
const LOGGED_OUT_SCRIPT = "if (!localStorage.getItem('cams_student_id')) document.body.classList.add('logged-out');";

export default function RootLayout({ children }) {
    return (
        <html lang="th">
            {/* The script and the app change body classes before and after hydration. */}
            <body suppressHydrationWarning>
                <script dangerouslySetInnerHTML={{ __html: LOGGED_OUT_SCRIPT }} />
                {children}
                <ServiceWorker />
            </body>
        </html>
    );
}
