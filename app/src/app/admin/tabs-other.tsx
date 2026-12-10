'use client';
// Admin: Judge codes, Flags and Budget tabs. The Budget tab only shows numbers; it cannot move money.
import { useCallback, useEffect, useState } from 'react';
import type {
  AdminBudgetRes, AdminCreateCodeRes, AdminFlaggedWorker, AdminFlagsRes, AdminJudgeCode, AdminJudgeCodesRes, AdminWalletMoney, ExplorerLink,
} from '../inside/judge-api';
import { ApiFailure, BTN_DANGER, BTN_PRIMARY, BTN_SECOND, CARD, INPUT, LABEL, PILL, api, ckb, clock, dayAndClock, pay } from '../inside/client';
import { SCREEN_COIN } from '@/lib/format';
import { UNITS_PER_COIN } from '@/lib/contract';

interface TabProps { password: string; onProblem: (e: unknown) => void }

function Links({ links }: { links: ExplorerLink[] }) {
  return <>{links.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" className="text-xs font-medium text-ink-2 underline underline-offset-2 hover:text-ink">{l.label} ↗</a>)}</>;
}

async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

// ------------------------------------------------------------------ judge codes
/** What an admin types, counted as the screen counts, as the whole coins the server takes. */
const toCoins = (typed: string) => (Number(typed) * SCREEN_COIN.screen.per) / UNITS_PER_COIN;

export function CodesTab({ password, onProblem }: TabProps) {
  const access = { adminPassword: password };
  const [codes, setCodes] = useState<AdminJudgeCode[] | null>(null);
  const [label, setLabel] = useState('');
  const [budget, setBudget] = useState(SCREEN_COIN.id === 'ckb' ? '200' : SCREEN_COIN.id === 'rusd' ? '2' : '100000');
  const [busy, setBusy] = useState(false);
  const [formProblem, setFormProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setCodes((await api<AdminJudgeCodesRes>('/admin/judge-codes', { adminPassword: password })).codes); } catch (e) { onProblem(e); }
  }, [password, onProblem]);
  useEffect(() => { void load(); }, [load]);

  const linkOf = (code: string) => `${window.location.origin}/judge?code=${encodeURIComponent(code)}`;

  const create = async () => {
    setFormProblem(null);
    setBusy(true);
    try {
      await api<AdminCreateCodeRes>('/admin/judge-codes', access, { method: 'POST', body: { label, budgetCoins: toCoins(budget) } });
      setLabel('');
      await load();
    } catch (e) {
      if (e instanceof ApiFailure && e.status !== 401) setFormProblem(e.message); else onProblem(e);
    } finally {
      setBusy(false);
    }
  };
  const changeBudget = async (c: AdminJudgeCode) => {
    const typed = window.prompt(`New total budget for “${c.label ?? c.code}”, in ${SCREEN_COIN.screen.short} (used so far: ${pay(c.used)}):`, String(c.budget / SCREEN_COIN.screen.per));
    if (typed === null) return;
    try { await api(`/admin/judge-codes/${encodeURIComponent(c.code)}/budget`, access, { method: 'POST', body: { budgetCoins: toCoins(typed) } }); await load(); }
    catch (e) { if (e instanceof ApiFailure && e.status !== 401) window.alert(e.message); else onProblem(e); }
  };
  const remove = async (c: AdminJudgeCode) => {
    if (!window.confirm(`Take away the code for “${c.label ?? c.code}”? The judge's link stops working and they lose the Inside view. This cannot be undone.`)) return;
    try { await api(`/admin/judge-codes/${encodeURIComponent(c.code)}`, access, { method: 'DELETE' }); await load(); } catch (e) { onProblem(e); }
  };

  return (
    <div className="flex flex-col gap-5">
      <form className={`${CARD} flex flex-col gap-4`} onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <h2 className="text-xl font-black">Make a judge code</h2>
        <p className="text-sm text-ink-2">A code gives one judge a reserved budget of test money and the read-only Inside view. It does not make them an admin.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><label className={LABEL} htmlFor="c-label">Who is it for?</label><input id="c-label" className={INPUT} value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="Judge 1" /></div>
          <div><label className={LABEL} htmlFor="c-budget">Budget, in {SCREEN_COIN.screen.short}</label><input id="c-budget" className={INPUT} inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} /></div>
        </div>
        {formProblem && <p className="rounded-control bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">{formProblem}</p>}
        <button type="submit" className={`${BTN_PRIMARY} self-start`} disabled={busy || !label.trim()}>{busy ? 'Making…' : 'Make code'}</button>
      </form>

      <section className={CARD}>
        <h2 className="mb-2 text-xl font-black">Judge codes</h2>
        {!codes ? <p className="text-sm text-ink-3">Loading…</p> : codes.length === 0 ? <p className="text-sm text-ink-2">No codes yet.</p> : (
          <ul className="flex flex-col">
            {codes.map((c) => (
              <li key={c.code} className="flex flex-wrap items-start justify-between gap-3 border-t border-line py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink">{c.label ?? 'No name'}</p>
                  <p className="break-all font-mono text-sm text-ink-2">{c.code}</p>
                  <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-ink-3">
                    <span>Budget <span className="tabular-nums text-ink-2">{pay(c.budget)}</span></span>
                    <span>Used <span className="tabular-nums text-ink-2">{pay(c.used)}</span></span>
                    <span>Left <span className={`tabular-nums ${c.left > 0 ? 'text-money' : 'text-bad'}`}>{pay(c.left)}</span></span>
                    <span>{c.workers} wallet{c.workers === 1 ? '' : 's'}, {c.questions} question{c.questions === 1 ? '' : 's'} as the AI</span>
                    <span>made {dayAndClock(c.createdAt)}</span>
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={BTN_SECOND} onClick={async () => setCopied((await copy(linkOf(c.code))) ? c.code : null)}>{copied === c.code ? 'Link copied' : 'Copy link'}</button>
                  <button type="button" className={BTN_SECOND} onClick={() => void changeBudget(c)}>Change budget</button>
                  <button type="button" className={BTN_DANGER} onClick={() => void remove(c)}>Take away</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ flags
export function FlagsTab({ password, onProblem }: TabProps) {
  const access = { adminPassword: password };
  const [workers, setWorkers] = useState<AdminFlaggedWorker[] | null>(null);
  const load = useCallback(async () => {
    try { setWorkers((await api<AdminFlagsRes>('/admin/flags', { adminPassword: password })).workers); } catch (e) { onProblem(e); }
  }, [password, onProblem]);
  useEffect(() => { void load(); }, [load]);

  const unblock = async (w: AdminFlaggedWorker) => {
    if (!window.confirm(`Let worker ${w.shortId} work again? Their hidden-check score starts again from zero.`)) return;
    try { await api(`/admin/workers/${encodeURIComponent(w.id)}/unblock`, access, { method: 'POST', body: { freshStart: true } }); await load(); } catch (e) { onProblem(e); }
  };
  const block = async (w: AdminFlaggedWorker) => {
    const reason = window.prompt(`Block worker ${w.shortId}? They will get no more tasks. Write the reason:`);
    if (reason === null || !reason.trim()) return;
    try { await api(`/admin/workers/${encodeURIComponent(w.id)}/block`, access, { method: 'POST', body: { reason } }); await load(); } catch (e) { onProblem(e); }
  };

  return (
    <section className={CARD}>
      <h2 className="text-xl font-black">Flags</h2>
      <p className="mb-3 text-sm text-ink-2">Workers the checks have blocked, and workers with a payment that looked wrong.</p>
      {!workers ? <p className="text-sm text-ink-3">Loading…</p> : workers.length === 0 ? <p className="text-sm text-ink-2">Nothing is flagged. No worker is blocked.</p> : (
        <ul className="flex flex-col">
          {workers.map((w) => (
            <li key={w.id} className="flex flex-wrap items-start justify-between gap-3 border-t border-line py-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-medium text-ink">{w.shortId}</span>
                  {w.isDemo && <span className={`${PILL} bg-wait-soft text-wait`}>demo</span>}
                  {w.isJudge && <span className={`${PILL} bg-sunk text-ink-2`}>judge</span>}
                  <span className={`${PILL} ${w.blocked ? 'bg-bad-soft text-bad' : 'bg-wait-soft text-wait'}`}>{w.blocked ? 'blocked' : 'flagged, not blocked'}</span>
                </p>
                {w.blocked && <p className="mt-1 text-sm text-ink">Why: {w.blockedReason ?? 'no reason was written down'}</p>}
                {w.flags.map((f, i) => <p key={i} className="mt-1 text-sm text-ink">Payment flag, {dayAndClock(f.at)}: {f.reason}</p>)}
                <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-ink-3">
                  <span>Hidden checks: {w.hiddenChecks.correct} of {w.hiddenChecks.seen} right{w.hiddenChecks.percent !== null ? ` (${w.hiddenChecks.percent}%)` : ''}</span>
                  <span>Paid {w.paidCount} times, {pay(w.paidTotal)}</span>
                  <span>Last seen {w.lastSeenAt ? dayAndClock(w.lastSeenAt) : 'never'}</span>
                  <Links links={w.links} />
                </p>
              </div>
              {w.blocked
                ? <button type="button" className={BTN_SECOND} onClick={() => void unblock(w)}>Unblock</button>
                : <button type="button" className={BTN_DANGER} onClick={() => void block(w)}>Block</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ budget
function Row({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-control bg-sunk px-3 py-2">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="text-lg font-black tabular-nums text-ink">{value}</dd>
      {sub && <dd className="text-xs text-ink-3">{sub}</dd>}
    </div>
  );
}

function TopUp({ title, what, wallet }: { title: string; what: string; wallet: AdminWalletMoney }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-control border border-line p-3">
      <p className="font-medium text-ink">{title}</p>
      <p className="text-sm text-ink-2">{what}</p>
      <p className="mt-2 text-lg font-black tabular-nums text-ink">{wallet.onChain === null ? 'Balance not known right now' : ckb(wallet.onChain)}{wallet.onChainCoin !== null && SCREEN_COIN.udt ? ` and ${pay(wallet.onChainCoin)}` : ''}</p>
      {wallet.onChainPlain !== null && wallet.onChain !== null && wallet.onChainPlain < wallet.onChain && (
        <p className="text-sm text-ink-2">Only {ckb(wallet.onChainPlain)} of that is plain CKB. That is what can start a new pay line or starting coins; the rest is locked inside token cells.</p>
      )}
      {wallet.address ? (
        <>
          <p className="mt-1 break-all font-mono text-xs text-ink-2">{wallet.address}</p>
          <p className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" className={BTN_SECOND} onClick={async () => setCopied(await copy(wallet.address ?? ''))}>{copied ? 'Address copied' : 'Copy address to top up'}</button>
            <Links links={wallet.links} />
          </p>
        </>
      ) : <p className="mt-1 text-sm text-wait">Address not known right now.</p>}
    </div>
  );
}

export function BudgetTab({ password, onProblem }: TabProps) {
  const [b, setB] = useState<AdminBudgetRes | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try { setB(await api<AdminBudgetRes>('/admin/budget', { adminPassword: password })); } catch (e) { onProblem(e); } finally { setBusy(false); }
  }, [password, onProblem]);
  useEffect(() => { void load(); }, [load]);

  if (!b) return <section className={CARD}><p className="text-sm text-ink-3">Asking our server&apos;s wallet and the chain…</p></section>;
  return (
    <div className="flex flex-col gap-5">
      <section className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-black">What we can still pay</h2>
          <button type="button" className={BTN_SECOND} onClick={() => void load()} disabled={busy}>{busy ? 'Checking…' : `Check again (last ${clock(b.checkedAt)})`}</button>
        </div>
        <p className="mb-3 text-sm text-ink-2">These are numbers only. Nothing on this tab moves money.</p>
        {!b.walletReachable && <p className="mb-3 rounded-control bg-wait-soft px-3 py-2 text-sm text-wait" role="status">{b.message}</p>}
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Row label="Ready to pay out in pay lines" value={pay(b.payLines.ours)} sub={`${b.payLines.ready} ready, ${b.payLines.opening} opening`} />
          <Row label="We owe right now" value={pay(b.owed.amount)} sub={`${b.owed.payments} answers passed, not paid yet`} />
          {b.owedOtherCoins.map((o) => (
            <Row key={o.coin} label={`Still owed in ${o.coin.toUpperCase()} (the coin before)`} value={pay(o.amount, o.coin)} sub={`${o.payments} answers. Not paid in the new coin by itself: switch back to pay them, or pay these workers by hand`} />
          ))}
          <Row label="New workers today" value={`${b.workers.fundedToday} of ${b.workers.maxPerDay}`} sub={`${b.workers.leftToday} left today, ${b.workers.deniedTodayByCap} turned away`} />
          <Row label="More new workers we can afford" value={b.newWorkersCovered === null ? 'not known' : `about ${b.newWorkersCovered}`} sub={b.payCoin === 'ckb' ? `${b.startCoinsCkb} CKB coins + ${b.payLineCkb} CKB pay line each` : `${b.startCoinsCkb} CKB coins + a pay line of ${b.payLineCoins} ${SCREEN_COIN.symbol} and ${b.payLineCkb} CKB each`} />
          <Row label="Kept for judges" value={pay(b.judgeCodes.left)} sub={`${b.judgeCodes.count} codes, ${pay(b.judgeCodes.used)} used`} />
          <Row label="Held by workers and AIs" value={pay(b.payLines.theirs)} sub="their side of the pay lines" />
          <Row label="New workers, last 24 hours" value={String(b.workers.fundedLast24h)} sub="judges included" />
        </dl>
      </section>
      <section className={CARD}>
        <h2 className="text-xl font-black">Top up</h2>
        <p className="mb-3 text-sm text-ink-2">To add budget, send testnet CKB (for example from the faucet){SCREEN_COIN.udt ? ` and ${SCREEN_COIN.symbol} to our server's wallet` : ''} to one of these addresses. It shows here about a minute later.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <TopUp title="Our server's wallet" what="Pays for opening a pay line with each new worker." wallet={b.serverWallet} />
          {b.startCoinsWallet.sameAsServerWallet
            ? <p className="rounded-control border border-line p-3 text-sm text-ink-2">Starting coins are sent from the same wallet.</p>
            : b.startCoinsWallet.configured
              ? <TopUp title="Starting-coins wallet" what={`Sends ${b.startCoinsCkb} CKB to each new worker who passes the test.`} wallet={b.startCoinsWallet} />
              : <p className="rounded-control border border-line p-3 text-sm text-wait">The starting-coins wallet is not set up on this server, so new workers cannot get coins.</p>}
        </div>
      </section>
    </div>
  );
}
