// Only the browser tab's name: the page itself runs in the browser and cannot set it.
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'The short test' };

export default function TestLayout({ children }: { children: ReactNode }) {
  return children;
}
