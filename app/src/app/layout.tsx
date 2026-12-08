import type { Metadata, Viewport } from 'next';
import { VisitBeacon } from '@/components/visit-beacon';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Blitz: help AI, get paid in 1 second', template: '%s · Blitz' },
  description:
    'AI helpers pay real people a few cents for small tasks they cannot do alone. Paid within a second of passing the check. Practice money for now.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Android Chrome: the keyboard shrinks the page instead of covering it, so answer buttons stay reachable.
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f5f2ea' },
    { media: '(prefers-color-scheme: dark)', color: '#141310' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <VisitBeacon />
        {children}
      </body>
    </html>
  );
}
