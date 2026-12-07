// The live feed of the Inside view: rows of the `events` table, turned into something safe to show a judge.
//
// A judge is also a worker, so this file is careful about what it lets out:
//  - never an answer value, a known answer or the AI's guess;
//  - never which task an event belongs to (no task id, no question, no payment id): together with
//    "passed at once" that would tell a worker which tasks are hidden checks, and a payment id opens a receipt
//    that shows the answer;
//  - events about hidden checks are left out completely: no event type names them, so they are found by
//    the kind of task the event (or its payment) belongs to;
//  - nothing from the event's free-form data except a short reason and on-chain transaction hashes;
//  - a worker is shown by a short wallet id only;
//  - 'hub.peers_checked' (a routine check written every few seconds) is left out so it does not drown the feed.
import type { ExplorerLink, FeedItem, InsideFeedRes, JAnswerType } from './judge-api.ts';
import { addressLink, compact, fundingTxOf, shortId, txLink } from './explorer.ts';
import { roAll, roGet } from './ro-db.ts';

type Tone = FeedItem['tone'];

/** Plain words for the event types the engine writes. Unknown types still show, with a tidied-up name. */
const TITLES: Record<string, [string, Tone]> = {
  'worker.registered': ['A new worker opened a wallet', 'info'],
  'test.passed': ['Passed the test task', 'good'],
  'test.failed': ['Did not pass the test task', 'bad'],
  'coins.sending': ['Sending starting coins', 'info'],
  'coins.sent': ['Starting coins sent', 'money'],
  'coins.confirmed': ['Starting coins arrived', 'good'],
  'coins.denied': ['Starting coins refused', 'bad'],
  'coins.failed': ['Starting coins could not be sent', 'bad'],
  'coins.retry': ['Sending starting coins again', 'info'],
  'coins.reset': ['Starting coins will be sent again', 'info'],
  'coins.error': ['Starting coins hit a problem', 'bad'],
  'coins.unclear': ['Not sure yet if starting coins went out', 'info'],
  'worker.login': ['A worker came back', 'info'],
  'worker.online': ['A worker opened the page', 'info'],
  'worker.offline': ['A worker closed the page', 'info'],
  'payment.created': ['Pay is lined up for a passed answer', 'info'],
  'payment.released': ['Pay line ready: waiting pay can go out', 'info'],
  'payment.expired': ['A pay request ran out of time; asking again', 'info'],
  'payment.retry': ['Trying the payment again', 'info'],
  'payment.resent': ['Payment sent again', 'info'],
  'payment.unclear': ['Not sure yet if the payment went through', 'info'],
  'payment.invoice_refused': ["A worker's pay request was refused", 'bad'],
  'ask.offered': ['An answer is ready for the AI to pay for', 'info'],
  'ask.cancelled': ['An AI took its question back', 'info'],
  'ai_client.created': ['A new AI signed up', 'info'],
  'hub.mismatch': ["Our server's wallet id does not match the settings", 'bad'],
  'payline.opening': ['Pay line is opening', 'info'],
  'payline.retry': ['Trying again to open the pay line', 'info'],
  'payline.ready': ['Pay line is ready', 'good'],
  'payline.failed': ['Pay line could not open', 'bad'],
  'payline.closing': ['Cash out started', 'info'],
  'payline.closed': ['Cash out finished', 'good'],
  'answer.passed': ['Answer passed its check', 'good'],
  'answer.failed': ['Answer did not pass its check', 'bad'],
  'answer.pending': ['Answer is waiting for other workers to agree', 'info'],
  'payment.queued': ['Pay is waiting for the pay line', 'info'],
  'payment.invoiced': ['Worker asked to be paid', 'info'],
  'payment.paying': ['Paying', 'info'],
  'payment.paid': ['Paid', 'money'],
  'payment.failed': ['Payment did not go through', 'bad'],
  'payment.flag': ['Payment flagged for our team to look at', 'bad'],
  'payment.wallet_settled': ["The worker's wallet says it was paid; waiting for the AI's proof", 'info'],
  'payment.revived': ['Trying a failed payment again', 'info'],
  'payment.covered': ['Our server pays an answer the AI no longer waited for', 'money'],
  'coins.resent': ['Starting coins sent again (the same transfer)', 'info'],
  'worker.marked_demo': ['Our demo worker joined', 'info'],
  'ask.created': ['An AI asked a question', 'info'],
  'ask.settled': ['An AI paid and got its answer', 'money'],
  'ask.expired': ['An AI question ran out of time', 'info'],
  'task.created': ['A new task was added', 'info'],
  'worker.blocked': ['Worker stopped by the checks', 'bad'],
  'worker.unblocked': ['Worker allowed back by our team', 'info'],
  'admin.paused': ['Our team paused new tasks', 'bad'],
  'admin.resumed': ['Our team switched tasks back on', 'good'],
  'admin.task_added': ['Our team added a task', 'info'],
  'admin.task_cancelled': ['Our team cancelled a task', 'info'],
  'admin.code_created': ['Our team made a judge code', 'info'],
  'admin.code_changed': ['Our team changed a judge budget', 'info'],
  'admin.code_removed': ['Our team removed a judge code', 'info'],
  'admin.worker_blocked': ['Our team blocked a worker', 'bad'],
  'admin.worker_unblocked': ['Our team unblocked a worker', 'info'],
};

function titleFor(type: string): [string, Tone] {
  const known = TITLES[type];
  if (known) return known;
  const words = type.replace(/[._]+/g, ' ').trim();
  const title = words ? words[0].toUpperCase() + words.slice(1) : 'Something happened';
  const tone: Tone = /fail|denied|flag|block|error/.test(type) ? 'bad' : /paid|sent/.test(type) ? 'money' : /passed|ready|confirmed/.test(type) ? 'good' : 'info';
  return [title, tone];
}

/**
 * A reason is only shown for these kinds of event. Never for answers or tests (a reason there could describe
 * the check), and never for admin events (what our team typed about a worker is not for the public feed).
 */
const DETAIL_TYPES = /^(coins|payline|payment|worker)\./;

/** Cuts a reason down to something safe: short, and with any long code-like run (invoice, key, hash) removed. */
export function safeDetail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/(0x)?[A-Za-z0-9_\-+/=]{32,}/g, '[…]')
    .trim();
  if (!cleaned) return null;
  return cleaned.length > 140 ? `${cleaned.slice(0, 139)}…` : cleaned;
}

function dataObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const firstString = (data: Record<string, unknown>, keys: string[]): string | null => {
  for (const k of keys) if (typeof data[k] === 'string' && data[k]) return data[k] as string;
  return null;
};
const safeAmount = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

interface FeedRow {
  id: number; at: number; type: string; data: string | null;
  worker_id: string | null;
  pubkey: string | null; is_demo: number | null; judge_code: string | null; address: string | null;
  coins_tx: string | null; channel_outpoint: string | null;
  amount: number | null; fee: number | null; pay_ms: number | null; payer: string | null;
  answer_type: string | null; ai_client_id: string | null; ai_is_demo: number | null; task_kind: string | null;
}

function toItem(r: FeedRow): FeedItem {
  const [title, tone] = titleFor(r.type);
  const data = dataObject(r.data);
  const links: (ExplorerLink | null)[] = [];
  if (r.type.startsWith('coins.')) {
    links.push(txLink(firstString(data, ['tx', 'txHash', 'tx_hash', 'coinsTx', 'coins_tx']) ?? r.coins_tx, 'Starting coins on the chain'));
  } else if (r.type.startsWith('payline.')) {
    const outpoint = firstString(data, ['outpoint', 'channelOutpoint', 'channel_outpoint']) ?? r.channel_outpoint;
    links.push(txLink(fundingTxOf(outpoint), 'Pay line opened on the chain'));
    links.push(txLink(firstString(data, ['closeTx', 'close_tx', 'shutdownTx', 'shutdown_tx', 'tx', 'txHash', 'tx_hash']), 'Cash out on the chain'));
  } else if (r.type === 'worker.registered') {
    links.push(addressLink(r.address, "Worker's wallet on the chain"));
  }
  const isAi = r.payer === 'ai' || (r.payer == null && r.task_kind === 'ai');
  const answerType = r.answer_type === 'yes_no' || r.answer_type === 'choice' || r.answer_type === 'number' ? (r.answer_type as JAnswerType) : null;
  return {
    id: r.id,
    at: r.at,
    type: r.type,
    title,
    tone,
    worker: r.pubkey ? { shortId: shortId(r.pubkey), isDemo: r.is_demo === 1, isJudge: r.judge_code != null } : null,
    payer: r.payer === 'ai' ? 'ai' : r.payer === 'server' ? 'server' : isAi ? 'ai' : null,
    aiIsDemo: isAi && r.ai_is_demo === 1,
    answerType,
    amount: r.amount ?? safeAmount(data.amount),
    fee: r.fee,
    payMs: r.pay_ms,
    detail: DETAIL_TYPES.test(r.type) ? safeDetail(data.reason ?? data.error ?? data.message) : null,
    links: compact(links),
  };
}

export const FEED_DEFAULT_LIMIT = 60;
export const FEED_MAX_LIMIT = 200;

export function insideFeed(after: number, limit: number): InsideFeedRes {
  const rows = roAll<FeedRow>(
    `SELECT e.id, e.at, e.type, e.data, e.worker_id,
            w.pubkey, w.is_demo, w.judge_code, w.address, w.coins_tx, w.channel_outpoint,
            p.amount, p.fee, p.pay_ms, p.payer,
            t.answer_type, t.ai_client_id, t.kind AS task_kind,
            ac.is_demo AS ai_is_demo
     FROM events e
     LEFT JOIN workers w ON w.id = e.worker_id
     LEFT JOIN payments p ON p.id = e.payment_id
     LEFT JOIN tasks t ON t.id = COALESCE(e.task_id, p.task_id)
     LEFT JOIN ai_clients ac ON ac.id = t.ai_client_id
     WHERE e.id > ?
       AND e.type != 'hub.peers_checked'
       AND (t.kind IS NULL OR t.kind != 'golden')
     ORDER BY e.id DESC
     LIMIT ?`,
    after,
    limit,
  );
  // lastId covers left-out events too, so the page does not ask for them again and again.
  const newest = roGet<{ id: number | null }>('SELECT MAX(id) AS id FROM events')?.id ?? 0;
  return { items: rows.map(toItem), lastId: Math.max(after, newest) };
}
