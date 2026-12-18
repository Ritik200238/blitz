// Prepaid AI keys: the second way for an AI to pay, next to running its own Fiber node.
//
//   Own node (no trust needed): the AI pays each worker's invoice itself; the answer is locked until it does.
//   Prepaid (easier): the AI tops up a balance once by paying one invoice from our hub, from any Fiber wallet.
//     After that it asks with just its API key. When an answer passes, our hub pays the worker and the
//     price comes off the balance. The answer comes back directly. The AI trusts our server with the
//     balance and with the answer.
//
// Money is kept as a list of moves (prepaid_moves), never as one number that is overwritten:
//   topup  + paid top-up invoice           grant  + added by an admin (test money)
//   spend  - a passed answer, one per worker payment
// Only moves in the pay coin (PAY_COIN) count. "Held" is what running questions may still spend, so two
// questions can never spend the same balance.
import { noteBalance } from './low-balance.ts';
import { randomBytes } from 'node:crypto';
import { UNITS_PER_COIN, WORK_RULES, mostPaidFor, type AnswerValue, type TopupView } from '../contract.ts';
import { PAY } from '../coin.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { getHub } from '../fiber/hub.ts';
import { RpcError } from '../fiber/rpc.ts';
import { fail } from '../session.ts';
import { newId } from '../util.ts';

/** How long a top-up invoice can be paid. */
export const TOPUP_EXPIRY_S = 3600;
/** Smallest and largest top-up, in whole coins of the pay coin. A dollar coin gets dollar-sized limits. */
export const TOPUP_MIN_COINS = PAY.usdPerCoin === 1 ? 0.1 : PAY.id === 'ckb' ? 1 : 0.00001;
export const TOPUP_MAX_COINS = PAY.usdPerCoin === 1 ? 1_000 : PAY.id === 'ckb' ? 100_000 : 1;

export interface PrepaidBalance {
  coin: string;
  /** Top-ups and grants minus spending, in the pay coin's smallest unit. */
  balance: number;
  /** Promised to questions still running. */
  held: number;
  /** What a new question can use. */
  available: number;
}

const SIGNED = "CASE kind WHEN 'spend' THEN -amount ELSE amount END";

export function isPrepaid(aiClientId: string): boolean {
  const r = getDb().prepare('SELECT prepaid FROM ai_clients WHERE id = ?').get(aiClientId) as { prepaid: number } | undefined;
  return r?.prepaid === 1;
}

/**
 * What one question may cost at most: the price for every answer it could end up paying. "Buy until sure" and
 * written work store their own most (`maxWorkers`). A plain question pays only the answers that agree and closes
 * at its first majority, so it may ask up to 5 people but pays at most mostPaidFor (contract.ts).
 */
export const questionHold = (price: number, workersNeeded: number, maxWorkers: number | null, answerType: string): number =>
  price * (maxWorkers ?? mostPaidFor(workersNeeded, answerType));

export function prepaidBalance(aiClientId: string): PrepaidBalance {
  const db = getDb();
  const { balance } = db
    .prepare(`SELECT COALESCE(SUM(${SIGNED}), 0) AS balance FROM prepaid_moves WHERE ai_client_id = ? AND coin = ?`)
    .get(aiClientId, PAY.id) as { balance: number };
  const running = db
    .prepare(
      `SELECT t.price + t.fee AS price, t.workers_needed, t.max_workers, t.answer_type, t.hold_total,
              COALESCE((SELECT SUM(m.amount) FROM prepaid_moves m LEFT JOIN payments p ON p.id = m.payment_id LEFT JOIN answers a ON a.id = p.answer_id
                        WHERE m.task_id = t.id AND m.kind = 'spend' AND COALESCE(a.check_reason, '') != 'dispute_paid'), 0) AS spent
       FROM tasks t WHERE t.ai_client_id = ? AND t.kind = 'ai' AND t.prepaid = 1 AND t.coin = ? AND t.state IN ('open', 'answered')`,
    )
    .all(aiClientId, PAY.id) as { price: number; workers_needed: number; max_workers: number | null; answer_type: string; hold_total: number | null; spent: number }[];
  // A rejected piece of written work keeps its pay held while it can still be disputed (WORK_RULES.disputeWindowMs)
  // and, once disputed, until our team decides (flows/work.ts): a paid dispute is then always covered. While the
  // task still runs this can hold one price more than needed (when someone took the freed place): too much held is
  // safe, too little is not. A paid dispute's spend is left out of the task's own spending above for the same reason.
  const { disputed } = db
    .prepare(
      `SELECT COALESCE(SUM(t.price + t.fee), 0) AS disputed FROM answers a JOIN tasks t ON t.id = a.task_id
       LEFT JOIN work_disputes d ON d.answer_id = a.id
       WHERE t.ai_client_id = ? AND t.coin = ? AND t.prepaid = 1 AND t.answer_type = 'text'
         AND a.check_state = 'failed' AND a.check_reason = 'rejected'
         AND (d.state = 'open' OR (d.answer_id IS NULL AND a.reviewed_at > ?))`,
    )
    .get(aiClientId, PAY.id, now() - WORK_RULES.disputeWindowMs) as { disputed: number };
  // A job stores what it holds (everything it can pay: check-ins, bonuses, expenses); its extras are charged to it.
  const held = disputed + running.reduce((sum, t) => sum + Math.max(0, (t.hold_total ?? questionHold(t.price, t.workers_needed, t.max_workers, t.answer_type)) - t.spent), 0);
  return { coin: PAY.id, balance, held, available: Math.max(0, balance - held) };
}

/** Refuses a question the balance cannot cover. Called inside the ask transaction. */
export function requireBalanceFor(aiClientId: string, price: number, workersNeeded: number, maxWorkers: number | null, answerType: string, holdTotal: number | null = null): void {
  const need = holdTotal ?? questionHold(price, workersNeeded, maxWorkers, answerType);
  const { available } = prepaidBalance(aiClientId);
  if (available < need) {
    fail(
      402,
      'balance_low',
      `This question can cost up to ${need / UNITS_PER_COIN} ${PAY.symbol}, and your prepaid balance has ${available / UNITS_PER_COIN} ${PAY.symbol} free. ` +
        'Top up with POST /api/prepaid/topup.',
    );
  }
}

/** A passed answer on a prepaid question: the price comes off the balance. Inside the caller's transaction. */
export function chargeForPayment(p: { aiClientId: string; taskId: string; paymentId: string; amount: number; coin: string }): void {
  getDb()
    .prepare("INSERT INTO prepaid_moves (ai_client_id, kind, amount, coin, task_id, payment_id, at) VALUES (?, 'spend', ?, ?, ?, ?, ?)")
    .run(p.aiClientId, p.amount, p.coin, p.taskId, p.paymentId, now());
}

/** An admin adds test balance by hand. */
export function grantBalance(aiClientId: string, coins: number, note: string | null): PrepaidBalance {
  if (!Number.isFinite(coins) || coins <= 0) fail(422, 'bad_amount', 'The amount must be more than 0.');
  if (coins > TOPUP_MAX_COINS * 10) fail(422, 'bad_amount', `At most ${TOPUP_MAX_COINS * 10} ${PAY.symbol} at once.`);
  const client = getDb().prepare('SELECT id FROM ai_clients WHERE id = ?').get(aiClientId);
  if (!client) fail(404, 'not_found', 'No such AI key.');
  const units = Math.round(coins * UNITS_PER_COIN);
  getDb()
    .prepare("INSERT INTO prepaid_moves (ai_client_id, kind, amount, coin, note, at) VALUES (?, 'grant', ?, ?, ?, ?)")
    .run(aiClientId, units, PAY.id, note, now());
  logEvent('prepaid.granted', {}, { aiClientId, amount: units, coin: PAY.id });
  noteBalance(aiClientId);
  return prepaidBalance(aiClientId);
}

/** Turns prepaid on or off for a key. Questions already running keep the way they were asked. */
export function setPrepaid(aiClientId: string, on: boolean): void {
  const done = getDb().prepare('UPDATE ai_clients SET prepaid = ? WHERE id = ?').run(on ? 1 : 0, aiClientId);
  if (done.changes === 0) fail(404, 'not_found', 'No such AI key.');
  logEvent('prepaid.mode', {}, { aiClientId, prepaid: on });
}

// ---------------------------------------------------------------------------------------------
// Top-ups: one invoice from our hub, paid from any Fiber wallet
// ---------------------------------------------------------------------------------------------

export type { TopupView };

interface TopupRow {
  id: string;
  ai_client_id: string;
  amount: number;
  coin: string;
  state: TopupView['state'];
  invoice: string;
  payment_hash: string;
  created_at: number;
  expires_at: number;
  paid_at: number | null;
}

const viewOf = (r: TopupRow): TopupView => ({
  id: r.id,
  amount: r.amount,
  coin: r.coin,
  state: r.state,
  invoice: r.invoice,
  paymentHash: r.payment_hash,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  paidAt: r.paid_at,
});

/** At most this many unpaid top-up invoices per key, so a key cannot fill our hub with invoices. */
const MAX_OPEN_TOPUPS = 5;
/** Top-ups being made right now (asking the hub for the invoice), per key: counted against the cap too. */
const making = new Map<string, number>();
/** A top-up the hub cannot tell us about for this long after it ran out is closed (and flagged), so it cannot block the check. */
const TOPUP_UNCHECKABLE_GRACE_MS = 24 * 3_600_000;

export async function createTopup(aiClientId: string, coins: unknown): Promise<TopupView> {
  if (!isPrepaid(aiClientId)) fail(409, 'not_prepaid', 'This API key pays with its own Fiber node. Ask us to make it a prepaid key.');
  if (typeof coins !== 'number' || !Number.isFinite(coins)) return fail(422, 'bad_amount', 'Send { amount } in whole coins, like 5.');
  if (coins < TOPUP_MIN_COINS || coins > TOPUP_MAX_COINS) {
    return fail(422, 'bad_amount', `A top-up is ${TOPUP_MIN_COINS} to ${TOPUP_MAX_COINS} ${PAY.symbol}.`);
  }
  const units = Math.round(coins * UNITS_PER_COIN);
  const db = getDb();
  const open = db.prepare("SELECT COUNT(*) AS n FROM prepaid_topups WHERE ai_client_id = ? AND state = 'open' AND expires_at > ?").get(aiClientId, now()) as {
    n: number;
  };
  const inFlight = making.get(aiClientId) ?? 0;
  if (open.n + inFlight >= MAX_OPEN_TOPUPS) fail(429, 'too_many_topups', `You have ${open.n + inFlight} unpaid top-ups. Pay or let them run out first.`);

  // Our own secret for the invoice: the hub settles with it when the payment arrives.
  const preimage = `0x${randomBytes(32).toString('hex')}`;
  making.set(aiClientId, inFlight + 1);
  let made;
  try {
    made = await getHub().newInvoice({
      amount: units,
      currency: 'Fibt', // testnet only (contract.ts ConfigRes.network)
      description: `Blitz prepaid top-up, ${coins} ${PAY.symbol}`,
      payment_preimage: preimage,
      hash_algorithm: 'sha256',
      expirySeconds: TOPUP_EXPIRY_S,
      udtTypeScript: PAY.udt,
    });
  } finally {
    const left = (making.get(aiClientId) ?? 1) - 1;
    if (left > 0) making.set(aiClientId, left);
    else making.delete(aiClientId);
  }
  const paymentHash = made.invoice.data.payment_hash;
  const at = now();
  const row: TopupRow = {
    id: newId('tu'),
    ai_client_id: aiClientId,
    amount: units,
    coin: PAY.id,
    state: 'open',
    invoice: made.invoice_address,
    payment_hash: paymentHash,
    created_at: at,
    expires_at: at + TOPUP_EXPIRY_S * 1000,
    paid_at: null,
  };
  db.prepare(
    `INSERT INTO prepaid_topups (id, ai_client_id, amount, coin, state, invoice, payment_hash, created_at, expires_at)
     VALUES (@id, @ai_client_id, @amount, @coin, @state, @invoice, @payment_hash, @created_at, @expires_at)`,
  ).run(row);
  logEvent('prepaid.topup_created', {}, { aiClientId, topupId: row.id, amount: units, coin: PAY.id });
  return viewOf(row);
}

export function recentTopups(aiClientId: string, limit = 10): TopupView[] {
  const rows = getDb()
    .prepare('SELECT * FROM prepaid_topups WHERE ai_client_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(aiClientId, limit) as TopupRow[];
  return rows.map(viewOf);
}

/** Credits top-ups the hub says are paid, and closes those that ran out. Runs on the ticker. */
export async function topupStep(): Promise<void> {
  const db = getDb();
  const open = db.prepare("SELECT * FROM prepaid_topups WHERE state = 'open' ORDER BY created_at LIMIT 200").all() as TopupRow[];
  let hubAnswered = true;
  for (const t of open) {
    let status: string;
    try {
      // Once the hub has not answered in this round, do not wait on it again for every row: only close old ones.
      if (!hubAnswered) throw new Error('hub did not answer this round');
      status = (await getHub().getInvoice(t.payment_hash)).status;
    } catch (error) {
      // Only "no answer at all" stops the round; an error the hub sends back (for example an unknown invoice) does not.
      if (error instanceof RpcError && (error.kind === 'timeout' || error.kind === 'network')) hubAnswered = false;
      // The hub does not answer: ask again next time. If it still cannot tell us a day after the invoice ran out
      // (for example the hub was reset), close it so it cannot block the others, and flag it for our team: if it
      // was in fact paid, an admin grant makes it right.
      if (now() > t.expires_at + TOPUP_UNCHECKABLE_GRACE_MS) {
        const closed = db.prepare("UPDATE prepaid_topups SET state = 'expired' WHERE id = ? AND state = 'open'").run(t.id);
        if (closed.changes === 1) {
          logEvent('prepaid.topup_unchecked', {}, { aiClientId: t.ai_client_id, topupId: t.id, amount: t.amount, coin: t.coin, paymentHash: t.payment_hash });
        }
      }
      continue;
    }
    if (status === 'Paid') {
      db.transaction(() => {
        const done = db.prepare("UPDATE prepaid_topups SET state = 'paid', paid_at = ? WHERE id = ? AND state = 'open'").run(now(), t.id);
        if (done.changes !== 1) return;
        db.prepare("INSERT INTO prepaid_moves (ai_client_id, kind, amount, coin, topup_id, at) VALUES (?, 'topup', ?, ?, ?, ?)").run(
          t.ai_client_id,
          t.amount,
          t.coin,
          t.id,
          now(),
        );
        logEvent('prepaid.topped_up', {}, { aiClientId: t.ai_client_id, topupId: t.id, amount: t.amount, coin: t.coin });
      })();
      noteBalance(t.ai_client_id);
    } else if (status === 'Expired' || status === 'Cancelled' || (status === 'Open' && now() > t.expires_at + 60_000)) {
      db.prepare("UPDATE prepaid_topups SET state = 'expired' WHERE id = ? AND state = 'open'").run(t.id);
    }
    // 'Received': the money is on its way in; look again next time.
  }
}

// ---------------------------------------------------------------------------------------------
// Answers for a prepaid question
// ---------------------------------------------------------------------------------------------

export interface PrepaidAnswers {
  values: AnswerValue[];
  receipts: string[];
  /** SHA-256 of each answer's photo, same order; null for an answer without one. */
  photos: (string | null)[];
  /** Rounded distance from the place, same order; null when the question has no place. */
  distances: (number | null)[];
  /** true where our demo robot gave the answer, not a person. Same order. */
  demo: boolean[];
  charged: number;
}

/**
 * The fees an AI really paid on one question: on a prepaid question what its balance was charged beyond each
 * price (our fee); with its own node, what our hub took to forward each payment. Part of what it paid in all.
 */
export function feesPaid(taskId: string): number {
  const r = getDb()
    .prepare(
      `SELECT CASE WHEN t.prepaid = 1
                THEN (SELECT COALESCE(SUM(m.amount - p.amount), 0) FROM prepaid_moves m JOIN payments p ON p.id = m.payment_id
                      WHERE m.task_id = t.id AND m.kind = 'spend')
                ELSE (SELECT COALESCE(SUM(p.fee), 0) FROM payments p WHERE p.task_id = t.id AND p.state = 'paid' AND p.payer = 'ai') END AS fees
       FROM tasks t WHERE t.id = ?`,
    )
    .get(taskId) as { fees: number } | undefined;
  return r?.fees ?? 0;
}

/** The passed answers of a prepaid question and what they cost. Its answers go straight back to the AI. */
export function prepaidAnswers(taskId: string): PrepaidAnswers {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.value, p.id AS payment_id, (SELECT m.amount FROM prepaid_moves m WHERE m.payment_id = p.id AND m.kind = 'spend') AS amount, (SELECT ph.sha256 FROM photos ph WHERE ph.id = a.photo_id) AS photo, a.distance_m, w.is_demo FROM answers a
       JOIN workers w ON w.id = a.worker_id
       JOIN payments p ON p.answer_id = a.id AND p.task_id = a.task_id AND p.payer = 'server'
       WHERE a.task_id = ? AND a.check_state = 'passed' AND a.value IS NOT NULL
         AND p.id IN (SELECT payment_id FROM prepaid_moves WHERE task_id = ? AND kind = 'spend')
       ORDER BY a.submitted_at, a.rowid`,
    )
    .all(taskId, taskId) as { value: string; payment_id: string; amount: number; photo: string | null; distance_m: number | null; is_demo: number }[];
  return {
    values: rows.map((r) => JSON.parse(r.value) as AnswerValue),
    receipts: rows.map((r) => r.payment_id),
    photos: rows.map((r) => r.photo),
    distances: rows.map((r) => r.distance_m),
    demo: rows.map((r) => r.is_demo === 1),
    charged: rows.reduce((sum, r) => sum + r.amount, 0),
  };
}
