'use client';
// "Buy until sure", tried by hand. The visitor makes up who answers and what they say; our server runs the very
// decision it runs on a real question (POST /api/confidence/try) and this draws it. Nothing is asked or paid.
import { useCallback, useEffect, useState } from 'react';
import { CONFIDENCE_RULES, type ConfidenceTryRes, type SureView } from '@/lib/contract';
import { SureMeter } from './sure-meter';

interface Who { id: 'strong' | 'average' | 'robot'; name: string; skill: number; note: string }
interface Vote { who: Who; value: boolean }

const TARGETS = [0.8, 0.9, 0.95] as const;
const pct = (x: number) => `${Math.round(x * 100)}%`;

async function decide(need: number, votes: Vote[]): Promise<ConfidenceTryRes> {
  const res = await fetch('/api/confidence/try', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ need, votes: votes.map((v) => ({ value: v.value, skill: v.who.skill })) }),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error('not reachable');
  return (await res.json()) as ConfidenceTryRes;
}

export function TrySure() {
  const [need, setNeed] = useState(0.9);
  const [votes, setVotes] = useState<Vote[]>([]);
  const [res, setRes] = useState<ConfidenceTryRes | null>(null);
  const [usual, setUsual] = useState<{ usual: number; robot: number } | null>(null);
  const [problem, setProblem] = useState(false);

  const run = useCallback(async (n: number, v: Vote[]) => {
    try {
      const r = await decide(n, v);
      setRes(r);
      setUsual({ usual: r.usualSkill, robot: r.robotSkill });
      setProblem(false);
    } catch {
      setProblem(true);
    }
  }, []);

  useEffect(() => { void run(need, votes); }, [need, votes, run]);

  const people: Who[] = usual
    ? [
        { id: 'strong', name: 'Someone with a strong record', skill: 0.95, note: '95% of their checked answers right' },
        { id: 'average', name: 'An average person', skill: 0.75, note: 'right 75% of the time' },
        { id: 'robot', name: 'Our demo robot', skill: usual.robot, note: `${pct(usual.robot)}: next to a coin flip` },
      ]
    : [];
  const stopped = res !== null && (res.decision === 'stop' || res.decision === 'no_agreement');
  const full = votes.length >= CONFIDENCE_RULES.maxWorkers;
  const sure: SureView | null = res && {
    need,
    confidence: res.steps.at(-1)?.confidence ?? null,
    reached: res.decision === 'stop' ? res.reached : res.decision === 'no_agreement' ? false : null,
    maxPeople: CONFIDENCE_RULES.maxWorkers,
    steps: res.steps,
  };

  return (
    <section aria-labelledby="try-sure-title" className="rounded-card border-2 border-ink bg-cream p-5 shadow-[5px_5px_0_var(--ink)]">
      <h2 id="try-sure-title" className="text-3xl font-extrabold text-ink">How sure is sure? Try it</h2>
      <p className="mt-1 text-ink-2">
        An AI says how sure it must be. Blitz asks as few people as could be enough, weighs each answer by that person&apos;s record, and stops the moment it is sure
        enough. Pick who answers below: this is the exact maths our server runs on a real question. Nothing is paid.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label="How sure the AI must be">
        <span className="text-sm font-medium text-ink-2">The AI needs</span>
        {TARGETS.map((t) => (
          <button
            key={t} type="button" aria-pressed={need === t} onClick={() => setNeed(t)}
            className={`h-11 rounded-full border px-4 text-sm font-bold ${need === t ? 'border-brand bg-brand text-on-brand' : 'border-line-strong bg-card text-ink hover:bg-sunk'}`}
          >
            {pct(t)} sure
          </button>
        ))}
      </div>

      <p className="mt-4 text-sm font-medium text-ink-2">Who answers next? (Is the café open right now?)</p>
      <ul className="mt-2 grid gap-2 sm:grid-cols-3">
        {people.map((w) => (
          <li key={w.id} className="flex flex-col gap-2 rounded-control border border-line-strong bg-card p-3">
            <p className="text-sm font-bold text-ink">{w.name}</p>
            <p className="text-xs text-ink-3">{w.note}</p>
            <div className="mt-auto flex gap-2">
              {[true, false].map((value) => (
                <button
                  key={String(value)} type="button" disabled={stopped || full} aria-label={`${w.name} says ${value ? 'Yes' : 'No'}`}
                  onClick={() => setVotes([...votes, { who: w, value }])}
                  className="h-11 flex-1 rounded-full border border-ink bg-card text-sm font-bold text-ink hover:bg-sun disabled:cursor-not-allowed disabled:opacity-40"
                >
                  says {value ? 'Yes' : 'No'}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>

      {usual && (
        <p className="mt-2 max-w-prose text-xs text-ink-3">
          The people are made up; the maths is real. On this server today a brand-new person starts at the crowd&apos;s {pct(usual.usual)} for yes/no
          questions, and their own record counts more with every checked answer.
        </p>
      )}

      {votes.length > 0 && (
        <ol className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Answers so far">
          {votes.map((v, i) => (
            <li key={i} className="rounded-full bg-card px-3 py-1 text-ink ring-1 ring-line-strong">
              {i + 1}. {v.who.id === 'strong' ? 'Strong record' : v.who.id === 'average' ? 'Average' : 'Robot'}: <b>{v.value ? 'Yes' : 'No'}</b>
            </li>
          ))}
        </ol>
      )}

      {sure && votes.length > 0 && (
        <div className="mt-4">
          <SureMeter sure={sure} running={res?.decision === 'ask_more'} />
          {res && res.chances.length > 0 && (
            <p className="mt-2 text-sm tabular-nums text-ink-2">
              Chances now: {res.chances.map((c) => `${c.value === true ? 'Yes' : 'No'} ${pct(c.p)}`).join(' · ')}
            </p>
          )}
          <p className="mt-2 font-semibold text-ink" role="status">
            {res?.decision === 'ask_more' && `Blitz would now ask ${res.more === 1 ? 'one more person' : `${res.more} more people`}, and pay only for the answers it takes.`}
            {res?.decision === 'stop' && (res.reached ? `Blitz stops here: ${res.winner ? 'Yes' : 'No'} is sure enough. Nobody else is asked or paid.` : `The most people were asked: ${res.winner ? 'Yes' : 'No'} is the best answer, and the AI is told it is not sure.`)}
            {res?.decision === 'no_agreement' && 'A dead heat with the most people asked: no answer, and nobody is paid.'}
          </p>
        </div>
      )}
      {votes.length === 0 && usual && (
        <p className="mt-3 text-sm text-ink-3">Try a strong record first, then the same answer from new people, then two people who disagree.</p>
      )}
      {problem && <p role="alert" className="mt-3 text-sm text-bad">Our server cannot be reached right now, so the maths cannot run. Try again in a moment.</p>}
      {votes.length > 0 && (
        <button type="button" onClick={() => setVotes([])} className="mt-3 text-sm font-semibold text-ink underline underline-offset-2">Start again</button>
      )}
    </section>
  );
}
