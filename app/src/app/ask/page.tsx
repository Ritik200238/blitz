// Ask people without writing code. The form is in ask-app.tsx: it needs the address (?q=) and this browser's key.

import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';
import { AskApp } from './ask-app';

export const metadata: Metadata = {
  title: 'Ask people',
  description: 'Ask real people a short question and see the split, how sure it is, and what it cost. Free test key, no sign-up.',
};

export default function AskPage() {
  return (
    <>
      <SiteHeader wide />
      <main id="main" className="mx-auto w-full max-w-6xl px-5 pb-20 pt-8 sm:px-8">
        <h1 className="text-[clamp(2.75rem,6vw,4.5rem)] font-extrabold leading-[0.95]">Ask people</h1>
        <p className="mt-3 max-w-2xl text-lg leading-8 text-ink-2">Real people answer in their browser and are paid for it. No code and no sign-up. Test money for now.</p>
        <Suspense fallback={<p className="mt-8 text-ink-2" role="status">Loading…</p>}>
          <AskApp />
        </Suspense>
      </main>
      <SiteFooter />
    </>
  );
}
