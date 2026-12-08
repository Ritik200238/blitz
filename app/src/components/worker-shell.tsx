'use client';
// The frame around every worker screen: one wallet, one session, the money bar on top.
// Loaded only in the browser (see app/(worker)/layout.tsx): the wallet cannot run on the server.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { WalletProvider } from '@/wallet/react';
import type { BlitzWallet } from '@/wallet/types';
import { SessionProvider } from '@/lib/session';
import { readFakeWalletMode } from '@/lib/test-flags';
import { MoneyBar } from './money-bar';
import { StorageNotice } from './storage-notice';
import { PaidToast } from './paid-toast';
import { ShellSkeleton } from './shell-skeleton';

export default function WorkerShell({ children }: { children: ReactNode }) {
  // Tests only (see lib/test-flags.ts). In a normal visit this is null and the real wallet is used.
  const fakeMode = useMemo(() => readFakeWalletMode(), []);
  const [fake, setFake] = useState<BlitzWallet | null>(null);

  useEffect(() => {
    if (!fakeMode) return;
    let on = true;
    void import('@/lib/fake-wallet').then((m) => {
      if (on) setFake(m.getFakeWallet(fakeMode));
    });
    return () => {
      on = false;
    };
  }, [fakeMode]);

  if (fakeMode && !fake) return <ShellSkeleton />;

  return (
    <WalletProvider wallet={fake ?? undefined}>
      <SessionProvider>
        <div className="flex min-h-dvh flex-col">
          <a
            href="#main"
            className="sr-only rounded-control bg-sun px-4 py-2 font-bold text-ink focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50"
          >
            Skip to the main part
          </a>
          <MoneyBar testWallet={fakeMode !== null} />
          <main id="main" className="mx-auto w-full max-w-2xl flex-1 px-4 pb-24 pt-8 sm:px-6 sm:pt-12">
            <StorageNotice />
            {children}
          </main>
          <footer className="border-t border-line">
            <p className="mx-auto max-w-5xl px-4 py-4 text-xs leading-5 text-ink-3 sm:px-6">
              Practice money only: the coins here have no real value yet. Keep this page open to be paid. Your
              wallet lives in this browser.
            </p>
          </footer>
          <PaidToast />
        </div>
      </SessionProvider>
    </WalletProvider>
  );
}
