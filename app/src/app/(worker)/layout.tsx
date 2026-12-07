'use client';
// Start, Test, Tasks and Earnings share one frame, one wallet and one session, so moving between
// them never restarts the wallet.
//
// The frame is loaded in the browser only (ssr: false). The wallet is a program that runs inside
// the page and needs browser features that do not exist on the server; keeping it out of the
// server render is also what keeps `next build` working.

import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';
import { ShellSkeleton } from '@/components/shell-skeleton';

const WorkerShell = dynamic(() => import('@/components/worker-shell'), {
  ssr: false,
  loading: () => <ShellSkeleton />,
});

export default function WorkerLayout({ children }: { children: ReactNode }) {
  return <WorkerShell>{children}</WorkerShell>;
}
