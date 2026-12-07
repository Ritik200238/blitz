import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Blitz: help AI, get paid in 1 second',
  description: 'AI helpers pay real people a few cents for small tasks. Paid within a second. Practice money only.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
