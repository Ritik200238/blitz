// Pages under /dev are for our automated tests only (app/tests/wallet). On the live site they do not exist:
// they would hand any visitor a bare wallet page with test hooks on window. Same switch as the fake wallet,
// so a test build made on purpose (NEXT_PUBLIC_ALLOW_FAKE_WALLET=1) still has them.
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { fakeWalletAllowed } from '@/lib/test-flags';

export const metadata = { robots: { index: false, follow: false } };

export default function DevLayout({ children }: { children: ReactNode }) {
  if (!fakeWalletAllowed()) notFound();
  return children;
}
