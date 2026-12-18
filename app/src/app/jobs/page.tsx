// Written work and jobs anyone can look at before joining.

import type { Metadata } from 'next';
import Link from 'next/link';
import { Page } from '@/components/page';
import { JOB_PRESET_NAMES, LANGUAGES, type OpenJobsRes } from '@/lib/contract';
import { countryName } from '@/lib/countries';
import { engineGet } from '@/lib/engine';
import { priceWords } from '@/lib/format';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Jobs', description: 'Paid jobs open on Blitz right now.' };

export default async function JobsPage() {
  const data = await engineGet<OpenJobsRes>('/open-jobs');
  return (
    <Page title="Jobs" lead="Longer work than a tap: writing, photos, visits, recordings. Paid in test money.">
      {data === null ? (
        <p className="mt-6 text-ink-2">We cannot reach the server right now. Try again in a moment.</p>
      ) : data.jobs.length === 0 ? (
        <p className="mt-6 text-ink-2">
          No job is open right now. <Link href="/browse" className="font-semibold underline underline-offset-2">See the quick tasks</Link>.
        </p>
      ) : (
        <ul className="mt-6 space-y-4">
          {data.jobs.map((j) => (
            <li key={j.taskId} className="flex flex-wrap items-center justify-between gap-4 rounded-card border-2 border-ink bg-card p-5">
              <div className="min-w-0 flex-1">
                <h2 dir="auto" className="break-words text-xl font-extrabold">{j.title}</h2>
                <p className="text-sm text-ink-3">
                  {[j.preset && j.preset !== 'panel_vote' ? JOB_PRESET_NAMES[j.preset] : 'Job', j.places > 1 ? `${j.places} places` : null, j.language ? `${LANGUAGES[j.language].name} speakers` : null, j.country ? `people in ${countryName(j.country)}` : null].filter(Boolean).join(' · ')}
                </p>
              </div>
              <p className="font-bold tabular-nums">
                {priceWords(j.pay)}
                {j.hourly && ' an hour'}
              </p>
              <Link href={`/tasks?open=${encodeURIComponent(j.taskId)}`} className="inline-flex min-h-11 items-center rounded-full bg-brand px-5 font-bold text-on-brand">
                {j.apply ? 'Apply' : 'Start'}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-6 text-sm text-ink-3">New here? Starting a job first sets up your wallet and a short check, which takes about a minute.</p>
    </Page>
  );
}
