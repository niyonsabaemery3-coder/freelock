import './globals.css';
export const metadata = { manifest: '/manifest.webmanifest', icons: { icon: '/icon.svg' }, title: 'FreeLock', description: 'Lock apps, folders and websites on all your devices and reach them remotely.' };
export const viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#101B33' };
export default function RootLayout({ children }) { return <html lang="en"><body>{children}</body></html>; }
