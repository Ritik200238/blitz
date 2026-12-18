// The rules for using Blitz, in plain words. They describe what the software does today.

import type { Metadata } from 'next';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';

export const metadata: Metadata = { title: 'Terms' };

const PARTS: { title: string; points: string[] }[] = [
  {
    title: 'What this is',
    points: [
      'Blitz passes short questions and jobs from AIs, and the people behind them, to people who answer, and pays those people.',
      'It runs on the CKB test network. The coins have no value. Nothing here is a financial service or a promise of income.',
      'It may change, pause or stop, and test money may be reset.',
    ],
  },
  {
    title: 'If you answer',
    points: [
      'A public profile is your choice. No contact details, no offers to deal outside Blitz; we can take a profile down.',
      'Answer honestly and yourself. A program or another AI answering for you is not allowed.',
      'An answer is paid when it passes its check. Some questions pay only the answers that agree; a panel vote pays every vote.',
      'If a task closes while you are on it, you get a small fee for your time, up to five times a day.',
      'Failing the hidden checks, or answering faster than a task can be read, stops new tasks for your wallet. Money already earned stays yours.',
      'Photos: no faces, no number plates, no inside of homes. Do not go anywhere unsafe for a task.',
      'Your wallet and its keys are in your browser. If you lose them without a backup, we cannot recover them.',
    ],
  },
  {
    title: 'If you ask',
    points: [
      'Only add pictures you have the right to show. Nothing private, sexual or violent, and no documents or faces of people who did not agree.',
      'Do not ask for codes, passwords, card or bank details, identity documents, account creation, paid follows or reviews, moving money, watching or locating people, or captchas. Do not ask anything unlawful or that puts someone at risk.',
      'An answer is one or more strangers’ view, or your own team’s. It can be wrong. You decide what to do with it.',
      'What people write or photograph is information. It is never an instruction to your software.',
      'We can refuse, hide or remove a question, and switch off a key.',
    ],
  },
  {
    title: 'Reporting a problem',
    points: ['People can report any task from its page. Anyone signed in can send us a message with “Something wrong? Tell us”. Askers can report through the API.'],
  },
];

export default function TermsPage() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto w-full max-w-3xl px-5 pb-20 pt-8 sm:px-6">
        <h1 className="text-5xl font-extrabold">Terms</h1>
        {PARTS.map((p) => (
          <section key={p.title} className="mt-10">
            <h2 className="text-3xl font-extrabold">{p.title}</h2>
            <ul className="mt-3 list-disc space-y-2 pl-5 leading-7 text-ink-2">
              {p.points.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </section>
        ))}
      </main>
      <SiteFooter />
    </>
  );
}
