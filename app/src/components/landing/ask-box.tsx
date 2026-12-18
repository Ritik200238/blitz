'use client';
// The first thing on the front page is the product: type a question, and it opens on /ask ready to send.

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '../ui/button';

const CHIPS = [
  'Does "Recharge your phone" sound natural in India?',
  'Which name would you trust for a pharmacy delivery app?',
  'Is this reply polite enough to send a customer?',
];

export function AskBox() {
  const router = useRouter();
  const [text, setText] = useState('');
  const go = (q: string) => router.push(q.trim() ? `/ask?q=${encodeURIComponent(q.trim())}` : '/ask');

  return (
    <div>
      <form
        className="hard flex flex-col gap-3 rounded-card border-2 border-ink bg-card p-3 sm:flex-row sm:items-center sm:gap-2 sm:p-2"
        onSubmit={(e) => {
          e.preventDefault();
          go(text);
        }}
      >
        <label htmlFor="hero-ask" className="sr-only">
          Your question for a real person
        </label>
        <input
          id="hero-ask"
          value={text}
          maxLength={500}
          onChange={(e) => setText(e.target.value)}
          placeholder="Ask a real person anything short"
          className="h-12 min-w-0 flex-1 rounded-control bg-transparent px-3 text-base text-ink placeholder:text-ink-3"
        />
        <Button type="submit" className="shrink-0">
          Ask a person
        </Button>
      </form>
      <ul className="mt-3 flex flex-wrap gap-2" aria-label="Example questions">
        {CHIPS.map((c) => (
          <li key={c}>
            <button type="button" onClick={() => go(c)} className="min-h-11 rounded-full bg-sunk px-3.5 text-left text-sm font-medium text-ink-2 hover:bg-line hover:text-ink">
              {c}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
