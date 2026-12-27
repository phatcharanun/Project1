import './globals.css';
import ServiceWorker from '@/components/ServiceWorker';

// basePath is not added to these: they are full paths under /teacher.
export const metadata = {
    title: 'CAMS Teacher Dashboard',
    manifest: '/teacher/pwa/manifest.json',
    icons: { icon: '/teacher/pwa/icons/icon-192.png', apple: '/teacher/pwa/icons/icon-192.png' }
};

export const viewport = { width: 'device-width', initialScale: 1, themeColor: '#ffffff', colorScheme: 'only light' };

export default function RootLayout({ children }) {
    return (
        <html lang="th">
            <body>
                {children}
                <ServiceWorker />
            </body>
        </html>
    );
}
