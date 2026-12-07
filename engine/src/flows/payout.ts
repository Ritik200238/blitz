// Paying a worker for one passed answer (BUILD-PLAN 4.4, FIBER-GUIDE block 6).
//
//   awaiting_invoice --(worker's wallet posts an invoice)--> invoiced
//   invoiced, payer 'server': the hub pays at once -> paying -> paid | back to awaiting_invoice (max 3 tries) | failed
//   invoiced, payer 'ai':     stored for the "ask" part, which hands the offer to the AI and marks it paid
//
// Rules that keep money safe:
//   - A payment row is claimed with a compare-and-set UPDATE before every step, so two requests can never both pay it.
//   - 'paying' is written to the database BEFORE the hub is asked to pay. After a crash the ticker asks the hub
//     what happened to that payment hash instead of guessing.
//   - If we do not know whether the hub got the order (timeout), the row stays 'paying'. It only goes back to
//     "ask for a new invoice" when the hub itself says the payment failed or that it never heard of it.
//   - The payment secret is stored only after the payment settled, and never goes into an event.
import type { InvoiceReq, LastHop, LockedAnswerPayload, AnswerType, AnswerValue } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { getHub, hubPubkey, peerConnected, type FiberPayment } from '../fiber/hub.ts';
import { checkInvoice, invoiceFacts, normHash } from '../fiber/invoice.ts';
import { RpcError } from '../fiber/rpc.ts';
import { checkSwap } from '../fiber/swap.ts';
import type { WorkerRow } from '../session.ts';
import { fromHex, normPubkey, parseJson } from '../util.ts';

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

/** How often we ask the hub whether the payment settled. Tested with 40 ms; payments take 140-700 ms. */
const POLL_MS = 25;
/** How long the worker's request waits for the payment. Past this the ticker finishes the job. */
const ANSWER_WAIT_MS = 20_000;
/** Tries per payment before it is marked failed for good. */
export const MAX_PAY_ATTEMPTS = 3;
/** An invoice must still be valid this long when it arrives. */
const MIN_INVOICE_LIFE_MS = 30_000;
/** An expired invoice is recycled only this long after its expiry, so a payment that started just in time can finish. */
const EXPIRY_GRACE_MS = 10_000;
/** The ticker leaves a 'paying' row alone while the request that started it may still be watching it. */
const RESUME_AFTER_MS = 5_000;

export interface PaymentRow {
  id: string;
  answer_id: string;
  worker_id: string;
  task_id: string;
  payer: string;
  amount: number;
  fee: number | null;
  state: string;
  invoice: string | null;
  payment_hash: string | null;
  ciphertext: string | null;
  iv: string | null;
  last_hop: string | null;
  preimage: string | null;
  pay_started_at: number | null;
  pay_ms: number | null;
  attempts: number;
  error: string | null;
  created_at: number;
  invoiced_at: number | null;
  paid_at: number | null;
}

/** A request we turn down. `status` and `error` go straight into the API answer. */
export class Refusal extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422 | 503,
    readonly error: string,
    message: string,
  ) {
    super(message);
    this.name = 'Refusal';
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const short = (e: unknown) => ((e as Error)?.message ?? String(e)).slice(0, 300);
const getPayment = (id: string) => getDb().prepare('SELECT * FROM payments WHERE id = ?').get(id) as PaymentRow | undefined;
const ids = (p: PaymentRow) => ({ workerId: p.worker_id, taskId: p.task_id, paymentId: p.id });

/** Payments a request of this process is paying right now. The ticker keeps its hands off these. */
const inHand = new Set<string>();
/** When each stored invoice runs out (payment id -> hash + time). Rebuilt from the invoice itself after a restart. */
const expiryCache = new Map<string, { hash: string; expiresAt: number | null }>();

export function resetPayoutForTests(): void {
  inHand.clear();
  expiryCache.clear();
}

// ---------------------------------------------------------------------------------------------
// 1. The worker's wallet posts an invoice
// ---------------------------------------------------------------------------------------------

const INVOICE_WORDS: Record<string, string> = {
  invoice_currency: 'This payment request is not for practice money.',
  invoice_amount: 'This payment request is for a different amount than the task pays.',
  invoice_hash: 'This payment request does not match the locked answer.',
  invoice_payee: 'This payment request is for a different wallet.',
  invoice_algorithm: 'This payment request uses a lock we do not accept.',
  invoice_expired: 'This payment request has run out. Please make a new one.',
  invoice_no_hints: 'This payment request cannot be reached by the payer. Please make a new one.',
};

const sameOutpoint = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Checks an invoice against the payment it is for and stores it ('invoiced').
 * `already` is true when exactly this invoice was stored before (the page retried): nothing changes then.
 */
export async function acceptInvoice(w: WorkerRow, req: InvoiceReq): Promise<{ payment: PaymentRow; already: boolean }> {
  const p = getPayment(req.paymentId);
  // Someone else's payment looks exactly like one that does not exist.
  if (!p || p.worker_id !== w.id) throw new Refusal(404, 'no_such_payment', 'We cannot find that payment.');

  const hash = normHash(req.paymentHash);
  if (p.state !== 'awaiting_invoice') {
    if (p.payment_hash === hash && (p.state === 'invoiced' || p.state === 'paying' || p.state === 'paid')) return { payment: p, already: true };
    throw new Refusal(409, 'wrong_state', 'This payment is not waiting for a payment request.');
  }
  if (w.channel_state !== 'ready' || !w.channel_outpoint) throw new Refusal(409, 'pay_line_not_ready', 'Your pay line is not ready yet.');

  // The last hop is what an AI uses to find this worker's private pay line. It must be OUR server and THIS pay line.
  const hop: LastHop = req.lastHop;
  if (normPubkey(hop.pubkey) !== (await hubPubkey()) || !sameOutpoint(hop.channel_outpoint, w.channel_outpoint)) {
    throw new Refusal(422, 'bad_last_hop', 'This payment request does not go through your pay line with us.');
  }

  const used = getDb().prepare('SELECT 1 FROM payments WHERE payment_hash = ? AND id != ? LIMIT 1').get(hash, p.id);
  // One secret per answer: a reused secret would open two answers for the price of one, and Fiber refuses to pay a hash twice.
  if (used) throw new Refusal(409, 'invoice_reused', 'This payment request was used before. Please make a new one.');

  const hub = getHub();
  const payer = p.payer === 'ai' ? 'ai' : 'server';
  let parsed;
  let peers;
  try {
    // Asked together: both are needed before money can move, and the worker is waiting.
    [parsed, peers] = await Promise.all([hub.parseInvoice(req.invoice), payer === 'server' ? hub.listPeers() : Promise.resolve(null)]);
  } catch (e) {
    if (e instanceof RpcError && e.answered && e.method === 'parse_invoice') throw new Refusal(422, 'bad_invoice', 'We could not read this payment request.');
    console.error(`[payout] the hub did not answer: ${short(e)}`);
    throw new Refusal(503, 'server_wallet_down', 'Our server cannot pay right now. We will try again in a moment.');
  }

  const facts = invoiceFacts(parsed);
  const problem = checkInvoice(facts, {
    amount: p.amount,
    paymentHash: hash,
    payee: w.pubkey,
    nowMs: now(),
    minLifeMs: MIN_INVOICE_LIFE_MS,
    needsRoutingHints: payer === 'ai',
  });
  if (problem) {
    logEvent('payment.invoice_refused', ids(p), { problem });
    throw new Refusal(422, problem, INVOICE_WORDS[problem] ?? 'This payment request is not right.');
  }

  // "Pay only while the worker's page is open": the hub must see the wallet, or the payment has nowhere to go.
  // Not stored and not counted as a try: the page simply posts again once its wallet is connected.
  if (peers && !peerConnected(peers, w.pubkey)) throw new Refusal(503, 'wallet_not_connected', 'Your wallet is not connected to our server yet.');

  const at = now();
  const stored = getDb()
    .prepare(
      `UPDATE payments SET state = 'invoiced', invoice = ?, payment_hash = ?, ciphertext = ?, iv = ?, last_hop = ?, invoiced_at = ?, error = NULL
       WHERE id = ? AND state = 'awaiting_invoice'`,
    )
    .run(req.invoice, hash, req.ciphertext.toLowerCase(), req.iv.toLowerCase(), JSON.stringify(hop), at, p.id);
  // Another request for the same payment got here first while we were talking to the hub.
  if (stored.changes !== 1) throw new Refusal(409, 'wrong_state', 'This payment is not waiting for a payment request.');

  expiryCache.set(p.id, { hash, expiresAt: facts.expiresAt });
  logEvent('payment.invoiced', ids(p), { amount: p.amount, payer, paymentHash: hash, expiresAt: facts.expiresAt });
  return { payment: getPayment(p.id)!, already: false };
}

// ---------------------------------------------------------------------------------------------
// 2. The hub pays
// ---------------------------------------------------------------------------------------------

/** The answer this payment is for, as the wallet was asked to lock it. */
function lockedAnswerOf(p: PaymentRow): LockedAnswerPayload | null {
  const r = getDb()
    .prepare('SELECT t.answer_type AS type, a.value AS value FROM answers a JOIN tasks t ON t.id = a.task_id WHERE a.id = ?')
    .get(p.answer_id) as { type: string; value: string | null } | undefined;
  const value = r ? parseJson<AnswerValue>(r.value) : null;
  if (!r || value == null) return null;
  return { taskId: p.task_id, answerId: p.answer_id, type: r.type as AnswerType, value };
}

function settlePaid(id: string, pay: FiberPayment, payMs: number): void {
  const db = getDb();
  const fee = fromHex(pay.fee ?? '0x0');
  const preimage = pay.payment_preimage ? normHash(pay.payment_preimage) : null;
  const done = db
    .prepare("UPDATE payments SET state = 'paid', fee = ?, pay_ms = ?, preimage = ?, paid_at = ?, error = NULL WHERE id = ? AND state = 'paying'")
    .run(fee, payMs, preimage, now(), id);
  if (done.changes !== 1) return;
  const p = getPayment(id)!;
  logEvent('payment.paid', ids(p), { amount: p.amount, fee, payMs, payer: 'server', paymentHash: p.payment_hash });

  // The money has moved and stays moved. What we check now is whether it bought what it should have.
  const want = lockedAnswerOf(p);
  const problem = want ? checkSwap({ preimage, paymentHash: p.payment_hash!, iv: p.iv!, ciphertext: p.ciphertext! }, want) : 'wrong_answer';
  if (problem) logEvent('payment.flag', ids(p), { problem, paymentHash: p.payment_hash });
}

function settleFailed(id: string, error: string): void {
  const db = getDb();
  const p = getPayment(id);
  if (!p || p.state !== 'paying') return;
  const reason = error.slice(0, 300);
  if (p.attempts < MAX_PAY_ATTEMPTS) {
    // The old invoice is dead on the hub. Ask the wallet for a new one (it comes with a new secret).
    const back = db
      .prepare(
        `UPDATE payments SET state = 'awaiting_invoice', invoice = NULL, payment_hash = NULL, ciphertext = NULL, iv = NULL, last_hop = NULL,
           invoiced_at = NULL, pay_started_at = NULL, error = ? WHERE id = ? AND state = 'paying'`,
      )
      .run(reason, id);
    if (back.changes === 1) {
      expiryCache.delete(id);
      logEvent('payment.retry', ids(p), { attempt: p.attempts, of: MAX_PAY_ATTEMPTS, error: reason });
    }
  } else {
    const dead = db.prepare("UPDATE payments SET state = 'failed', error = ? WHERE id = ? AND state = 'paying'").run(reason, id);
    if (dead.changes === 1) logEvent('payment.failed', ids(p), { attempts: p.attempts, error: reason });
  }
}

const settled = (pay: FiberPayment) => pay.status === 'Success' || pay.status === 'Failed';

/** Ask the hub until the payment is over or the time is up. Returns the last thing the hub said. */
async function follow(hash: string, first: FiberPayment, until: number): Promise<FiberPayment> {
  const hub = getHub();
  let pay = first;
  while (!settled(pay) && Date.now() < until) {
    await sleep(POLL_MS);
    try {
      pay = await hub.getPayment(hash);
    } catch {
      /* one missed answer changes nothing: ask again */
    }
  }
  // "Success" normally arrives with the secret. If it did not, ask once more before judging the proof.
  if (pay.status === 'Success' && !pay.payment_preimage) {
    try {
      pay = await hub.getPayment(hash);
    } catch {
      /* keep what we have; the swap check will flag the missing proof */
    }
  }
  return pay;
}

/**
 * Pays one stored invoice from the hub and waits (up to `waitMs`) for it to settle.
 * Safe to call twice: only the caller that wins the claim pays.
 */
export async function payFromHub(paymentId: string, waitMs = ANSWER_WAIT_MS): Promise<void> {
  const db = getDb();
  const before = getPayment(paymentId);
  if (!before || before.payer !== 'server' || before.state !== 'invoiced' || !before.invoice || !before.payment_hash) return;

  const started = now();
  const claim = db
    .prepare("UPDATE payments SET state = 'paying', pay_started_at = ?, attempts = attempts + 1, error = NULL WHERE id = ? AND state = 'invoiced'")
    .run(started, paymentId);
  if (claim.changes !== 1) return;

  inHand.add(paymentId);
  try {
    logEvent('payment.paying', ids(before), { amount: before.amount, attempt: before.attempts + 1 });
    let first: FiberPayment;
    try {
      first = await getHub().sendPayment(before.invoice);
    } catch (e) {
      if (e instanceof RpcError && e.answered) {
        settleFailed(paymentId, short(e)); // the hub said no: nothing was sent
      } else {
        // No clear answer. The row stays 'paying'; resumePaying() asks the hub what it knows.
        logEvent('payment.unclear', ids(before), { error: short(e) });
      }
      return;
    }
    const last = await follow(before.payment_hash, first, started + waitMs);
    if (last.status === 'Success') settlePaid(paymentId, last, now() - started);
    else if (last.status === 'Failed') settleFailed(paymentId, last.failed_error ?? 'the payment failed');
    // else: still on its way after waitMs. Left as 'paying' for the ticker.
  } finally {
    inHand.delete(paymentId);
  }
}

// ---------------------------------------------------------------------------------------------
// 3. The ticker: finish what a request or an earlier run of the engine left open
// ---------------------------------------------------------------------------------------------

const hubNeverHeardOfIt = (e: unknown) => e instanceof RpcError && e.answered && /not found|no such|unknown payment|does not exist/i.test(e.message);

/** 'paying' rows nobody is watching: ask the hub what became of them. */
export async function resumePaying(): Promise<void> {
  const hub = getHub();
  const rows = getDb()
    .prepare("SELECT * FROM payments WHERE state = 'paying' AND pay_started_at < ? ORDER BY pay_started_at")
    .all(now() - RESUME_AFTER_MS) as PaymentRow[];
  for (const p of rows) {
    if (inHand.has(p.id) || !p.payment_hash || !p.invoice) continue;
    let pay: FiberPayment;
    try {
      pay = await hub.getPayment(p.payment_hash);
    } catch (e) {
      if (!hubNeverHeardOfIt(e)) continue; // hub not reachable: ask again next time
      // The engine stopped between writing 'paying' and telling the hub. Nothing was sent, so sending now is the first send.
      inHand.add(p.id);
      try {
        const first = await hub.sendPayment(p.invoice);
        pay = await follow(p.payment_hash, first, Date.now() + 5_000);
        logEvent('payment.resent', ids(p), { why: 'the hub had no record of it' });
      } catch (e2) {
        if (e2 instanceof RpcError && e2.answered) settleFailed(p.id, short(e2));
        continue;
      } finally {
        inHand.delete(p.id);
      }
    }
    if (pay.status === 'Success') {
      // We were not watching when it settled, so use the hub's own clock for the pay time.
      const settledAt = pay.last_updated_at ? fromHex(pay.last_updated_at) : now();
      settlePaid(p.id, pay, Math.max(0, settledAt - (p.pay_started_at ?? settledAt)));
    } else if (pay.status === 'Failed') {
      settleFailed(p.id, pay.failed_error ?? 'the payment failed');
    }
  }
}

/** Server-paid invoices that were stored but never paid (the request died in between): pay them now. */
export async function payStragglers(): Promise<void> {
  const rows = getDb()
    .prepare(
      `SELECT p.id, w.pubkey FROM payments p JOIN workers w ON w.id = p.worker_id
       WHERE p.state = 'invoiced' AND p.payer = 'server' AND p.invoiced_at < ? ORDER BY p.invoiced_at`,
    )
    .all(now() - RESUME_AFTER_MS) as { id: string; pubkey: string }[];
  if (rows.length === 0) return;
  const peers = await getHub().listPeers();
  for (const r of rows) {
    if (inHand.has(r.id) || !peerConnected(peers, r.pubkey)) continue; // offline: the expiry sweep recycles it later
    await payFromHub(r.id, 5_000);
  }
}

/** When does this stored invoice run out? From memory, else read from the invoice itself. */
async function expiryOf(p: PaymentRow): Promise<number | null> {
  const known = expiryCache.get(p.id);
  if (known && known.hash === p.payment_hash) return known.expiresAt;
  const facts = invoiceFacts(await getHub().parseInvoice(p.invoice!));
  expiryCache.set(p.id, { hash: p.payment_hash!, expiresAt: facts.expiresAt });
  return facts.expiresAt;
}

/**
 * An unpaid invoice past its expiry goes back to 'awaiting_invoice', so the wallet is asked for a new one.
 * Pass a worker id to look only at that worker's payments (the sync call does).
 */
export async function expireInvoices(workerId?: string): Promise<number> {
  const db = getDb();
  const rows = (
    workerId
      ? db.prepare("SELECT * FROM payments WHERE state = 'invoiced' AND worker_id = ?").all(workerId)
      : db.prepare("SELECT * FROM payments WHERE state = 'invoiced'").all()
  ) as PaymentRow[];
  let recycled = 0;
  for (const p of rows) {
    if (inHand.has(p.id) || !p.invoice || !p.payment_hash) continue;
    let expiresAt: number | null;
    try {
      expiresAt = await expiryOf(p);
    } catch {
      continue; // hub not reachable: look again next time
    }
    if (expiresAt === null || now() < expiresAt + EXPIRY_GRACE_MS) continue;
    const back = db
      .prepare(
        `UPDATE payments SET state = 'awaiting_invoice', invoice = NULL, payment_hash = NULL, ciphertext = NULL, iv = NULL, last_hop = NULL,
           invoiced_at = NULL, error = 'the payment request ran out' WHERE id = ? AND state = 'invoiced' AND payment_hash = ?`,
      )
      .run(p.id, p.payment_hash);
    if (back.changes === 1) {
      expiryCache.delete(p.id);
      recycled++;
      logEvent('payment.expired', ids(p), { payer: p.payer, paymentHash: p.payment_hash });
    }
  }
  return recycled;
}

/**
 * Backstop for AI-paid tasks: the worker's wallet saw these invoices settle. Normally the AI's proof marks
 * the payment paid first; this catches the case where the AI paid and then never told us.
 * Only the caller's own AI-paid payments that are still 'invoiced' can be touched.
 */
export function markSettledByWallet(w: WorkerRow, hashes: string[]): number {
  const db = getDb();
  let marked = 0;
  for (const raw of hashes) {
    const hash = normHash(raw);
    const p = db.prepare("SELECT * FROM payments WHERE payment_hash = ? AND worker_id = ? AND payer = 'ai' AND state = 'invoiced'").get(hash, w.id) as PaymentRow | undefined;
    if (!p) continue;
    const done = db.prepare("UPDATE payments SET state = 'paid', paid_at = ?, error = NULL WHERE id = ? AND state = 'invoiced'").run(now(), p.id);
    if (done.changes !== 1) continue;
    expiryCache.delete(p.id);
    marked++;
    logEvent('payment.paid', ids(p), { amount: p.amount, payer: 'ai', paymentHash: hash, seenBy: 'worker_wallet' });
  }
  return marked;
}

/** One pass of the payments lane. Each part stands alone: one failing does not stop the others. */
export async function paymentsStep(): Promise<void> {
  const problems: unknown[] = [];
  for (const part of [resumePaying, payStragglers, expireInvoices]) {
    try {
      await part();
    } catch (e) {
      problems.push(e);
    }
  }
  if (problems.length > 0) throw problems[0];
}
