// The frame of a public page: the bar, a large title, the content, the foot.

import type { ReactNode } from 'react';
import { SiteFooter } from './site-footer';
import { SiteHeader } from './site-header';

export function Page({ title, lead, children }: { title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <>
      <SiteHeader wide />
      <main id="main" className="mx-auto w-full max-w-4xl px-5 pb-20 pt-8 sm:px-8">
        <h1 className="text-[clamp(2.5rem,6vw,4.5rem)] font-extrabold leading-[0.95]">{title}</h1>
        {lead && <p className="mt-3 max-w-2xl text-lg leading-8 text-ink-2">{lead}</p>}
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
