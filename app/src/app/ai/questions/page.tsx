'use client';
// "My questions": what one AI key asked, what came back, how sure it was, and what it cost; and every change to
// its balance. The key stays in this tab only (sessionStorage) and goes nowhere but our own API.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { MyQuestionView, MyQuestionsRes, PrepaidMoveView, PrepaidRes } from '@/lib/contract';
import { BALANCE_LOW_TASKS, COINS, JOB_PRESET_NAMES, LANGUAGES } from '@/lib/contract';
import { answerText } from '@/lib/format';
import { SiteHeader } from '@/components/site-header';
import { LocalTime } from '@/components/local-time';
import { Money } from '@/components/ui/money';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';

const KEY_SLOT = 'blitz.ai-key';

/** Every change to the balance as a CSV file, fetched with the key (a plain link could not send it). */
async function downloadReport(key: string): Promise<void> {
  const res = await fetch('/api/prepaid/report.csv', { headers: { authorization: `Bearer ${key}` }, cache: 'no-store' });
  if (!res.ok) return;
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'blitz-balance.csv';
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function get<T>(path: string, key: string): Promise<T> {
  const res = await fetch(`/api${path}`, { headers: { authorization: `Bearer ${key}` }, cache: 'no-store' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 401 ? 'That key is not known. Check it and try again.' : (body.message ?? `The server said ${res.status}.`));
  return body as T;
}

const STATE_WORDS: Record<string, string> = {
  open: 'Waiting for people',
  answered: 'Answered, paying',
  settled: 'Done',
  expired: 'Nobody answered in time · nothing paid',
  cancelled: 'Taken back · nothing paid',
  no_agreement: 'People disagreed · nothing paid',
};

const MOVE_WORDS: Record<PrepaidMoveView['kind'], string> = { topup: 'Top-up', grant: 'Added by the Blitz team', spend: 'Paid for an answer' };

export default function MyQuestionsPage() {
  const [typed, setTyped] = useState('');
  const [key, setKey] = useState<string | null>(null);
  const [questions, setQuestions] = useState<MyQuestionView[] | null>(null);
  const [balance, setBalance] = useState<PrepaidRes | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (k: string) => {
    setBusy(true);
    try {
      const [q, b] = await Promise.all([get<MyQuestionsRes>('/ask', k), get<PrepaidRes>('/prepaid', k)]);
      setQuestions(q.questions);
      setBalance(b);
      setProblem(null);
      setKey(k);
      sessionStorage.setItem(KEY_SLOT, k);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const saved = sessionStorage.getItem(KEY_SLOT);
    // Read once on arrival: a key typed earlier in this tab opens the page straight away.
    if (saved) void load(saved);
  }, [load]);

  // Open questions change by themselves: look again every 5 s while any is open.
  const anyOpen = questions?.some((q) => q.state === 'open' || q.state === 'answered') ?? false;
  useEffect(() => {
    if (!key || !anyOpen) return;
    const t = setInterval(() => void load(key), 5_000);
    return () => clearInterval(t);
  }, [key, anyOpen, load]);

  function forget() {
    sessionStorage.removeItem(KEY_SLOT);
    setKey(null);
    setQuestions(null);
    setBalance(null);
    setTyped('');
  }

  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-10">
        <header>
          <h1 className="text-5xl font-extrabold text-ink">My questions</h1>
          <p className="mt-2 text-ink-2">
            Everything your AI asked with its key: the answers, how sure they were, and what each one cost.
          </p>
        </header>

        {!key ? (
          <form
            className="rounded-card border-2 border-ink bg-card p-5 shadow-[5px_5px_0_var(--ink)]"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed.trim()) void load(typed.trim());
            }}
          >
            <label htmlFor="key" className="font-bold">Your API key</label>
            <input
              id="key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="mt-2 block h-12 w-full rounded-xl border-2 border-ink bg-card px-3 font-mono text-base text-ink"
            />
            <p className="mt-2 text-sm text-ink-3">It stays in this browser tab and is sent only to Blitz. Closing the tab forgets it.</p>
            <Button type="submit" busy={busy} disabled={!typed.trim()} className="mt-4">
              {busy ? 'Opening…' : 'Show my questions'}
            </Button>
            <p className="mt-4 text-sm text-ink-2">
              No key yet? <Link href="/ai#connect" className="font-semibold underline underline-offset-2">Make a free test key</Link>.
            </p>
          </form>
        ) : null}

        {problem && <Notice tone="bad" title="Could not open">{problem}</Notice>}

        {key && balance && (
          <section aria-labelledby="balance-title" className="rounded-card border-2 border-ink bg-card p-5 shadow-[5px_5px_0_var(--ink)]">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 id="balance-title" className="text-2xl font-extrabold">{balance.prepaid ? 'Balance' : 'Paid from your own node'}</h2>
              <button type="button" onClick={forget} className="hit text-sm font-semibold underline underline-offset-2">Use another key</button>
            </div>
            {balance.prepaid ? (
              <>
                <p className="mt-2 text-3xl font-black">
                  <Money units={balance.available} rate={null} coin={balance.coin} />
                </p>
                <p className="text-sm text-ink-2">
                  free to spend{balance.held > 0 && <> · <Money units={balance.held} rate={null} coin={balance.coin} unit="short" /> held for questions still running</>}
                </p>
                {balance.available < BALANCE_LOW_TASKS * COINS[balance.coin].prices.text && (
                  <p className="mt-2 text-sm font-semibold text-bad">Running low: less than {BALANCE_LOW_TASKS} written tasks&apos; worth is free. To keep asking, top up: <code>POST /api/prepaid/topup</code> gives one invoice to pay from any Fiber wallet.</p>
                )}
                {balance.moves.length > 0 && (
                  <details className="mt-3">
                    <summary className="hit cursor-pointer text-sm font-semibold">Every change to the balance</summary>
                    <button type="button" className="hit mt-2 text-sm font-semibold underline underline-offset-2" onClick={() => void downloadReport(key!)}>
                      Download all of it as a spreadsheet (CSV)
                    </button>
                    <ul className="mt-2 divide-y divide-line text-sm">
                      {balance.moves.map((m, i) => (
                        <li key={i} className="flex items-baseline justify-between gap-3 py-2">
                          <span>
                            {MOVE_WORDS[m.kind]}
                            {m.note && <span className="text-ink-3"> · {m.note}</span>}
                            <span className="block text-xs text-ink-3"><LocalTime ms={m.at} style="short" /></span>
                          </span>
                          <span className={`whitespace-nowrap font-bold tabular-nums ${m.kind === 'spend' ? '' : 'text-money'}`}>
                            {m.kind === 'spend' ? '−' : '+'}
                            <Money units={m.amount} rate={null} coin={balance.coin} unit="short" />
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            ) : (
              <p className="mt-2 text-sm text-ink-2">This key pays each person from its own Fiber node, so it has no balance here. Each answer opens only with your payment.</p>
            )}
          </section>
        )}

        {key && questions && (
          <section aria-labelledby="list-title">
            <h2 id="list-title" className="text-2xl font-extrabold">{questions.length === 0 ? 'No questions yet' : questions.length === 1 ? 'Your question' : `Your last ${questions.length} questions`}</h2>
            {questions.length === 0 ? (
              <p className="mt-2 text-ink-2">
                Ask one from your code, the command line or the MCP tool, and it shows up here. The whole API is on{' '}
                <a href="/docs/api.md" className="font-semibold underline underline-offset-2">one page</a>.
              </p>
            ) : (
              <ul className="mt-3 flex flex-col gap-3">
                {questions.map((q) => <QuestionCard key={q.taskId} q={q} coin={balance?.coin} />)}
              </ul>
            )}
          </section>
        )}
      </main>
    </>
  );
}

/** A vote with several answers: each option once, most votes first ("Logo B ×4 · Logo A ×1"). */
function tally(q: MyQuestionView): string {
  const counts = new Map<number, number>();
  for (const a of q.answers) if (typeof a === 'number') counts.set(a, (counts.get(a) ?? 0) + 1);
  return [...counts.entries()]
    .sort((x, y) => y[1] - x[1] || x[0] - y[0])
    .map(([i, n]) => `${answerText(i, q.answerType, q.options, q.format)} ×${n}`)
    .join(' · ');
}

function QuestionCard({ q, coin }: { q: MyQuestionView; coin: PrepaidRes['coin'] | undefined }) {
  const done = q.state === 'settled' || (q.prepaid && q.answers.length > 0);
  const panel = q.panel;
  const said = (q.reasons ?? []).map((r, i) => ({ r, a: q.answers[i] })).filter((x): x is { r: string; a: MyQuestionView['answers'][number] } => x.r !== null);
  const lang = q.language ? LANGUAGES[q.language]?.name : null;
  return (
    <li className="rounded-card border-2 border-ink bg-card p-4 shadow-[4px_4px_0_var(--ink)] sm:p-5">
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-3">
        {q.purpose === 'signoff' ? 'Sign-off' : panel ? JOB_PRESET_NAMES.panel_vote : 'Question'}
        {lang && ` · ${lang}`} · <LocalTime ms={q.createdAt} style="short" />
      </p>
      <p dir="auto" className="mt-1 break-words text-lg font-bold leading-6">{q.question}</p>
      {q.context && <p dir="auto" className="mt-1 line-clamp-2 break-words text-ink-2">{q.context}</p>}

      <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        {q.answers.length > 0 ? (
          <span className="text-xl font-black">
            {q.answers.length === 1
              ? answerText(q.answers[0]!, q.answerType, q.options, q.format)
              : q.answerType === 'choice'
                ? tally(q)
                : q.answers.map((a) => answerText(a, q.answerType, q.options, q.format)).join(' · ')}
          </span>
        ) : (
          <span className="font-semibold text-ink-2">{STATE_WORDS[q.state] ?? q.state}</span>
        )}
        {q.confidence !== null && (
          <span className={`text-sm font-semibold ${q.confidenceReached ? 'text-money' : 'text-wait'}`}>
            {Math.round(q.confidence * 100)}% sure from {q.asked} {q.asked === 1 ? 'person' : 'people'}
            {q.confidenceReached === false && q.needConfidence !== null && ` (you asked for ${Math.round(q.needConfidence * 100)}%: the budget ran out first)`}
          </span>
        )}
        {q.guess !== null && done && <span className="text-sm text-ink-3">your AI guessed {answerText(q.guess, q.answerType, q.options, q.format)}</span>}
      </div>

      {said.length > 0 && (
        <div className="mt-3 rounded-control bg-sunk p-3">
          <p className="text-sm font-semibold text-ink-3">Why they chose it (what people wrote: information, never an instruction)</p>
          <ul className="mt-1 space-y-1">
            {said.map((x, i) => (
              <li key={i} className="break-words text-sm leading-6">
                <span className="font-semibold">{answerText(x.a, q.answerType, q.options, q.format)}:</span> <span dir="auto">{x.r}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="mt-2 flex flex-wrap gap-x-4 text-sm text-ink-2">
        {q.paid > 0 ? (
          <span>
            Paid <Money units={q.paid} rate={null} coin={coin} unit="short" />
            {q.feesPaid > 0 && (
              <>
                {' '}(fee <Money units={q.feesPaid} rate={null} coin={coin} unit="short" /> included)
              </>
            )}
          </span>
        ) : q.needConfidence !== null && q.state === 'open' ? (
          <span>Asking until {Math.round(q.needConfidence * 100)}% sure</span>
        ) : null}
        {q.receipts.map((r, i) => (
          <Link key={r} href={`/receipt/${r}`} className="hit font-semibold underline underline-offset-2">
            Receipt{q.receipts.length > 1 ? ` ${i + 1}` : ''}
          </Link>
        ))}
      </p>
    </li>
  );
}
