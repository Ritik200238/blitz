import type { Metadata, Viewport } from 'next';
import { VisitBeacon } from '@/components/visit-beacon';
import { Fraunces, IBM_Plex_Mono } from 'next/font/google';
import './globals.css';

// Downloaded at build time and served from our own site (no request to Google from the page).
const fraunces = Fraunces({ subsets: ['latin'], weight: ['500', '800'], variable: '--font-fraunces', display: 'swap' });
const plex = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '600'], variable: '--font-plex', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'Blitz: the human layer for AI agents', template: '%s · Blitz' },
  description:
    'When an AI hits something only a person can do, a real person does it in seconds and is paid within a second of the check. Test money for now.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Android Chrome: the keyboard shrinks the page instead of covering it, so answer buttons stay reachable.
  interactiveWidget: 'resizes-content',
  themeColor: '#efe8da',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${fraunces.variable} ${plex.variable}`}>
      <body className="grain">
        <VisitBeacon />
        {children}
      </body>
    </html>
  );
}
