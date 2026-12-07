'use client';
// The last safety net: if a screen crashes, the person still gets words and a way forward,
// never a blank page. Their wallet is saved in the browser, so reloading loses nothing.

import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { BoltMark } from '@/components/ui/icons';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('Blitz screen crashed:', error);
  }, [error]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center px-5 py-16 sm:px-8">
      <p className="flex items-center gap-1.5 font-display text-lg font-bold tracking-tight">
        <BoltMark className="size-5 text-money" />
        Blitz
      </p>
      <h1 className="mt-6 font-display text-3xl font-bold tracking-tight" role="alert">
        This screen hit a problem
      </h1>
      <p className="mt-3 leading-7 text-ink-2">
        It is a fault in the page, not something you did. Your wallet and everything you earned are saved in this
        browser and are not affected.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Button onClick={reset}>Try again</Button>
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Reload the page
        </Button>
      </div>
    </main>
  );
}
