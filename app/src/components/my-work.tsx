'use client';
// My written work: each piece and where it stands (waiting for the AI, rewrite asked, approved and paid, turned
// down), the AI's note, a short chat with the AI on that task, and a way to dispute a rejection. Shown on the
// tasks page only when the person has written or applied for something.

import { useCallback, useEffect, useId, useState } from 'react';
import { WORK_RULES, type MyWorkView } from '@/lib/contract';
import { api, failureMessage } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button } from './ui/button';
import { Money } from './ui/money';
import { LocalTime } from './local-time';
import { TEXTAREA } from './write-pad';

const REFRESH_MS = 10_000;

const STATE: Record<MyWorkView['state'], { words: string; tone: string }> = {
  writing: { words: 'You are writing it', tone: 'bg-sunk text-ink-2' },
  applied: { words: 'Applied: waiting for the AI', tone: 'bg-wait-soft text-ink' },
  accepted: { words: 'Accepted: you can start', tone: 'bg-money-soft text-ink' },
  standby: { words: 'Backup: you move up if a place frees', tone: 'bg-wait-soft text-ink' },
  declined: { words: 'Not picked this time', tone: 'bg-sunk text-ink-2' },
  ended: { words: 'The task ended before you wrote', tone: 'bg-sunk text-ink-2' },
  review: { words: 'Sent: the AI is reading it', tone: 'bg-wait-soft text-ink' },
  redo: { words: 'The AI asks for one change', tone: 'bg-wait-soft text-ink' },
  approved: { words: 'Approved and paid', tone: 'bg-money-soft text-ink' },
  rejected: { words: 'Turned down', tone: 'bg-bad-soft text-ink' },
  disputed: { words: 'Disputed: our team is deciding', tone: 'bg-wait-soft text-ink' },
};

/** Work that still needs the person, or is still being decided. The rest is history, folded away. */
const isActive = (w: MyWorkView) =>
  w.state === 'writing' || w.state === 'applied' || w.state === 'accepted' || w.state === 'standby' || w.state === 'review' || w.state === 'redo' || w.state === 'disputed' || w.disputeUntil !== null;

export function MyWork({ rate }: { rate: number | null }) {
  const { withSession } = useSession();
  const [work, setWork] = useState<MyWorkView[] | null>(null);

  const load = useCallback(async () => {
    try {
      setWork((await withSession(() => api.myWork())).work);
    } catch {
      // The tasks list says when the server cannot be reached; this panel just keeps what it had.
    }
  }, [withSession]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (!work || work.length === 0) return null;
  // The tasks page is for finding the next task: finished work is one folded line, so it never pushes the list down.
  const active = work.filter(isActive);
  const done = work.filter((w) => !isActive(w));
  const finished = done.length > 0 && (
    <details className={active.length > 0 ? 'mt-3 border-t-2 border-line pt-3' : ''}>
      <summary className="hit cursor-pointer text-sm font-semibold text-ink-2 hover:text-ink">
        {active.length > 0 ? 'Finished' : 'Your finished written work'} ({done.length})
      </summary>
      <ul className="mt-2 divide-y-2 divide-line">
        {done.map((w) => (
          <WorkItem key={w.taskId} item={w} rate={rate} onChanged={load} />
        ))}
      </ul>
    </details>
  );
  if (active.length === 0) return <section aria-label="Your finished written work">{finished}</section>;
  return (
    <section aria-labelledby="my-work-title" className="rounded-card border-2 border-ink bg-card p-4 shadow-[5px_5px_0_var(--ink)] sm:p-5">
      <h2 id="my-work-title" className="text-xl font-extrabold">
        Your written work
      </h2>
      <ul className="mt-3 divide-y-2 divide-line">
        {active.map((w) => (
          <WorkItem key={w.taskId} item={w} rate={rate} onChanged={load} />
        ))}
      </ul>
      {finished}
    </section>
  );
}

function WorkItem({ item, rate, onChanged }: { item: MyWorkView; rate: number | null; onChanged(): Promise<void> }) {
  const { withSession } = useSession();
  const [open, setOpen] = useState(isActive(item) && (item.state === 'redo' || item.messages.some((m) => m.from === 'ai')));
  const [message, setMessage] = useState('');
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState<'message' | 'dispute' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = { message: useId(), why: useId() };
  // A dispute our team decided says so: paid by our decision, or the rejection kept.
  const s =
    item.dispute?.state === 'paid'
      ? { words: 'Paid after our team reviewed it', tone: 'bg-money-soft text-ink' }
      : item.dispute?.state === 'kept'
        ? { words: 'Turned down: our team agreed with the AI', tone: 'bg-bad-soft text-ink' }
        : item.shift && item.state === 'writing'
          ? { words: item.shift.ended ? 'Shift over: send your report' : 'On shift: paid at each check-in', tone: 'bg-money-soft text-ink' }
          : STATE[item.state];

  const act = async (kind: 'message' | 'dispute') => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'message') {
        await withSession(() => api.sendMessage(item.taskId, message.trim()));
        setMessage('');
      } else {
        await withSession(() => api.disputeTask(item.taskId, why.trim()));
        setWhy('');
      }
      await onChanged();
    } catch (e) {
      setError(failureMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="py-4 first:pt-1 last:pb-1">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <p dir="auto" className="min-w-0 flex-1 break-words font-bold leading-6">{item.question}</p>
        <Money units={item.price} rate={rate} unit="short" className="shrink-0 font-black text-brand" />
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className={`rounded-full px-2.5 py-0.5 font-semibold ${s.tone}`}>{s.words}</span>
        {item.submittedAt !== null && (
          <span className="text-ink-3">
            sent <LocalTime ms={item.submittedAt} style="short" />
          </span>
        )}
        {item.receiptId && (
          <a href={`/receipt/${item.receiptId}`} className="hit font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
            Receipt
          </a>
        )}
      </p>

      {item.note && (
        <div className="mt-3 rounded-control bg-sunk p-3">
          <p className="text-sm font-semibold text-ink-3">
            {item.state === 'redo' || item.state === 'writing' ? 'What the AI asks you to change' : item.dispute ? 'Why the AI turned it down' : 'The AI’s reason'}
          </p>
          <p dir="auto" className="mt-1 whitespace-pre-line break-words leading-7">{item.note}</p>
        </div>
      )}
      {item.dispute?.note && (
        <div className="mt-2 rounded-control bg-sunk p-3">
          <p className="text-sm font-semibold text-ink-3">What our team decided</p>
          <p dir="auto" className="mt-1 whitespace-pre-line break-words leading-7">{item.dispute.note}</p>
        </div>
      )}
      {item.state === 'redo' && (
        <p className="mt-2 text-sm leading-6 text-ink-2">The task is back in your list below. Open it to write your new version; you get one rewrite.</p>
      )}
      {item.state === 'accepted' && <p className="mt-2 text-sm leading-6 text-ink-2">Find it in your list below and open it to start writing.</p>}
      {item.shift && (
        <p className="mt-2 text-sm leading-6 text-ink-2">
          Shift: {item.shift.checkIns.length} of {item.shift.slots} check-ins paid,{' '}
          <Money units={item.shift.paidSoFar} rate={rate} className="font-semibold text-money" /> so far.
          {!item.shift.ended && item.shift.nextFrom !== null && (
            <>
              {' '}Next check-in from <LocalTime ms={item.shift.nextFrom} style="short" />: open the job in your list below.
            </>
          )}
        </p>
      )}
      {item.claims && item.claims.length > 0 && (
        <ul className="mt-2 space-y-1 text-sm text-ink-2" aria-label="Your claims">
          {item.claims.map((c) => (
            <li key={c.claimId}>
              {c.kind === 'expense' ? 'Money back' : 'Bonus'} <Money units={c.claimed} rate={rate} unit="short" />:{' '}
              {c.state === 'claimed' ? 'waiting for the AI' : c.state === 'approved' ? <>paid <Money units={c.approved ?? 0} rate={rate} unit="short" /></> : `declined${c.reason ? ` (${c.reason})` : ''}`}
            </li>
          ))}
        </ul>
      )}

      {item.disputeUntil !== null && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (why.trim()) void act('dispute');
          }}
        >
          <label htmlFor={ids.why} className="text-sm font-semibold">
            Think this was unfair? Tell our team why (until <LocalTime ms={item.disputeUntil} style="short" />)
          </label>
          <textarea id={ids.why} rows={2} maxLength={WORK_RULES.noteMaxChars} value={why} onChange={(e) => setWhy(e.target.value)} className={`${TEXTAREA} mt-1 text-base leading-7`} />
          <Button type="submit" size="md" variant="secondary" className="mt-2" busy={busy === 'dispute'} disabled={!why.trim()}>
            Send to our team
          </Button>
        </form>
      )}

      <div className="mt-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="hit text-sm font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
        >
          {open ? 'Hide the chat with the AI' : item.messages.length > 0 ? `Chat with the AI (${item.messages.length})` : 'Ask the AI a question'}
        </button>
        {open && (
          <div className="mt-2 space-y-2">
            {item.messages.length > 0 && (
              <ol className="space-y-2" aria-label="Messages">
                {item.messages.map((m) => (
                  <li key={m.id} className={`max-w-[85%] rounded-control px-3 py-2 leading-6 ${m.from === 'ai' ? 'bg-sunk' : 'ml-auto bg-brand text-on-brand'}`}>
                    <span className="sr-only">{m.from === 'ai' ? 'The AI: ' : 'You: '}</span>
                    <span dir="auto" className="whitespace-pre-line break-words">{m.text}</span>
                  </li>
                ))}
              </ol>
            )}
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (message.trim()) void act('message');
              }}
            >
              <label htmlFor={ids.message} className="sr-only">
                Your message to the AI
              </label>
              <textarea
                id={ids.message}
                rows={1}
                maxLength={WORK_RULES.noteMaxChars}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="A question about the task"
                className={`${TEXTAREA} text-base leading-7`}
              />
              <Button type="submit" size="md" busy={busy === 'message'} disabled={!message.trim()}>
                Send
              </Button>
            </form>
          </div>
        )}
      </div>
      {error && <p className="mt-2 text-sm font-semibold text-bad">{error}</p>}
    </li>
  );
}
