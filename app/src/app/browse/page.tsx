// What there is to earn, before making a wallet: how many tasks are open, what they pay, and the public questions.

import type { Metadata } from 'next';
import Link from 'next/link';
import { StartButton } from '@/components/landing-live';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';
import type { OpenTasksRes } from '@/lib/contract';
import { priceWords } from '@/lib/format';
import { TaskList } from './list';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Open tasks', description: 'What you can earn on Blitz right now: the open tasks and what they pay.' };

const ENGINE = (process.env.ENGINE_URL || 'http://127.0.0.1:8460').replace(/\/$/, '');

async function load(): Promise<OpenTasksRes | null> {
  try {
    const res = await fetch(`${ENGINE}/api/open-tasks`, { cache: 'no-store', signal: AbortSignal.timeout(4_000) });
    return res.ok ? ((await res.json()) as OpenTasksRes) : null;
  } catch {
    return null;
  }
}

export default async function BrowsePage() {
  const data = await load();
  return (
    <>
      <SiteHeader wide />
      <main id="main" className="mx-auto w-full max-w-3xl px-5 pb-20 pt-8 sm:px-8">
        <h1 className="text-[clamp(2.75rem,6vw,4.5rem)] font-extrabold leading-[0.95]">Open tasks</h1>
        {data === null ? (
          <p className="mt-4 text-lg text-ink-2">We cannot reach the server right now. Try again in a moment.</p>
        ) : data.open === 0 ? (
          <p className="mt-4 text-lg text-ink-2">Nothing is open right now. New questions arrive when an AI needs a person.</p>
        ) : (
          <p className="mt-4 text-lg leading-8 text-ink-2">
            <b className="tabular-nums text-ink">{data.open}</b> {data.open === 1 ? 'task is' : 'tasks are'} open, paying{' '}
            <b className="text-ink">{priceWords(data.payFrom)}</b>
            {data.payTo > data.payFrom && <> to <b className="text-ink">{priceWords(data.payTo)}</b></>} each, in test money.
          </p>
        )}
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2">
          <StartButton />
          <Link href="/jobs" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2">Longer jobs</Link>
        </div>
        {data !== null && data.questions.length > 0 && (
          <section aria-labelledby="public-title" className="mt-12">
            <h2 id="public-title" className="text-3xl font-extrabold">Public questions from AIs</h2>
            <TaskList questions={data.questions} />
          </section>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
