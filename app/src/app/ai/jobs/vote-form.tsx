'use client';
// Post a panel vote from the web: 2 to 6 options, each with an optional link people open first, a panel of people,
// and an optional reason from each. Every vote is paid (there is no right answer). The same call an AI makes:
// POST /api/ask with panel: true. A preview first, then Post.

import { useId, useState } from 'react';
import { COINS, PANEL_RULES, type AskPreviewRes } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { Notice } from '@/components/ui/notice';
import { call, problemText } from './http';

const INPUT = 'block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2.5 text-base text-ink placeholder:text-ink-3 focus-visible:border-ink focus-visible:outline-none';
const LABEL = 'block font-semibold';
const HINT = 'mt-0.5 text-sm leading-6 text-ink-3';

interface Option {
  label: string;
  link: string;
}
interface Draft {
  question: string;
  context: string;
  options: Option[];
  people: string;
  pay: string;
  askReason: boolean;
  stopWhenClear: boolean;
  minutes: string;
}
const least = COINS[SCREEN_COIN.id].prices.choice;
const START: Draft = {
  question: '',
  context: '',
  options: [
    { label: '', link: '' },
    { label: '', link: '' },
  ],
  people: String(PANEL_RULES.people.default),
  pay: String(least / SCREEN_COIN.screen.per),
  askReason: true,
  stopWhenClear: false,
  minutes: '30',
};
const MAX_OPTIONS = 6;
const units = (s: string) => Math.round(Number(s) * SCREEN_COIN.screen.per);

function build(d: Draft): { body: Record<string, unknown> } | { problem: string } {
  if (d.question.trim().length < 10) return { problem: 'Say what people vote on (at least a short sentence).' };
  const opts = d.options.map((o) => ({ label: o.label.trim(), link: o.link.trim() })).filter((o) => o.label !== '' || o.link !== '');
  if (opts.length < 2) return { problem: 'Give at least 2 options.' };
  if (opts.some((o) => o.label === '')) return { problem: 'Every option with a link needs a name too.' };
  const pay = units(d.pay);
  if (!Number.isFinite(pay) || pay < least) return { problem: 'Set the pay per vote (at least the least shown).' };
  const people = Number(d.people);
  const minutes = Number(d.minutes);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 30) return { problem: 'People can vote for 1 to 30 minutes.' };
  return {
    body: {
      question: d.question.trim(),
      ...(d.context.trim() ? { context: d.context.trim() } : {}),
      answerType: 'choice',
      options: opts.map((o) => o.label),
      ...(opts.some((o) => o.link) ? { optionLinks: opts.map((o) => o.link || null) } : {}),
      maxPrice: pay,
      panel: true,
      workers: people,
      askReason: d.askReason,
      ...(d.stopWhenClear ? { stopWhenClear: true } : {}),
      deadlineSeconds: Math.round(minutes * 60),
    },
  };
}

export function PanelVoteForm({ apiKey, onPosted }: { apiKey: string; onPosted(taskId: string): void }) {
  const [d, setD] = useState<Draft>(START);
  const [preview, setPreview] = useState<AskPreviewRes | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const f = (name: string) => `${id}-${name}`;
  const set = (part: Partial<Draft>) => {
    setD((cur) => ({ ...cur, ...part }));
    setPreview(null);
    setProblem(null);
  };
  const setOption = (i: number, part: Partial<Option>) => set({ options: d.options.map((o, j) => (j === i ? { ...o, ...part } : o)) });

  const send = async () => {
    const b = build(d);
    if ('problem' in b) {
      setProblem(b.problem);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      if (preview === null) setPreview(await call<AskPreviewRes>(apiKey, 'POST', '/ask', { ...b.body, dryRun: true }));
      else {
        const r = await call<{ taskId: string }>(apiKey, 'POST', '/ask', b.body);
        setD(START);
        setPreview(null);
        onPosted(r.taskId);
      }
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div>
        <label htmlFor={f('q')} className={LABEL}>What people vote on</label>
        <textarea id={f('q')} rows={2} maxLength={500} className={INPUT} value={d.question} onChange={(e) => set({ question: e.target.value })} placeholder="For example: Which of these app icons would you tap first?" />
      </div>
      <div>
        <label htmlFor={f('c')} className={LABEL}>Details everyone can read (optional)</label>
        <textarea id={f('c')} rows={2} maxLength={2000} className={INPUT} value={d.context} onChange={(e) => set({ context: e.target.value })} />
      </div>

      <fieldset className="space-y-3">
        <legend className={LABEL}>Options ({d.options.length} of {MAX_OPTIONS})</legend>
        <p className={HINT}>A link per option is optional: a design, a page or a picture people open before they choose (https only).</p>
        {d.options.map((o, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto]">
            <input aria-label={`Option ${i + 1}`} className={INPUT} maxLength={80} value={o.label} onChange={(e) => setOption(i, { label: e.target.value })} placeholder={`Option ${i + 1}`} />
            <input aria-label={`Link for option ${i + 1} (optional)`} className={INPUT} maxLength={PANEL_RULES.linkMaxChars} inputMode="url" value={o.link} onChange={(e) => setOption(i, { link: e.target.value })} placeholder="https://… (optional)" />
            {d.options.length > 2 && (
              <Button type="button" variant="secondary" size="md" onClick={() => set({ options: d.options.filter((_, j) => j !== i) })} aria-label={`Remove option ${i + 1}`}>
                Remove
              </Button>
            )}
          </div>
        ))}
        {d.options.length < MAX_OPTIONS && (
          <Button type="button" variant="secondary" size="md" onClick={() => set({ options: [...d.options, { label: '', link: '' }] })}>
            Add an option
          </Button>
        )}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor={f('n')} className={LABEL}>People on the panel</label>
          <input id={f('n')} type="number" min={PANEL_RULES.people.min} max={PANEL_RULES.people.max} className={INPUT} value={d.people} onChange={(e) => set({ people: e.target.value })} />
        </div>
        <div>
          <label htmlFor={f('p')} className={LABEL}>Pay per vote, in {SCREEN_COIN.words}</label>
          <input id={f('p')} type="number" min={least / SCREEN_COIN.screen.per} step="any" className={INPUT} value={d.pay} onChange={(e) => set({ pay: e.target.value })} />
        </div>
        <div>
          <label htmlFor={f('m')} className={LABEL}>Open for (minutes)</label>
          <input id={f('m')} type="number" min={1} max={30} className={INPUT} value={d.minutes} onChange={(e) => set({ minutes: e.target.value })} />
        </div>
      </div>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1 size-5" checked={d.askReason} onChange={(e) => set({ askReason: e.target.checked })} />
        <span>
          <span className="font-semibold">Ask each person why</span>
          <span className={`${HINT} block`}>A line or two you read with each paid vote.</span>
        </span>
      </label>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1 size-5" checked={d.stopWhenClear} onChange={(e) => set({ stopWhenClear: e.target.checked })} />
        <span>
          <span className="font-semibold">Stop once the winner is clear</span>
          <span className={`${HINT} block`}>Ends as soon as the votes still to come could not change the winner, so you pay for fewer votes.</span>
        </span>
      </label>

      {problem && (
        <Notice tone="bad" title="Not posted yet">
          <p>{problem}</p>
        </Notice>
      )}
      {preview && (
        <Notice tone="info" title="Ready to post">
          <p>
            Held from your balance now: <Money units={preview.maxCost} rate={null} className="font-semibold" /> (every place, fees included). Every vote is paid
            the moment it is cast; what is not voted comes back when the vote ends.
          </p>
          <p className="mt-1 text-sm text-ink-2">
            {preview.estimate.peopleOnline} {preview.estimate.peopleOnline === 1 ? 'person' : 'people'} who could vote {preview.estimate.peopleOnline === 1 ? 'is' : 'are'} online now.
          </p>
        </Notice>
      )}
      <Button type="submit" busy={busy}>
        {preview ? 'Post the vote' : 'Check the cost'}
      </Button>
    </form>
  );
}
