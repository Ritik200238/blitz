// A question's results, for whoever the asker sent the link to. Not listed anywhere and not for search engines.

import type { Metadata } from 'next';
import Link from 'next/link';
import { Chart, imageUrl, Reasons } from '@/components/charts';
import { Page } from '@/components/page';
import type { ReportRes } from '@/lib/contract';
import { engineGet } from '@/lib/engine';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Results', description: 'What people answered.', robots: { index: false, follow: false } };

export default async function ReportPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await engineGet<ReportRes>(`/report/${encodeURIComponent(token)}`);
  if (!r) {
    return (
      <Page title="Results" lead="This results link does not work. It may have been switched off, or our server cannot be reached just now.">
        <p className="mt-6">
          <Link href="/ask" className="font-semibold underline underline-offset-2">Ask your own question</Link>
        </p>
      </Page>
    );
  }
  const robots = r.demo.filter(Boolean).length;
  return (
    <Page title="Results" lead={`${r.answers.length} paid ${r.answers.length === 1 ? 'answer' : 'answers'}${r.done ? '' : ' so far'}, asked ${new Date(r.createdAt).toISOString().slice(0, 10)}.`}>
      <section className="hard mt-8 space-y-4 rounded-card border-2 border-ink bg-card p-5 sm:p-6">
        {r.context && <p dir="auto" className="whitespace-pre-line break-words rounded-control bg-sunk p-4">{r.context}</p>}
        {r.image && r.format !== 'tap' && <img src={imageUrl(r.image)} alt="The picture people were asked about" className="max-h-96 rounded-control border border-line" />}
        <h2 dir="auto" className="break-words text-2xl font-extrabold leading-tight">{r.question}</h2>
        {r.glance && <p className="text-sm text-ink-3">People saw the picture for 5 seconds, then answered from memory.</p>}
        {robots > 0 && (
          <p className="rounded-control bg-wait-soft p-3 text-sm font-semibold text-wait">
            {robots === r.demo.length ? 'Our demo robot answered: these are not real opinions.' : `${robots} of these answers came from our demo robot, not a person.`}
          </p>
        )}
        <Chart data={r} />
        {r.confidence !== null && <p className="font-semibold">{Math.round(r.confidence * 100)}% sure</p>}
        <Reasons reasons={r.reasons} />
      </section>
      <p className="mt-6">
        <Link href="/ask" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2">Ask your own question</Link>
      </p>
    </Page>
  );
}
