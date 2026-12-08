import type { Metadata, Viewport } from 'next';
import { VisitBeacon } from '@/components/visit-beacon';
import { Figtree, Noto_Sans_Tamil } from 'next/font/google';
import './globals.css';

// Downloaded at build time and served from our own site (no request to Google from the page).
const figtree = Figtree({ subsets: ['latin', 'latin-ext'], variable: '--font-figtree', display: 'swap' });
const tamil = Noto_Sans_Tamil({ subsets: ['tamil'], weight: ['400', '600'], variable: '--font-tamil', display: 'swap', preload: false });

export const metadata: Metadata = {
  title: { default: 'Blitz: the human layer for AI agents', template: '%s | Blitz' },
  description:
    'When an AI hits something only a person can do, a real person does it in seconds and is paid within a second of the check. Test money for now.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Android Chrome: the keyboard shrinks the page instead of covering it, so answer buttons stay reachable.
  interactiveWidget: 'resizes-content',
  themeColor: '#2536e8',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${figtree.variable} ${tamil.variable}`}>
      <body>
        <VisitBeacon />
        {children}
      </body>
    </html>
  );
}
