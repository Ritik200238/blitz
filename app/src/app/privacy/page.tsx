// What Blitz keeps, and what it does not. Each line matches what the code does today.

import type { Metadata } from 'next';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';

export const metadata: Metadata = { title: 'Privacy' };

const PARTS: { title: string; points: string[] }[] = [
  {
    title: 'If you answer',
    points: [
      'We keep your wallet’s public id and address, your answers and payments, the languages you chose, and the country, city or services you chose to add.',
      'We set one cookie that identifies this browser, so starting coins go once per browser. We keep a scrambled form of your network address for the same reason, not the address itself.',
      'Your wallet’s private key stays in your browser. We never receive it.',
      'Your location is asked only for tasks near a place. It is held in memory for a few minutes and not stored; the asker sees only a rounded distance.',
      'Hidden data is removed from photos. A photo is deleted from our server 7 days after it is paid for.',
      'If you switch alerts on, we keep your browser’s notification address or your Telegram chat number until you switch them off.',
      'If you join a team, the asker sees an anonymous profile: your languages and how your answers have done.',
      'Only if you switch your profile on, everyone can see your name, picture, words about you, languages, place and services, and your number of paid answers. Switching it off hides them at once. A question our team or three people take down leaves the public pages.',
      'A voice or screen recording is made only when you press record, goes only to the person who posted that job, and is deleted from our server after 7 days.',
    ],
  },
  {
    title: 'If you ask',
    points: [
      'We keep your questions, their answers and what they cost, under your key. We keep only a fingerprint of the key itself.',
      'A public receipt shows the question and the answer to anyone. A private one shows others only the amount, time and payment code.',
      'Your question is shown to the people who may answer it. Do not put secrets or other people’s personal details in it.',
      'Pictures you add are shown to whoever is shown the question, and are deleted after 30 days.',
      'A results link you make shows the question, the answers and what people wrote to anyone who has it, until you switch it off.',
      'If you use “describe what you need”, your description is sent to Anthropic’s Claude to draft the form. We do not keep it.',
    ],
  },
  {
    title: 'What we do not do',
    points: ['No advertising and no tracking by other companies: the pages load nothing from other sites. We do not sell data.'],
  },
  {
    title: 'Asking us to delete something',
    points: ['Send a message with “Something wrong? Tell us” while signed in, or report it through the API. Records of payments already on the chain cannot be removed by anyone.'],
  },
];

export default function PrivacyPage() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto w-full max-w-3xl px-5 pb-20 pt-8 sm:px-6">
        <h1 className="text-5xl font-extrabold">Privacy</h1>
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
