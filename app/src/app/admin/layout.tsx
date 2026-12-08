// Only the browser tab's name: the page itself runs in the browser and cannot set it.
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'Admin' };

export default function AdminLayout({ children }: { children: ReactNode }) {
  return children;
}
