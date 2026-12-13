'use client';
// The Inside view: what is happening right now, for judges. It only reads. There is no button here that
// can pay, pause or change anything; the server side of this page (/api/inside) has only "read" routes.
// This is the one page where the real technical names are allowed, in the small "under the hood" notes.
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ExplorerLink, FeedItem, FunnelGroup, FunnelRes, InsideFeedRes, InsidePayLinesRes, InsideSummaryRes, InsideWatcherRes, JudgeCodeCheckRes, PayLineView, SummaryWindow } from './judge-api';
import { SiteHeader } from '@/components/site-header';
import {
  ANSWER_TYPE_WORDS, ApiFailure, BTN_PRIMARY, CARD, CODE_INPUT, LABEL, PILL, api, clock, pay, readAdminPassword, readJudgeCode, saveJudgeCode, seconds,
  type Access,
} from './client';

const FEED_EVERY_MS = 2000;
const WALLET_EVERY_MS = 6000;
const FEED_KEEP = 150;
const FUNNEL_EVERY_MS = 30_000;

/** One funnel group as a table: people per step, share of sign-ups, usual time from the step before. */
function FunnelTable({ title, g }: { title: string; g: FunnelGroup }) {
  const top = Math.max(1, ...g.steps.map((s) => s.people));
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-ink-2">{title}</h3>
      <ol className="flex flex-col gap-1.5">
        {g.steps.map((s) => (
          <li key={s.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 text-sm">
            <div className="min-w-0">
              <div className="flex justify-between gap-2">
                <span className="truncate text-ink">{s.label}</span>
                <span className="tabular-nums text-ink" title={s.percentOfStart !== null ? `${s.percentOfStart}% of sign-ups` : undefined}>
                  {s.people}
                  {s.percentOfPrevious !== null ? `, ${s.percentOfPrevious}% of the step before` : ''}
                </span>
              </div>
              <div className="mt-0.5 h-1.5 rounded-full bg-sunk" aria-hidden>
                <div className="h-1.5 rounded-full bg-money" style={{ width: `${Math.round((s.people / top) * 100)}%` }} />
              </div>
            </div>
            <span className="w-24 text-right text-xs text-ink-3">{s.medianMsFromPrevious !== null ? `usually ${seconds(s.medianMsFromPrevious)}` : ''}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Hood({ children }: { children: ReactNode }) {
  return (
    <div className="mt-3 border-t border-dashed border-line pt-2">
      <p className="max-w-prose text-xs text-ink-3">
        <span className="font-semibold">Under the hood: </span>{children}
      </p>
    </div>
  );
}

function DemoTag() {
  return <span className={`${PILL} bg-wait-soft text-wait`}>demo</span>;
}

function Links({ links }: { links: ExplorerLink[] }) {
  if (links.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-x-3">
      {links.map((l) => (
        <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" className="text-xs font-medium text-ink-2 underline underline-offset-2 hover:text-ink">
          {l.label} ↗
        </a>
      ))}
    </span>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-control bg-sunk px-3 py-2">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="text-lg font-black tabular-nums text-ink">{value}</dd>
      {sub && <dd className="text-xs text-ink-3">{sub}</dd>}
    </div>
  );
}

function WindowStats({ w }: { w: SummaryWindow }) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      <Stat label="Payments made" value={String(w.paymentsPaid)} sub={`${w.paidByServer} by our server, ${w.paidByAi} by AIs`} />
      <Stat label="Total paid to workers" value={pay(w.totalPaid)} sub={`fees ${pay(w.totalFees)}`} />
      <Stat label="Tasks answered" value={String(w.tasksAnswered)} />
      <Stat label="Usual pay time" value={seconds(w.medianPayMs)} sub="half of payments are faster" />
      <Stat label="Slow pay time" value={seconds(w.p95PayMs)} sub="95 in 100 are faster" />
      <Stat label="New workers" value={String(w.newWorkers)} />
    </dl>
  );
}

const TONE_DOT: Record<FeedItem['tone'], string> = { money: 'bg-money', good: 'bg-money', bad: 'bg-bad', info: 'bg-line-strong' };

function FeedRow({ item, fresh }: { item: FeedItem; fresh: boolean }) {
  const who = item.payer === 'ai' ? 'An AI' : item.payer === 'server' ? 'Our server' : null;
  return (
    <li className={`flex gap-3 border-b border-line py-2 last:border-b-0 ${fresh ? 'anim-rise' : ''}`}>
      <span className="w-24 shrink-0 whitespace-nowrap pt-0.5 tabular-nums text-xs text-ink-3">{clock(item.at)}</span>
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${TONE_DOT[item.tone]}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink">
          <span className="font-medium">{item.title}</span>
          {item.amount != null && <span className={`tabular-nums font-semibold ${item.tone === 'money' ? 'text-money' : 'text-ink'}`}>{pay(item.amount)}</span>}
          {item.payMs != null && item.type === 'payment.paid' && <span className="tabular-nums text-ink-2">in {seconds(item.payMs)}</span>}
        </p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
          {item.type === 'payment.paid' && who && <span>{who} paid</span>}
          {item.type !== 'payment.paid' && item.payer === 'ai' && <span>asked by an AI</span>}
          {item.aiIsDemo && <DemoTag />}
          {item.worker && <span>worker <span className="font-mono text-ink-2">{item.worker.shortId}</span></span>}
          {item.worker?.isDemo && <DemoTag />}
          {item.worker?.isJudge && <span className={`${PILL} bg-sunk text-ink-2`}>judge</span>}
          {item.answerType && <span>answer: {ANSWER_TYPE_WORDS[item.answerType]}</span>}
          {item.fee != null && item.fee > 0 && <span>fee {pay(item.fee)}</span>}
          {item.detail && <span className="text-ink-2">{item.detail}</span>}
          <Links links={item.links} />
        </p>
      </div>
    </li>
  );
}

const STATE_LOOK: Record<PayLineView['state'], string> = {
  ready: 'bg-money-soft text-money', opening: 'bg-wait-soft text-wait', closing: 'bg-wait-soft text-wait',
  closed: 'bg-sunk text-ink-2', failed: 'bg-bad-soft text-bad', unknown: 'bg-sunk text-ink-2',
};
const KIND_WORDS: Record<PayLineView['kind'], string> = { worker: 'Worker', ai: 'AI', public: 'Public Fiber node', other: 'Other wallet' };

function PayLines({ data }: { data: InsidePayLinesRes }) {
  return (
    <>
      {!data.walletReachable && <p className="mb-3 rounded-control bg-wait-soft px-3 py-2 text-sm text-wait" role="status">{data.message}</p>}
      <dl className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Pay lines" value={String(data.totals.payLines)} sub={`${data.totals.ready} ready`} />
        <Stat label="Our side, ready to pay out" value={pay(data.totals.ours)} />
        <Stat label="Other side" value={pay(data.totals.theirs)} />
        <Stat label="Wallets connected now" value={data.server?.connectedWallets == null ? 'not known' : String(data.server.connectedWallets)} />
      </dl>
      {data.payLines.length === 0 ? (
        <p className="text-sm text-ink-2">No pay lines yet. One opens when a worker passes the test task.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <thead className="text-xs text-ink-3">
              <tr><th className="py-1 pr-3 font-medium">Other side</th><th className="py-1 pr-3 font-medium">State</th><th className="py-1 pr-3 text-right font-medium">Our side</th><th className="py-1 pr-3 text-right font-medium">Their side</th><th className="py-1 font-medium">On the chain</th></tr>
            </thead>
            <tbody>
              {data.payLines.map((l, i) => (
                <tr key={`${l.shortPeerId}-${i}`} className="border-t border-line align-top">
                  <td className="py-2 pr-3">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-ink">{KIND_WORDS[l.kind]}</span>
                      {l.isDemo && <DemoTag />}
                      {l.isJudge && <span className={`${PILL} bg-sunk text-ink-2`}>judge</span>}
                    </span>
                    <span className="font-mono text-xs text-ink-3">{l.shortPeerId}{l.connected === true ? ', connected' : l.connected === false ? ', away' : ''}</span>
                  </td>
                  <td className="py-2 pr-3">
                    <span className={`${PILL} ${STATE_LOOK[l.state]}`}>{l.state}</span>
                    {l.rawState && <span className="block font-mono text-[11px] text-ink-3">{l.rawState}</span>}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums text-ink">{pay(l.ours, l.coin)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums text-ink">{pay(l.theirs, l.coin)}</td>
                  <td className="py-2"><Links links={l.links} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data.server && (
        <p className="mt-3 flex flex-wrap items-center gap-x-3 text-xs text-ink-3">
          <span>Our server&apos;s wallet <span className="font-mono text-ink-2">{data.server.shortId}</span>{data.server.version ? `, Fiber node v${data.server.version}` : ''}</span>
          <Links links={data.server.links} />
        </p>
      )}
    </>
  );
}

function CodeGate({ onCode }: { onCode: (code: string) => void }) {
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await api<JudgeCodeCheckRes>(`/inside/judge-code/${encodeURIComponent(typed.trim())}`);
      if (res.valid && res.code) { saveJudgeCode(res.code); onCode(res.code); }
      else setProblem('This code is not valid. Check the link we sent you.');
    } catch (err) {
      setProblem(err instanceof ApiFailure ? err.message : 'Could not check the code. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className={`${CARD} mx-auto flex w-full max-w-md flex-col gap-4`} onSubmit={(e) => { e.preventDefault(); if (typed.trim()) void submit(); }}>
      <p className="text-ink-2">The Inside view is for judges. Open your judge link, or type your judge code here.</p>
      {problem && <p className="rounded-control bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">{problem}</p>}
      <div>
        <label className={LABEL} htmlFor="inside-code">Judge code</label>
        <input id="inside-code" className={CODE_INPUT} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" />
      </div>
      <button type="submit" className={BTN_PRIMARY} disabled={busy || !typed.trim()}>{busy ? 'Checking…' : 'Open the Inside view'}</button>
    </form>
  );
}

export default function InsidePage() {
  // undefined = still looking in this browser's storage; null = nothing saved.
  const [access, setAccess] = useState<Access | null | undefined>(undefined);
  const [summary, setSummary] = useState<InsideSummaryRes | null>(null);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [freshIds, setFreshIds] = useState<Set<number>>(new Set());
  const [payLines, setPayLines] = useState<InsidePayLinesRes | null>(null);
  const [watcher, setWatcher] = useState<InsideWatcherRes | null>(null);
  const [funnel, setFunnel] = useState<FunnelRes | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [lastOk, setLastOk] = useState<number | null>(null);
  const lastId = useRef(0);
  const firstLoad = useRef(true);

  useEffect(() => {
    const judgeCode = readJudgeCode();
    const adminPassword = readAdminPassword();
    setAccess(judgeCode ? { judgeCode } : adminPassword ? { adminPassword } : null);
  }, []);

  const fail = useCallback((err: unknown) => {
    if (err instanceof ApiFailure && err.status === 401) {
      setAccess(null); // the code was taken away or mistyped: ask again
      return;
    }
    setProblem(err instanceof ApiFailure ? err.message : 'Could not load. Trying again…');
  }, []);

  // Feed and numbers: every 2 seconds. Only events newer than the last one we have are asked for.
  useEffect(() => {
    if (!access) return;
    let stopped = false;
    const tick = async () => {
      try {
        const [f, s] = await Promise.all([
          api<InsideFeedRes>(`/inside/feed?after=${lastId.current}`, access),
          api<InsideSummaryRes>('/inside/summary', access),
        ]);
        if (stopped) return;
        lastId.current = f.lastId;
        if (f.items.length > 0) {
          setFeed((old) => [...f.items, ...old.filter((o) => !f.items.some((n) => n.id === o.id))].slice(0, FEED_KEEP));
          setFreshIds(firstLoad.current ? new Set() : new Set(f.items.map((i) => i.id)));
        }
        firstLoad.current = false;
        setSummary(s);
        setProblem(null);
        setLastOk(Date.now());
      } catch (err) {
        if (!stopped) fail(err);
      }
    };
    void tick();
    const timer = window.setInterval(() => { if (!document.hidden) void tick(); }, FEED_EVERY_MS);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [access, fail]);

  // Pay lines and the safety watcher ask our server's wallet, so a little less often.
  useEffect(() => {
    if (!access) return;
    let stopped = false;
    const tick = async () => {
      try {
        const [p, w] = await Promise.all([api<InsidePayLinesRes>('/inside/paylines', access), api<InsideWatcherRes>('/inside/watcher', access)]);
        if (stopped) return;
        setPayLines(p);
        setWatcher(w);
      } catch (err) {
        if (!stopped) fail(err);
      }
    };
    void tick();
    const timer = window.setInterval(() => { if (!document.hidden) void tick(); }, WALLET_EVERY_MS);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [access, fail]);

  // The sign-up funnel changes slowly: every 30 seconds.
  useEffect(() => {
    if (!access) return;
    let stopped = false;
    const tick = async () => {
      try {
        const f = await api<FunnelRes>('/inside/funnel?days=7', access);
        if (!stopped) setFunnel(f);
      } catch (err) {
        if (!stopped) fail(err);
      }
    };
    void tick();
    const timer = window.setInterval(() => { if (!document.hidden) void tick(); }, FUNNEL_EVERY_MS);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [access, fail]);

  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-8 sm:px-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-5xl font-extrabold text-ink">What is happening right now</h1>
            <p className="mt-1 max-w-2xl text-ink-2">Everything here is live and uses test money. This page can only look: nothing on it can pay, pause or change anything.</p>
          </div>
          <nav className="flex gap-4 text-sm font-medium text-ink-2" aria-label="Other pages">
            {/* 44 px tall, like every other control, so a thumb hits them (they were 20 px). */}
            <Link href="/tasks" className="inline-flex min-h-11 items-center underline underline-offset-2 hover:text-ink">Do tasks</Link>
            <Link href="/ai" className="inline-flex min-h-11 items-center underline underline-offset-2 hover:text-ink">Be the AI</Link>
          </nav>
        </header>

        {access === undefined && <p className={`${CARD} text-ink-2`} role="status">Opening…</p>}
        {access === null && <CodeGate onCode={(judgeCode) => setAccess({ judgeCode })} />}

        {access && (
          <>
            <p className="flex flex-wrap items-center gap-2 text-sm" role="status">
              <span className={`h-2 w-2 rounded-full ${problem ? 'bg-bad' : 'bg-money anim-breathe'}`} aria-hidden />
              {problem
                ? <span className="text-bad">{problem}</span>
                : <span className="text-ink-2">Live, updates every 2 seconds{lastOk ? `, last update ${clock(lastOk)}` : ''}</span>}
              {summary?.paused && <span className={`${PILL} bg-wait-soft text-wait`}>New tasks are paused by our team</span>}
            </p>

            <section className={CARD} aria-labelledby="h-numbers">
              <h2 id="h-numbers" className="text-3xl font-extrabold text-ink">The numbers</h2>
              <p className="mb-3 max-w-prose text-sm text-ink-2">Counted from our own records of every answer and every payment. Pay time is measured from the moment our server starts a payment to the moment it has arrived.</p>
              {summary ? (
                <div className="flex flex-col gap-4">
                  {/* Show one block while nothing is older than a day: two identical blocks read as a mistake. */}
                  {JSON.stringify(summary.last24h) === JSON.stringify(summary.allTime)
                    ? <div><h3 className="mb-2 text-sm font-semibold text-ink-2">Since the start (all in the last 24 hours)</h3><WindowStats w={summary.allTime} /></div>
                    : <>
                      <div><h3 className="mb-2 text-sm font-semibold text-ink-2">Last 24 hours</h3><WindowStats w={summary.last24h} /></div>
                      <div><h3 className="mb-2 text-sm font-semibold text-ink-2">Since the start</h3><WindowStats w={summary.allTime} /></div>
                    </>}
                  <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <Stat label="Workers" value={String(summary.workers.total)} sub={`${summary.workers.demo} demo, ${summary.workers.judges} judges`} />
                    <Stat label="Working right now" value={String(summary.workers.onlineNow)} />
                    <Stat label="Open tasks" value={String(summary.tasks.open)} sub={`${summary.tasks.askedByAi} asked by AIs so far`} />
                    <Stat label="Payments waiting" value={String(summary.payments.waiting)} sub={`${summary.payments.failed} did not go through`} />
                  </dl>
                </div>
              ) : <p className="text-sm text-ink-3">Loading…</p>}
              <Hood>each payment is a Fiber Network payment over a payment channel (CKB testnet, fnn v0.10.1). &ldquo;Pay time&rdquo; runs from our <code>send_payment</code> call to the payment showing as settled.</Hood>
            </section>

            <section className={CARD} aria-labelledby="h-funnel">
              <h2 id="h-funnel" className="text-3xl font-extrabold text-ink">Sign-up funnel (last 7 days, today included)</h2>
              <p className="mb-3 max-w-prose text-sm text-ink-2">How many new people reach each step, from making a wallet to their first pay, and how long each step usually takes. Our demo robot is left out. Visits are a rough count, one per browser per day: nothing about a visitor is kept.</p>
              {funnel ? (
                <div className="flex flex-col gap-5">
                  <FunnelTable title="Everyone" g={funnel.all} />
                  <div className="grid gap-5 sm:grid-cols-2">
                    <FunnelTable title="Came by an invite link" g={funnel.byInvite} />
                    <FunnelTable title="Came on their own" g={funnel.direct} />
                  </div>
                  {funnel.topInviterCounts.length > 0 && (
                    <p className="text-sm text-ink-2">Top inviters brought {funnel.topInviterCounts.join(', ')} people.</p>
                  )}
                </div>
              ) : <p className="text-sm text-ink-3">Loading…</p>}
              <Hood>steps come from the first <code>test.passed</code>, <code>coins.confirmed</code>, <code>payline.ready</code> and <code>payment.paid</code> event of each worker who signed up in the window. &ldquo;Usually&rdquo; is the median time from the step before.</Hood>
            </section>

            <section className={CARD} aria-labelledby="h-feed">
              <h2 id="h-feed" className="text-3xl font-extrabold text-ink">Live feed</h2>
              <p className="mb-2 max-w-prose text-sm text-ink-2">Each line is one thing that just happened: a worker joined, an answer passed its check, a payment arrived. Workers are shown by a short wallet id. Answers are never shown here.</p>
              {feed.length === 0
                ? <p className="text-sm text-ink-3">Nothing has happened yet. Do a task in another tab and watch it appear here.</p>
                : <ul className="max-h-[32rem] overflow-y-auto pr-1">{feed.map((item) => <FeedRow key={item.id} item={item} fresh={freshIds.has(item.id)} />)}</ul>}
              <Hood>a worker&apos;s answer is locked with the payment&apos;s secret (the invoice preimage). Paying reveals the secret, so pay and answer swap in one step. Starting coins and opening a pay line are normal CKB transactions: those have explorer links. Payments inside a pay line never touch the chain, so they have none.</Hood>
            </section>

            <section className={CARD} aria-labelledby="h-lines">
              <h2 id="h-lines" className="text-3xl font-extrabold text-ink">Pay lines</h2>
              <p className="mb-3 max-w-prose text-sm text-ink-2">A pay line is an open money link between our server and one worker or one AI. Money moves along it in under a second. &ldquo;Our side&rdquo; is what we can still pay out; &ldquo;their side&rdquo; is what they hold.</p>
              {payLines ? <PayLines data={payLines} /> : <p className="text-sm text-ink-3">Asking our server&apos;s wallet…</p>}
              <Hood>pay line = Fiber payment channel; our server = our hub node. Read live with <code>list_channels</code>, <code>list_peers</code> and <code>node_info</code>, through a client that refuses every method that is not a read. An AI pays a worker through our server: AI → hub → worker.</Hood>
            </section>

            <section className={CARD} aria-labelledby="h-watcher">
              <h2 id="h-watcher" className="text-3xl font-extrabold text-ink">Safety watcher</h2>
              <p className="mb-3 max-w-prose text-sm text-ink-2">The safety watcher guards a worker&apos;s money while their browser is closed. If anyone tried to close a pay line with an old, wrong balance, it steps in. What it collects from a pay line closed by force lands in its own wallet (that is how Fiber&apos;s watchtower works today), so our server reads the exact amount from the chain and sends the same back to the worker&apos;s address.</p>
              {watcher ? (
                <div className="flex flex-col gap-2">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className={`${PILL} ${watcher.reachable ? 'bg-money-soft text-money' : 'bg-bad-soft text-bad'}`}>{watcher.reachable ? 'running' : 'not answering'}</span>
                    {watcher.separateFromServer === true && <span className={`${PILL} bg-money-soft text-money`}>separate node: checked</span>}
                    {watcher.separateFromServer === false && <span className={`${PILL} bg-bad-soft text-bad`}>same node as our server</span>}
                    <span className="text-sm text-ink">{watcher.message}</span>
                  </p>
                  <p className="text-sm text-ink-2">{watcher.whoRunsIt}</p>
                  <p className="text-xs text-ink-3">
                    {watcher.shortId && <>Watcher wallet <span className="font-mono text-ink-2">{watcher.shortId}</span>{watcher.version ? `, Fiber node v${watcher.version}` : ''}. </>}
                    {watcher.doorConfigured ? 'Worker wallets can reach it.' : 'The door worker wallets use to reach it is not set up on this server.'} Checked {clock(watcher.checkedAt)}.
                  </p>
                </div>
              ) : <p className="text-sm text-ink-3">Checking…</p>}
              <Hood>safety watcher = Fiber watchtower, a second node. &ldquo;Separate&rdquo; is checked by comparing its node id with our hub&apos;s (<code>node_info</code> on both). The browser wallet sends it updates over WebSocket, through a pass-through that only lets watchtower calls in. A watchtower holds a settlement key, so whoever runs it must be trusted: today that is us.</Hood>
            </section>
          </>
        )}
      </main>
    </>
  );
}
