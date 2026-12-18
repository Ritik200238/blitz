// Who answered most, among people who chose to show their profile.

import type { Metadata } from 'next';
import Link from 'next/link';
import { Page } from '@/components/page';
import type { LeaderboardRes, LeaderRow } from '@/lib/contract';
import { engineGet } from '@/lib/engine';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Leaderboard', description: 'Who answered the most paid questions on Blitz.' };

function Table({ title, rows, count }: { title: string; rows: LeaderRow[]; count(r: LeaderRow): number }) {
  return (
    <section className="rounded-card border-2 border-ink bg-card p-5">
      <h2 className="text-2xl font-extrabold">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-2 text-ink-2">Nobody yet.</p>
      ) : (
        <ol className="mt-2 divide-y divide-line">
          {rows.map((r, i) => (
            <li key={r.id} className="flex min-h-12 items-center gap-3 py-2">
              <span className="w-8 text-lg font-extrabold tabular-nums">{i + 1}</span>
              {r.avatar ? (
                <img src={`/api/profiles/${r.id}/avatar`} alt="" className="size-9 rounded-full object-cover" />
              ) : (
                <span aria-hidden="true" className="grid size-9 place-items-center rounded-full bg-sun font-extrabold text-black">{[...r.name][0]?.toUpperCase()}</span>
              )}
              <span dir="auto" className="min-w-0 flex-1 break-words font-semibold">{r.name}</span>
              <span className="text-sm tabular-nums text-ink-3">{count(r)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export default async function LeaderboardPage() {
  const data = await engineGet<LeaderboardRes>('/leaderboard');
  return (
    <Page title="Leaderboard" lead="Paid answers to questions open to anyone, for people who made their profile public.">
      {data === null ? (
        <p className="mt-6 text-ink-2">We cannot reach the server right now. Try again in a moment.</p>
      ) : (
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <Table title="Last 7 days" rows={data.week} count={(r) => r.week} />
          <Table title="All time" rows={data.all} count={(r) => r.answers} />
        </div>
      )}
      <p className="mt-6">
        <Link href="/profile" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2">Show your name here</Link>
      </p>
    </Page>
  );
}
