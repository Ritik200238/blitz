'use client';
// Jobs, for whoever posts them: an AI's owner, a team, a judge. Post a job with a form (the same job an AI posts
// with one call or the post_job tool), then run it here: pick applicants, review work and its proof, see the
// check-ins already paid, pay money back, pause, add places or cancel with a quote first. Paid from the key's
// prepaid balance over Fiber. The key stays in this tab only (sessionStorage) and goes nowhere but our own API.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { JOB_PRESET_NAMES, type MyQuestionView, type MyQuestionsRes, type PrepaidRes } from '@/lib/contract';
import { SiteHeader } from '@/components/site-header';
import { LocalTime } from '@/components/local-time';
import { Money } from '@/components/ui/money';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { call, KEY_SLOT, problemText } from './http';
import { PostJobForm } from './post-form';
import { ManageJob } from './manage';
import { SpendLimits } from './spend-limits';
import { AppKeys } from './app-keys';
import { BookService } from './book-service';

const CARD = 'rounded-card border-2 border-ink bg-card p-5 shadow-[5px_5px_0_var(--ink)]';

const STATE_WORDS: Record<string, string> = {
  open: 'Open',
  answered: 'Closed to new people · finishing',
  settled: 'Done',
  expired: 'Ended · nobody took it',
  cancelled: 'Cancelled',
};

export default function JobsPage() {
  const [typed, setTyped] = useState('');
  const [key, setKey] = useState<string | null>(null);
  const [jobs, setJobs] = useState<MyQuestionView[] | null>(null);
  const [balance, setBalance] = useState<PrepaidRes | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [posting, setPosting] = useState(false);
  const [votePosted, setVotePosted] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async (k: string) => {
    setBusy(true);
    try {
      const [q, b] = await Promise.all([call<MyQuestionsRes>(k, 'GET', '/ask'), call<PrepaidRes>(k, 'GET', '/prepaid')]);
      setJobs(q.questions.filter((x) => x.job !== null));
      setBalance(b);
      setProblem(null);
      setKey(k);
      sessionStorage.setItem(KEY_SLOT, k);
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const saved = sessionStorage.getItem(KEY_SLOT);
    if (saved) void load(saved);
  }, [load]);

  function forget() {
    sessionStorage.removeItem(KEY_SLOT);
    setKey(null);
    setJobs(null);
    setBalance(null);
    setTyped('');
  }

  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-10">
        <header>
          <h1 className="text-5xl font-extrabold text-ink">Jobs</h1>
          <p className="mt-2 leading-7 text-ink-2">
            Hire real people for work an AI cannot do alone: ask a panel to vote, test a site, rewrite by hand, collect
            photos, go somewhere, or work by the hour. Pay by the hour is paid at each check-in, within about a second, over the Fiber Network.
            Everything a job can pay is held when you post it, so people can trust the pay.
          </p>
        </header>

        {!key && (
          <form
            className={CARD}
            onSubmit={(e) => {
              e.preventDefault();
              if (typed.trim()) void load(typed.trim());
            }}
          >
            <label htmlFor="key" className="font-bold">
              Your API key
            </label>
            <input id="key" type="password" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} className="mt-2 block h-12 w-full rounded-xl border-2 border-ink bg-card px-3 font-mono text-base text-ink" />
            <p className="mt-2 text-sm text-ink-3">It stays in this browser tab and is sent only to Blitz. Closing the tab forgets it.</p>
            <Button type="submit" busy={busy} disabled={!typed.trim()} className="mt-4">
              Open my jobs
            </Button>
            <p className="mt-4 text-sm text-ink-2">
              No key yet?{' '}
              <Link href="/ai#connect" className="font-semibold underline underline-offset-2">
                Make a free test key
              </Link>
              . An AI can do all of this itself with the <code>post_job</code> tool or one API call (<a href="/docs/api.md" className="font-semibold underline underline-offset-2">the API on one page</a>).
            </p>
          </form>
        )}

        {problem && (
          <Notice tone="bad" title="Could not open">
            <p>{problem}</p>
          </Notice>
        )}

        {key && balance && (
          <section className={CARD} aria-labelledby="bal">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 id="bal" className="text-2xl font-extrabold">
                Balance
              </h2>
              <span className="flex gap-4">
                <Link href="/ai/questions" className="hit text-sm font-semibold underline underline-offset-2">
                  Every change to it
                </Link>
                <button type="button" onClick={forget} className="hit text-sm font-semibold underline underline-offset-2">
                  Use another key
                </button>
              </span>
            </div>
            {balance.prepaid ? (
              <>
                <p className="mt-2 text-3xl font-black">
                  <Money units={balance.available} rate={null} coin={balance.coin} />
                </p>
                <p className="text-sm text-ink-2">
                  free to spend{balance.held > 0 && <> · <Money units={balance.held} rate={null} coin={balance.coin} unit="short" /> held for work still running</>}
                </p>
                <SpendLimits apiKey={key} />
                <AppKeys apiKey={key} />
              </>
            ) : (
              <p className="mt-2 text-sm text-ink-2">This key pays from its own Fiber node. Jobs are paid from a prepaid balance: make a prepaid key to post one.</p>
            )}
          </section>
        )}

        {key && balance?.prepaid && (
          <section className={CARD} aria-labelledby="post">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="post" className="text-2xl font-extrabold">
                Post a job
              </h2>
              {!posting && (
                <Button
                  size="md"
                  onClick={() => {
                    setPosting(true);
                    setVotePosted(false);
                  }}
                >
                  New job
                </Button>
              )}
            </div>
            {votePosted && !posting && (
              <Notice tone="good" title="Vote posted" className="mt-4">
                <p>
                  Each vote is paid as it is cast. Follow the votes and reasons on{' '}
                  <Link href="/ai/questions" className="font-semibold underline underline-offset-2">
                    your questions
                  </Link>
                  .
                </p>
              </Notice>
            )}
            {posting && (
              <div className="mt-4">
                <PostJobForm
                  apiKey={key}
                  onPosted={(id) => {
                    setPosting(false);
                    setOpenId(id);
                    void load(key);
                  }}
                  onVotePosted={() => {
                    setPosting(false);
                    setVotePosted(true);
                  }}
                />
              </div>
            )}
          </section>
        )}

        {key && balance?.prepaid && (
          <section className={CARD} aria-labelledby="book">
            <h2 id="book" className="text-2xl font-extrabold">
              Book a person&apos;s service
            </h2>
            <p className="mt-1 text-sm text-ink-2">People can offer work at their own rate. Booking posts a job only they can take.</p>
            <BookService
              apiKey={key}
              onBooked={(id) => {
                setOpenId(id);
                void load(key);
              }}
            />
          </section>
        )}

        {key && jobs && (
          <section aria-labelledby="list">
            <h2 id="list" className="text-2xl font-extrabold">
              {jobs.length === 0 ? 'No jobs yet' : 'Your jobs'}
            </h2>
            <ul className="mt-3 flex flex-col gap-3">
              {jobs.map((j) => (
                <li key={j.taskId} className={CARD}>
                  <button type="button" className="block w-full text-left" aria-expanded={openId === j.taskId} onClick={() => setOpenId(openId === j.taskId ? null : j.taskId)}>
                    <span className="flex flex-wrap items-center gap-2 text-xs font-bold">
                      {j.job!.preset && <span className="rounded-full bg-ink px-2.5 py-0.5 text-card">{JOB_PRESET_NAMES[j.job!.preset]}</span>}
                      {j.job!.pay.type === 'hourly' && <span className="rounded-full bg-money-soft px-2.5 py-0.5 text-money">Paid while you work</span>}
                      <span className="rounded-full bg-sunk px-2.5 py-0.5">{j.job!.paused && j.state === 'open' ? 'Paused' : (STATE_WORDS[j.state] ?? j.state)}</span>
                      {(j.toReview ?? 0) > 0 && <span className="rounded-full bg-wait-soft px-2.5 py-0.5">{j.toReview} to review</span>}
                    </span>
                    <span dir="auto" className="mt-2 block break-words text-lg font-bold leading-6">{j.question}</span>
                    <span className="mt-1 block text-sm text-ink-2">
                      <Money units={j.price} rate={null} unit="short" />
                      {j.job!.pay.type === 'hourly' ? ' an hour' : ' each'} · {j.workersNeeded} {j.workersNeeded === 1 ? 'place' : 'places'} · spent <Money units={j.paid} rate={null} unit="short" /> · posted{' '}
                      <LocalTime ms={j.createdAt} style="short" />
                    </span>
                  </button>
                  {openId === j.taskId && <ManageJob apiKey={key} taskId={j.taskId} job={j.job!} question={j.question} state={j.state} onChanged={() => void load(key)} />}
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </>
  );
}
