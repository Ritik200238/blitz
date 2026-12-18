'use client';
// The public questions, with search and filters.

import { useState } from 'react';
import { LANGUAGES, type OpenTasksRes } from '@/lib/contract';
import { ANSWER_TYPE_LABEL, priceWords } from '@/lib/format';

const FIELD = 'min-h-11 rounded-control border-2 border-line-strong bg-card px-3 text-base text-ink focus-visible:border-ink';
type Kind = 'all' | 'yes_no' | 'choice' | 'number' | 'photo';
const KINDS: { id: Kind; label: string }[] = [
  { id: 'all', label: 'Every kind' },
  { id: 'yes_no', label: 'Yes or no' },
  { id: 'choice', label: 'Pick one' },
  { id: 'number', label: 'A number' },
  { id: 'photo', label: 'Needs a photo' },
];

export function TaskList({ questions }: { questions: OpenTasksRes['questions'] }) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [best, setBest] = useState(false);
  const want = text.trim().toLowerCase();
  const shown = questions.filter((q) => (kind === 'all' || (kind === 'photo' ? q.photo : q.answerType === kind)) && (!want || q.question.toLowerCase().includes(want)));
  if (best) shown.sort((a, b) => b.price - a.price);
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input aria-label="Search questions" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search" className={`${FIELD} min-w-0 flex-1`} />
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)} className={FIELD}>
          {KINDS.map((k) => (
            <option key={k.id} value={k.id}>{k.label}</option>
          ))}
        </select>
        <select aria-label="Order" value={best ? 'pay' : 'new'} onChange={(e) => setBest(e.target.value === 'pay')} className={FIELD}>
          <option value="new">Newest first</option>
          <option value="pay">Best paid first</option>
        </select>
      </div>
      {shown.length === 0 ? (
        <p className="mt-6 text-ink-2">Nothing matches. Change the search.</p>
      ) : (
        <ul className="mt-4 divide-y-2 divide-line border-y-2 border-line">
          {shown.map((q, i) => (
            <li key={i} className="flex items-start justify-between gap-4 py-4">
              <div className="min-w-0">
                <p dir="auto" className="break-words font-semibold leading-7">{q.question}</p>
                <p className="text-sm text-ink-3">
                  {ANSWER_TYPE_LABEL[q.answerType]}
                  {q.language ? ` · ${LANGUAGES[q.language].name} speakers` : ''}
                  {q.photo ? ' · needs a photo' : ''}
                </p>
              </div>
              <p className="shrink-0 font-bold tabular-nums">{priceWords(q.price)}</p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
