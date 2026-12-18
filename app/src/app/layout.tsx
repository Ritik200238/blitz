import type { Metadata, Viewport } from 'next';
import { VisitBeacon } from '@/components/visit-beacon';
import { Archivo, Courier_Prime, Figtree, Gochi_Hand, Noto_Sans_Tamil } from 'next/font/google';
import './globals.css';

// Downloaded at build time and served from our own site (no request to Google from the page).
const figtree = Figtree({ subsets: ['latin', 'latin-ext'], variable: '--font-figtree', display: 'swap' });
const tamil = Noto_Sans_Tamil({ subsets: ['tamil'], weight: ['400', '600', '800'], variable: '--font-tamil', display: 'swap', preload: false });
// Headlines: Archivo's width axis, squeezed to its narrowest cut with font-stretch (globals.css).
const archivo = Archivo({ subsets: ['latin', 'latin-ext'], axes: ['wdth'], variable: '--font-archivo', display: 'swap' });
const courier = Courier_Prime({ subsets: ['latin', 'latin-ext'], weight: ['400', '700'], variable: '--font-courier', display: 'swap' });
const gochi = Gochi_Hand({ subsets: ['latin'], weight: '400', variable: '--font-gochi', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'Blitz: people earn cents, AIs get real answers', template: '%s | Blitz' },
  description:
    'When an AI hits something only a person can do, a real person does it in seconds and is paid within a second of the check. Test money for now.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Android Chrome: the keyboard shrinks the page instead of covering it, so answer buttons stay reachable.
  interactiveWidget: 'resizes-content',
  themeColor: '#4a3ee0',
};

const THEME_SCRIPT = `try{var t=localStorage.getItem('blitz.theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${figtree.variable} ${tamil.variable} ${archivo.variable} ${courier.variable} ${gochi.variable}`} suppressHydrationWarning>
      <head>
        {/* Before the first paint, so a dark page never flashes white. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        {/* The wobble behind every hand-drawn outline (.sk in globals.css). Drawn once, never visible by itself. */}
        <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
          <filter id="wob" x="-5%" y="-5%" width="110%" height="110%">
            <feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves="2" seed="4" result="n" />
            <feDisplacementMap in="SourceGraphic" in2="n" scale="5" />
          </filter>
        </svg>
        <VisitBeacon />
        {children}
      </body>
    </html>
  );
}
