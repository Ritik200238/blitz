// What a result looks like, for each kind of question. The numbers are made up to show the shapes, and say so.

import type { Metadata } from 'next';
import Link from 'next/link';
import { Chart, Reasons, type ResultData } from '@/components/charts';
import { Page } from '@/components/page';
import { multiCode, rankCode, tapCode } from '@/lib/contract';

export const metadata: Metadata = { title: 'Example results', description: 'What you get back from people: examples for each kind of question.' };

const data = (d: Partial<ResultData> & Pick<ResultData, 'answers'>): ResultData => ({
  answerType: 'number', format: null, options: null, image: null, optionImages: null, ...d,
});

const EXAMPLES: { title: string; question: string; kind: string; note: string; result: ResultData }[] = [
  {
    title: 'Translation check', kind: 'yes_no', question: 'Does this sentence sound natural in Brazilian Portuguese?', note: 'Three native speakers. Two agree.',
    result: data({ answerType: 'yes_no', answers: [true, true, false], reasons: [] }),
  },
  {
    title: 'Which headline', kind: 'panel', question: 'Which headline would make you try it?', note: 'A vote, with a reason from each person.',
    result: data({ answerType: 'choice', options: ['Get paid for your opinion', 'Answer. Earn. Done.'], answers: [0, 0, 1, 0, 1, 0, 0], reasons: ['It says what I get.', null, 'Short is better.', null, null, 'Clearer.', null] }),
  },
  {
    title: 'Screen rating', kind: 'rating', question: 'How easy is this screen to understand?', note: 'Stars from five people.',
    result: data({ format: 'rating', answers: [4, 5, 3, 4, 2], reasons: ['I did not see the button at first.'] }),
  },
  {
    title: 'Name test', kind: 'rank', question: 'Put these names in order, best first.', note: 'Average place of each name.',
    result: data({ format: 'rank', options: ['Blitz', 'Askly', 'Humanline'], answers: [rankCode([0, 1, 2]), rankCode([0, 2, 1]), rankCode([1, 0, 2]), rankCode([0, 1, 2])] }),
  },
  {
    title: 'Pick several', kind: 'multi', question: 'Which of these would stop you signing up?', note: 'Each person may pick more than one.',
    result: data({ format: 'multi', options: ['Asking for a card', 'Asking for a phone number', 'Too many steps'], answers: [multiCode([0]), multiCode([0, 2]), multiCode([1]), multiCode([0])] }),
  },
  {
    title: 'Where would you tap', kind: 'tap', question: 'You want to pay. Where do you tap first?', note: 'Every tap on the picture.',
    result: data({ format: 'tap', image: '/examples/checkout.svg', answers: [tapCode(0.5, 0.84), tapCode(0.47, 0.82), tapCode(0.55, 0.86), tapCode(0.8, 0.12), tapCode(0.52, 0.83)] }),
  },
];

export default function ExamplesPage() {
  return (
    <Page title="Example results" lead="The questions and numbers below are made up, to show what comes back. Real results come from your own question.">
      <ul className="mt-8 space-y-8">
        {EXAMPLES.map((e) => (
          <li key={e.title} className="rounded-card border-2 border-ink bg-card p-5 sm:p-6">
            <p className="text-sm font-bold text-ink-3">Example: {e.title}</p>
            <h2 className="mt-1 text-2xl font-extrabold leading-tight">{e.question}</h2>
            <p className="mb-4 mt-1 text-sm text-ink-2">{e.note}</p>
            <div className="max-w-md space-y-4">
              <Chart data={e.result} />
              <Reasons reasons={e.result.reasons} />
            </div>
            <p className="mt-4">
              <Link href={`/ask?kind=${e.kind}`} className="inline-flex min-h-11 items-center font-bold underline underline-offset-2">Ask one like this</Link>
            </p>
          </li>
        ))}
      </ul>
    </Page>
  );
}
