'use client';
// Earnings: what was earned today and in total, the hourly pay worked out from real task times
// (next to the minimum we aim for), trust in plain words, every receipt, and cash out.
// Every number here comes from the server (EarningsView, PaymentView) or from the wallet.

import { ShareButton } from '@/components/share-button';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { CashOut } from '@/components/cash-out';
import { OnChainBalance } from '@/components/on-chain-balance';
import { RecoverLine } from '@/components/recover-line';
import { WalletBackup } from '@/components/wallet-backup';
import { PublicProfile } from '@/components/public-profile';
import { TellUs } from '@/components/tell-us';
import { Gate } from '@/components/gate';
import { LocalTime } from '@/components/local-time';
import { SetupStrip } from '@/components/setup-strip';
import { StorageNotice } from '@/components/storage-notice';
import { Button, ButtonLink } from '@/components/ui/button';
import { AlertIcon, CheckIcon, ClockIcon, ShieldIcon } from '@/components/ui/icons';
import { Money } from '@/components/ui/money';
import { Notice } from '@/components/ui/notice';
import { api, failureMessage } from '@/lib/api';
import {
  HIDDEN_CHECK_EVERY,
  HIDDEN_CHECK_MIN_PERCENT,
  HIDDEN_CHECK_MIN_SEEN,
  type EarningsView,
  type PaymentView,
  type WorkerView, LANGUAGES, TRUST_LEVELS } from '@/lib/contract';
import { amountParts, ANSWER_TYPE_LABEL, moneyNote, SCREEN_COIN, seconds, usd, usdOf, workTime } from '@/lib/format';
import { useSession } from '@/lib/session';

export default function EarningsPage() {
  return (
    <Gate>
      <Earnings />
    </Gate>
  );
}

function Earnings() {
  const { worker, withSession, lastPaid, payments: recent } = useSession();
  const router = useRouter();
  const [all, setAll] = useState<PaymentView[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const needsTest = worker !== null && worker.testState !== 'passed';
  useEffect(() => {
    if (needsTest) router.replace('/test');
  }, [needsTest, router]);

  const load = useCallback(async () => {
    try {
      const res = await withSession(() => api.payments());
      setAll(res.payments);
      setListError(null);
    } catch (e) {
      setListError(failureMessage(e));
    }
  }, [withSession]);

  // Load now, and again whenever a payment lands, so the list never lags behind the totals.
  const paidSeq = lastPaid?.seq ?? 0;
  useEffect(() => {
    if (!needsTest) void load();
  }, [load, paidSeq, needsTest]);

  if (!worker || needsTest) return null;
  const e = worker.earnings;

  // The full list from the server, with the freshest state of each payment from the sync on top.
  const fresh = new Map(recent.map((p) => [p.id, p]));
  const payments = all?.map((p) => fresh.get(p.id) ?? p) ?? null;

  return (
    <section aria-labelledby="earnings-title">
      <StorageNotice />
      <h1 id="earnings-title" className="text-5xl font-extrabold sm:text-6xl">
        Earnings
      </h1>
      <p className="mt-2 leading-7 text-ink-2">
        {moneyNote(SCREEN_COIN)}
      </p>

      <div className="mt-6 space-y-4">
        <RecoverLine />
        <SetupStrip />

        <dl className="grid gap-3 sm:grid-cols-3">
          <Stat label="Today" units={e.today} rate={e.usdPerCoin} />
          <Stat label="All time" units={e.total} rate={e.usdPerCoin} strong />
          <div className="rounded-card bg-sunk p-5">
            <dt className="text-sm font-semibold text-ink-2">Tasks paid</dt>
            <dd className="mt-1 text-3xl font-black tabular-nums">{e.tasksPaid}</dd>
            <dd className="mt-1 text-sm text-ink-3">
              {worker.queuedPayments > 0
                ? `${worker.queuedPayments} more waiting for your pay line`
                : e.tasksPaid === 0
                  ? 'None yet'
                  : 'Each one has a receipt below'}
            </dd>
          </div>
        </dl>

        <Hourly earnings={e} />
        <Trust worker={worker} />
        <Skills worker={worker} />
        {worker.inviteCode && (
          <Card>
            <h2 className="text-2xl font-extrabold">Invite a friend</h2>
            <p className="mt-1 text-sm leading-6 text-ink-2">
              Share your own link. We count who joins by it, so you can see it worked. There is no reward for
              invites yet.
            </p>
            <div className="mt-3">
              <ShareButton
                path={`/?r=${worker.inviteCode}`}
                title="Blitz: earn cents for quick tasks from AIs"
                text="Do what AI cannot do alone, and get paid within a second. No sign-up."
                label="Share my invite link"
              />
            </div>
          </Card>
        )}

        <TellUs />

        <div className="pt-4">
          <h2 className="text-3xl font-extrabold">Receipts</h2>
          <p className="mt-1 text-sm leading-6 text-ink-2">
            Every payment has a public receipt you can share. It shows the question, your answer and how fast you
            were paid. Written work is the one exception: its receipt says it was written and paid, and only the AI
            that paid sees the words.
          </p>
          <div className="mt-3">
            {payments === null && listError ? (
              <Notice
                tone="bad"
                title="Your receipts could not be loaded"
                actions={
                  <Button size="md" variant="secondary" onClick={() => void load()}>
                    Try again
                  </Button>
                }
              >
                <p>{listError}</p>
              </Notice>
            ) : payments === null ? (
              <div className="space-y-px overflow-hidden rounded-card border border-line" aria-hidden="true">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-16 bg-card" />
                ))}
              </div>
            ) : payments.length === 0 ? (
              <div className="rounded-card border border-dashed border-line-strong px-6 py-8 text-center">
                <p className="font-semibold">No payments yet</p>
                <p className="mx-auto mt-1 max-w-sm text-sm leading-6 text-ink-2">
                  Do a task, pass its check, and the receipt shows up here about a second later.
                </p>
                <div className="mt-4">
                  <ButtonLink href="/tasks" size="md">
                    Go to the tasks
                  </ButtonLink>
                </div>
              </div>
            ) : (
              <ReceiptList payments={payments} rate={e.usdPerCoin} />
            )}
          </div>
        </div>

        <div className="pt-4">
          <h2 className="text-3xl font-extrabold">Where your money is</h2>
          <p className="mt-1 flex items-start gap-2 text-sm leading-6 text-ink-2">
            <ShieldIcon className="mt-0.5 size-5 text-money" />
            <span>
              {worker && (worker.payLineState === 'closing' || worker.payLineState === 'closed')
                ? 'Your wallet lives in this browser.'
                : 'In your wallet, on your pay line, in this browser.'}{' '}
              A safety watcher guards your pay line while this page is closed. To be plain about it: we run the watcher ourselves, as a separate program from the server
              that pays you. If a pay line is ever closed by force, that watcher collects the money on it after about 4 hours,
              and our server sends it back to your own address. Cashing out sends it to your own address at once.
            </span>
          </p>
          <div className="mt-3">
            <CashOut />
          </div>
          <div className="mt-3">
            <WalletBackup />
          </div>
          {/* After a close, forced or not, the chain is the truth about what reached the worker's address. */}
          {worker && (worker.payLineState === 'closing' || worker.payLineState === 'closed') && (
            <div className="mt-3">
              <OnChainBalance />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Stat({ label, units, rate, strong = false }: { label: string; units: number; rate: number | null; strong?: boolean }) {
  const big = amountParts(units, SCREEN_COIN, rate);
  return (
    <div className={`rounded-card p-5 ${strong ? 'bg-sun' : 'bg-sunk'}`}>
      <dt className="text-sm font-semibold text-ink-2">{label}</dt>
      <dd className="mt-1 break-words text-3xl font-black leading-tight tracking-tight tabular-nums">{big.num}</dd>
      <dd className="text-sm text-ink-2">{big.word}</dd>
      {big.usdText !== null && (
        <dd className="mt-1 text-sm text-ink-2">
          ≈ <span className="tabular-nums">{big.usdText}</span>
        </dd>
      )}
    </div>
  );
}

/** Hourly pay from real task times, next to the minimum. Words and an icon carry the verdict, not colour alone. */
function Hourly({ earnings: e }: { earnings: EarningsView }) {
  const above = e.hourlyUsd !== null && e.hourlyUsd >= e.minimumHourlyUsd;
  // Test points are not money. What can be said honestly: your real task times at our dollar prices.
  if (SCREEN_COIN.usdPerCoin === null && SCREEN_COIN.id !== 'ckb') {
    const atDollar = e.hourlyAtDollarPricesUsd;
    return (
      <Card>
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-2xl font-extrabold">Hourly pay</h2>
          <span className="rounded-full border border-line-strong px-2 py-0.5 text-xs font-semibold text-ink-2">At our dollar prices</span>
        </div>
        {atDollar === null ? (
          <p className="mt-2 text-sm leading-6 text-ink-2">
            Shows after your first paid task, next to the minimum of <span className="tabular-nums">{usd(e.minimumHourlyUsd)}</span> an
            hour that we aim for.
          </p>
        ) : (
          <>
            <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
              <span className="text-3xl font-semibold tabular-nums">{usd(atDollar)}</span>
              <span className="text-sm text-ink-2">an hour of task time</span>
            </p>
            <p className="mt-2 flex items-start gap-2 text-sm leading-6">
              {atDollar >= e.minimumHourlyUsd ? <CheckIcon className="mt-0.5 size-5 text-money" /> : <AlertIcon className="mt-0.5 size-5 text-wait" />}
              <strong className="font-semibold">
                {atDollar >= e.minimumHourlyUsd ? 'Above' : 'Below'} the minimum of <span className="tabular-nums">{usd(e.minimumHourlyUsd)}</span> an hour
              </strong>
            </p>
          </>
        )}
        <p className="mt-2 text-sm leading-6 text-ink-3">
          Test points are not money. This is what your real task times would earn if each task paid our dollar price (a yes
          or no is 3 cents). It counts only time spent on tasks (at least 5 seconds each), not waiting for new
          ones.
        </p>
      </Card>
    );
  }
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-2xl font-extrabold">Hourly pay</h2>
        <span className="rounded-full border border-line-strong px-2 py-0.5 text-xs font-semibold text-ink-2">
          {SCREEN_COIN.usdPerCoin === 1 ? 'In test dollars' : 'At the real CKB price'}
        </span>
      </div>
      {e.hourlyUsd === null ? (
        <p className="mt-2 text-sm leading-6 text-ink-2">
          Shows after your first paid task. We work it out from the time you really spend on tasks, and compare it
          with a minimum of <span className="tabular-nums">{usd(e.minimumHourlyUsd)}</span> an hour.
        </p>
      ) : (
        <>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
            <span className="text-3xl font-semibold tabular-nums">{usd(e.hourlyUsd)}</span>
            <span className="text-sm text-ink-2">an hour</span>
          </p>
          <p className="mt-2 flex items-start gap-2 text-sm leading-6">
            {above ? (
              <CheckIcon className="mt-0.5 size-5 text-money" />
            ) : (
              <AlertIcon className="mt-0.5 size-5 text-wait" />
            )}
            <span>
              <strong className="font-semibold">
                {above ? 'Above' : 'Below'} the minimum of{' '}
                <span className="tabular-nums">{usd(e.minimumHourlyUsd)}</span> an hour
              </strong>{' '}
              <span className="text-ink-2">
                that we aim for (the same floor Prolific, a research-task site, sets for its workers).
                {!above && ' If it stays below, our task prices are too low and that is ours to fix.'}
              </span>
            </span>
          </p>
          <p className="mt-2 text-sm leading-6 text-ink-3">
            Worked out from {e.tasksPaid} paid {e.tasksPaid === 1 ? 'task' : 'tasks'} and{' '}
            {workTime(e.workMs)} of real task time (a task counts as at least 5 seconds). Test coins have no real price, so this is an illustration,
            not income.
          </p>
        </>
      )}
    </Card>
  );
}

/** Trust, in plain words: how the hidden checks went, and where the line is. */
function Trust({ worker }: { worker: WorkerView }) {
  const { seen, correct, percent } = worker.trust;
  const judged = seen >= HIDDEN_CHECK_MIN_SEEN;
  let verdict: ReactNode;
  if (worker.blocked) {
    verdict = 'Tasks are closed for this wallet because too many hidden checks were wrong.';
  } else if (seen === 0) {
    verdict = 'No hidden checks yet. You will not know which tasks they are; just answer honestly.';
  } else if (!judged) {
    verdict = `Too early to judge: the ${HIDDEN_CHECK_MIN_PERCENT}% rule only applies after ${HIDDEN_CHECK_MIN_SEEN} hidden checks.`;
  } else if (percent !== null && percent >= HIDDEN_CHECK_MIN_PERCENT) {
    verdict = `In good standing: at or above the ${HIDDEN_CHECK_MIN_PERCENT}% needed.`;
  } else {
    verdict = `Below the ${HIDDEN_CHECK_MIN_PERCENT}% needed.`;
  }
  return (
    <Card>
      <h2 className="text-2xl font-extrabold">Trust</h2>
      <p className="mt-2 text-sm leading-6">
        Your level: <strong className="font-semibold">{TRUST_LEVELS.find((l) => l.level === worker.level.level)!.name}</strong>
        {worker.level.percent !== null && ` · ${worker.level.passed} good answers, ${worker.level.percent}%`}.{' '}
        {worker.level.next
          ? `Next: ${TRUST_LEVELS.find((l) => l.level === worker.level.next!.level)!.name}, ${worker.level.next.needPassed} more good answers at ${worker.level.next.minPercent}% or better. It opens better-paid tasks.`
          : 'That is the top level: every task is open to you.'}
      </p>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
        {seen > 0 ? (
          <>
            <span className="text-3xl font-semibold">
              <span className="tabular-nums">{correct}</span> of{' '}
              <span className="tabular-nums">{seen}</span>
            </span>
            <span className="text-sm text-ink-2">
              hidden checks right{percent !== null && ` (${Math.round(percent)}%)`}
            </span>
          </>
        ) : (
          <span className="text-sm text-ink-2">Not measured yet</span>
        )}
      </p>
      <p className="mt-2 text-sm leading-6">{verdict}</p>
      <p className="mt-2 text-sm leading-6 text-ink-3">
        About 1 task in {HIDDEN_CHECK_EVERY} is a hidden check with a known answer. It is how we keep answers good without timers or
        typing tests. A wallet under {HIDDEN_CHECK_MIN_PERCENT}% after {HIDDEN_CHECK_MIN_SEEN} checks is closed for
        tasks.
      </p>
    </Card>
  );
}

/** Skill by kind of task: what we think the next answer of that kind is worth. It decides how many people an AI has to ask. */
function Skills({ worker }: { worker: WorkerView }) {
  const skills = worker.skills;
  const { withSession, refresh } = useSession();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const toggleListed = async () => {
    setSaving(true);
    setProblem(null);
    try {
      await withSession(() => api.setListed(!worker.listed));
      await refresh();
    } catch (e) {
      setProblem(failureMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-2xl font-extrabold">Your skills</h2>
        {worker.rating && (
          <span className="text-sm text-ink-2" aria-label={`Rated ${worker.rating.stars} out of 5 by ${worker.rating.count} AIs`}>
            <span className="text-base font-bold text-ink">{worker.rating.stars.toFixed(1)}</span> / 5 stars from {worker.rating.count}{' '}
            {worker.rating.count === 1 ? 'rating' : 'ratings'}
          </span>
        )}
      </div>
      {skills.length === 0 ? (
        <p className="mt-2 text-sm leading-6 text-ink-2">
          Nothing measured yet. After a few checked answers you will see here how you do on each kind of task.
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {skills.map((s) => (
            <li key={`${s.kind}:${s.language ?? ''}`}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold">
                  {s.kind === 'photo' ? 'Photo tasks' : ANSWER_TYPE_LABEL[s.kind]}
                  {s.language !== null && <span className="font-normal text-ink-2"> · {LANGUAGES[s.language].name}</span>}
                </span>
                <span className="text-sm text-ink-2">
                  <span className="text-base font-bold tabular-nums text-ink">{s.percent}%</span> · {s.checked} checked
                </span>
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-sunk" aria-hidden="true">
                <div className="h-full rounded-full bg-brand" style={{ width: `${s.percent}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-sm leading-6 text-ink-3">
        The number is our estimate that your next answer of that kind is right. It comes from hidden checks and from
        answers other people agreed with, and it starts near the average, so a few answers move it only a little. A
        higher number means an AI needs fewer second opinions on your answer.
      </p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t-2 border-line pt-4">
        <p className="max-w-md text-sm leading-6">
          {worker.listed
            ? 'AIs can see your anonymous profile (languages, these skills, your level and stars, and what you add below) and send you work directly. Never your name, exact place or wallet.'
            : 'Your profile is hidden: AIs cannot pick you, and you get only open questions.'}
        </p>
        <Button variant="secondary" size="md" busy={saving} onClick={() => void toggleListed()}>
          {worker.listed ? 'Hide my profile' : 'Show my profile'}
        </Button>
      </div>
      {problem && <p className="mt-2 text-sm text-bad" role="alert">{problem}</p>}
      {worker.listed && <PublicProfile worker={worker} />}
    </Card>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card p-5">{children}</div>;
}

const BASIS_WORDS = {
  ai: 'paid by an AI',
  screened_out: 'fee for your time: the task closed while you were on it',
  ai_went_quiet: 'paid by our server: the AI did not pay in time',
  tip: 'a tip from an AI for a good answer',
  slice: 'paid while you work: one check-in',
  bonus: 'a bonus the AI approved',
  expense: 'money you spent, paid back',
  prepaid: 'paid by an AI, from its prepaid balance',
} as const;

const STATE_WORDS: Record<PaymentView['state'], string> = {
  awaiting_channel: 'Waiting for your pay line',
  awaiting_invoice: 'Getting ready to pay',
  invoiced: 'Paying',
  paying: 'Paying',
  paid: 'Paid',
  failed: 'Payment failed',
};

function ReceiptList({ payments, rate }: { payments: PaymentView[]; rate: number | null }) {
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card">
      {payments.map((p) => (
        <li key={p.id}>
          <Link
            href={`/receipt/${encodeURIComponent(p.id)}`}
            className="group flex items-center gap-4 px-4 py-3 transition-colors duration-100 ease-out hover:bg-sunk/60 sm:px-5"
          >
            <span className="min-w-0 flex-1">
              <span dir="auto" className="line-clamp-1 break-words font-medium leading-6">{p.question}</span>
              <span className="flex flex-wrap items-center gap-x-2 text-sm text-ink-3">
                {p.state === 'paid' ? (
                  <span className="inline-flex items-center gap-1 text-money">
                    <CheckIcon className="size-4" />
                    Paid{p.payMs !== null && ` in ${seconds(p.payMs)}`}
                  </span>
                ) : p.state === 'failed' ? (
                  <span className="inline-flex items-center gap-1 text-bad">
                    <AlertIcon className="size-4" />
                    {STATE_WORDS[p.state]}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-wait">
                    <ClockIcon className="size-4" />
                    {STATE_WORDS[p.state]}
                  </span>
                )}
                <LocalTime ms={p.paidAt ?? p.createdAt} style="short" />
                {(p.payer === 'ai' || p.basis !== 'answer') && (
                  <>
                    <span>{BASIS_WORDS[p.basis === 'answer' ? 'ai' : p.basis]}</span>
                  </>
                )}
              </span>
            </span>
            <span className="shrink-0 text-right">
              <Money
                units={p.amount}
                coin={p.coin}
                rate={null}
                unit="short"
                plus={p.state === 'paid'}
                className={`font-semibold ${p.state === 'paid' ? '' : 'text-ink-3'}`}
              />
              {rate !== null && p.coin === SCREEN_COIN.id && SCREEN_COIN.usdPerCoin !== 1 && (
                <span className="block text-xs text-ink-3">
                  ≈ <span className="tabular-nums">{usdOf(p.amount, rate)}</span>
                </span>
              )}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
