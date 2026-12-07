// Getting a new worker ready to be paid (BUILD-PLAN phase 3). Driven by the ticker.
//
//   test passed -> starting coins (on-chain, ~35 s) -> pay line from the hub (~50-80 s) -> queued pay released
//
// Two lanes, each a function the ticker calls again and again and never runs twice at once:
//   coinsStep()   coins_state:   none -> sending -> sent -> confirmed | failed | denied
//   payLineStep() channel_state: none -> opening -> ready | failed
// All state lives in the database, so a restart continues where it stopped.
import { config } from '../config.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { getFunder, FundingError, lockScriptProblem, type CoinOutput, type TxStatus } from '../fiber/funding.ts';
import { getHub, liveChannels, peerConnected, readyChannel, type FiberChannel, type FiberScript, type PeerInfo } from '../fiber/hub.ts';
import { isPaused, type WorkerRow } from '../session.ts';
import { ckbToShannons, parseJson } from '../util.ts';

// ---------------------------------------------------------------------------------------------
// Settings (ours; the Fiber facts behind them are in FIBER-GUIDE blocks 4 and 5)
// ---------------------------------------------------------------------------------------------

/** One transaction pays everyone waiting, up to this many outputs. */
const MAX_COIN_OUTPUTS = 40;
/** Transactions of ours that may be waiting for a block at once. Each new one spends the change of the one before. */
const MAX_UNCONFIRMED_SENDS = 8;
/** After a send that could not even be built (no funds, chain node down) wait before trying again. */
const SEND_BACKOFF_MS = 30_000;
/** A broadcast with no clear answer: how long the chain may say "unknown" before we call it not sent. */
const UNCLEAR_SEND_GRACE_MS = 60_000;
/** A broadcast transaction the chain no longer knows: wait this long before sending again (public nodes can lag). */
const LOST_TX_MS = 10 * 60_000;
/** Sends per worker before we stop and mark the coins as failed. */
const COINS_MAX_SENDS = 3;

/** A worker counts as online when their page synced this recently (it syncs every ~2 s). */
const ONLINE_WINDOW_MS = 30_000;
/** "The first try can fail": tries per round, and rounds before we give up for good. */
const OPEN_TRIES_PER_ROUND = 5;
const OPEN_ROUNDS = 4;
/** Between tries inside a round. */
const OPEN_RETRY_GAP_MS = 2_000;
/** After a full round failed, leave the worker alone this long before the next round. */
const OPEN_ROUND_COOLDOWN_MS = 60_000;
/** One opening blocks the others at most this long (ready took 47-78 s in our tests). */
const OPEN_LANE_MS = 3 * 60_000;
/** The hub shows a channel right after open_channel returns; if it is gone this long after, the open failed. */
const OPEN_APPEAR_GRACE_MS = 15_000;
/** An opening that is still not ready after this long is marked failed (the worker probably left). */
const OPEN_GIVE_UP_MS = 15 * 60_000;

const DAY_MS = 86_400_000;
/** "Today" for the daily cap is the UTC calendar day. */
const dayStart = (t: number) => Math.floor(t / DAY_MS) * DAY_MS;

const short = (e: unknown) => ((e as Error)?.message ?? String(e)).slice(0, 300);

// ---------------------------------------------------------------------------------------------
// Coins
// ---------------------------------------------------------------------------------------------

/** After a failed build, do not try again before this time. Only in memory: a restart may try at once. */
let nextSendAt = 0;

export function resetOnboardingForTests(): void {
  nextSendAt = 0;
}

const workersWhere = (where: string, ...args: unknown[]): WorkerRow[] =>
  getDb().prepare(`SELECT * FROM workers WHERE ${where} ORDER BY created_at, rowid`).all(...args) as WorkerRow[];

/** Coins that are on their way or have arrived. These count for the device rule and the daily cap. */
const GOT_COINS = "('sending','sent','confirmed')";

export type CoinsVerdict = { ok: true } | { ok: false; reason: 'device' | 'daily_cap' };

/** May this worker get starting coins? (BUILD-PLAN 3.4: one wallet per browser, daily cap on new workers.) */
export function coinsVerdict(w: WorkerRow, at = now()): CoinsVerdict {
  const db = getDb();
  const sameDevice = db
    .prepare(`SELECT 1 FROM workers WHERE device_id = ? AND id != ? AND coins_state IN ${GOT_COINS} LIMIT 1`)
    .get(w.device_id, w.id);
  if (sameDevice) return { ok: false, reason: 'device' };
  // Judges come with their own reserved budget: they neither hit the public cap nor use it up.
  if (w.judge_code == null) {
    const today = db
      .prepare(`SELECT COUNT(*) AS n FROM workers WHERE judge_code IS NULL AND id != ? AND coins_state IN ${GOT_COINS} AND coins_sent_at >= ?`)
      .get(w.id, dayStart(at)) as { n: number };
    if (today.n >= config.MAX_NEW_WORKERS_PER_DAY) return { ok: false, reason: 'daily_cap' };
  }
  return { ok: true };
}

/** A send for this worker did not make it on-chain. Try again, or stop after COINS_MAX_SENDS. */
function coinsSendLost(w: WorkerRow, why: string): void {
  const db = getDb();
  const lostBefore = (db.prepare("SELECT COUNT(*) AS n FROM events WHERE worker_id = ? AND type = 'coins.retry'").get(w.id) as { n: number }).n;
  if (lostBefore + 1 >= COINS_MAX_SENDS) {
    db.prepare("UPDATE workers SET coins_state = 'failed' WHERE id = ?").run(w.id);
    logEvent('coins.failed', { workerId: w.id }, { why, tx: w.coins_tx, sends: lostBefore + 1 });
  } else {
    db.prepare("UPDATE workers SET coins_state = 'none', coins_tx = NULL, coins_sent_at = NULL WHERE id = ?").run(w.id);
    logEvent('coins.retry', { workerId: w.id }, { why, tx: w.coins_tx });
  }
}

/** Ask the chain about each distinct transaction once. A failed lookup is simply "ask again next time". */
async function statuses(txs: Iterable<string>): Promise<Map<string, TxStatus>> {
  const out = new Map<string, TxStatus>();
  for (const tx of new Set(txs)) {
    try {
      out.set(tx, await getFunder().status(tx));
    } catch (e) {
      console.warn(`[coins] could not look up ${tx}: ${short(e)}`);
    }
  }
  return out;
}

/** Workers left in 'sending' by an earlier step: either a crash, or a broadcast that gave no clear answer. */
async function settleSending(): Promise<void> {
  const db = getDb();
  const rows = workersWhere("coins_state = 'sending'");
  if (rows.length === 0) return;

  // No hash written down means the transaction was never signed, so nothing was sent.
  for (const w of rows.filter((r) => !r.coins_tx)) {
    db.prepare("UPDATE workers SET coins_state = 'none', coins_sent_at = NULL WHERE id = ? AND coins_state = 'sending'").run(w.id);
    logEvent('coins.reset', { workerId: w.id }, { why: 'marked for sending but never sent' });
  }

  const withTx = rows.filter((r) => r.coins_tx);
  const seen = await statuses(withTx.map((r) => r.coins_tx!));
  for (const w of withTx) {
    const st = seen.get(w.coins_tx!);
    if (!st) continue;
    if (st.state === 'pending' || st.state === 'proposed' || st.state === 'committed') {
      // It did reach the pool. Track its cells like any other send of ours, then carry on as 'sent'.
      await getFunder().adopt(w.coins_tx!).catch(() => false);
      db.prepare("UPDATE workers SET coins_state = 'sent' WHERE id = ? AND coins_state = 'sending'").run(w.id);
      logEvent('coins.sent', { workerId: w.id }, { tx: w.coins_tx, ckb: config.START_COINS_CKB, recovered: true });
    } else if (st.state === 'rejected') {
      coinsSendLost(w, `rejected: ${st.reason ?? 'no reason given'}`);
    } else if (now() - (w.coins_sent_at ?? 0) > UNCLEAR_SEND_GRACE_MS) {
      coinsSendLost(w, 'the chain never saw the transaction');
    }
  }
}

/** Broadcast transactions: mark the worker confirmed once the transaction is in a block. */
async function confirmSent(): Promise<void> {
  const db = getDb();
  const rows = workersWhere("coins_state = 'sent' AND coins_tx IS NOT NULL");
  if (rows.length === 0) return;
  const seen = await statuses(rows.map((r) => r.coins_tx!));
  for (const w of rows) {
    const st = seen.get(w.coins_tx!);
    if (!st) continue;
    if (st.state === 'committed') {
      db.prepare("UPDATE workers SET coins_state = 'confirmed' WHERE id = ? AND coins_state = 'sent'").run(w.id);
      logEvent('coins.confirmed', { workerId: w.id }, { tx: w.coins_tx, seconds: Math.round((now() - (w.coins_sent_at ?? now())) / 1000) });
    } else if (st.state === 'rejected') {
      coinsSendLost(w, `rejected: ${st.reason ?? 'no reason given'}`);
    } else if (st.state === 'unknown' && now() - (w.coins_sent_at ?? 0) > LOST_TX_MS) {
      coinsSendLost(w, 'the chain no longer knows the transaction');
    }
  }
}

/**
 * Is it safe to build a new transaction now?
 * Not while a broadcast is unresolved, and not while a transaction from an earlier run of the engine is
 * still unconfirmed: this process does not know which cells that one spent, and a new transaction that
 * picked the same cells could be refused or could push the old one out.
 */
function sendHeldBecause(): string | null {
  if (isPaused()) return 'paused';
  const funder = getFunder();
  if (!funder.available()) return 'no funding key';
  if (now() < nextSendAt) return 'waiting after a failed send';
  const db = getDb();
  if (db.prepare("SELECT 1 FROM workers WHERE coins_state = 'sending' LIMIT 1").get()) return 'a send is unresolved';
  const unconfirmed = db.prepare("SELECT DISTINCT coins_tx AS tx FROM workers WHERE coins_state = 'sent' AND coins_tx IS NOT NULL").all() as { tx: string }[];
  if (unconfirmed.some((r) => !funder.knows(r.tx))) return 'an earlier transaction is not confirmed yet';
  if (unconfirmed.length >= MAX_UNCONFIRMED_SENDS) return 'too many transactions waiting for a block';
  return null;
}

/** Decide who gets coins and pay all of them with ONE transaction. */
async function sendToWaiting(): Promise<void> {
  const db = getDb();
  // A daily-cap "no" is looked at again on every pass: tomorrow there is room again.
  const waiting = workersWhere(
    "test_state = 'passed' AND blocked = 0 AND (coins_state = 'none' OR (coins_state = 'denied' AND coins_denied_reason = 'daily_cap'))",
  );
  if (waiting.length === 0) return;

  const held = sendHeldBecause();
  const batch: { worker: WorkerRow; lock: FiberScript }[] = [];
  const amount = ckbToShannons(config.START_COINS_CKB);

  for (const w of waiting) {
    const verdict = coinsVerdict(w);
    if (!verdict.ok) {
      if (w.coins_state !== 'denied' || w.coins_denied_reason !== verdict.reason) {
        db.prepare("UPDATE workers SET coins_state = 'denied', coins_denied_reason = ? WHERE id = ?").run(verdict.reason, w.id);
        logEvent('coins.denied', { workerId: w.id }, { reason: verdict.reason });
      }
      continue;
    }
    if (held || batch.length >= MAX_COIN_OUTPUTS) continue; // stays as it is; looked at again on the next pass

    let lock: FiberScript | null = null;
    try {
      lock = parseJson<FiberScript>(w.lock_script);
    } catch {
      lock = null;
    }
    const problem = lockScriptProblem(lock);
    if (problem || !lock) {
      // Without a payable address there is nothing to retry.
      db.prepare("UPDATE workers SET coins_state = 'failed' WHERE id = ?").run(w.id);
      logEvent('coins.failed', { workerId: w.id }, { why: `the wallet address cannot be paid: ${problem}` });
      continue;
    }
    // Marked at once, inside this loop: the next worker's device and cap checks must already see this one.
    db.prepare("UPDATE workers SET coins_state = 'sending', coins_denied_reason = NULL, coins_tx = NULL, coins_sent_at = ? WHERE id = ?").run(now(), w.id);
    batch.push({ worker: w, lock });
  }
  if (batch.length === 0) return;

  const ids = batch.map((b) => b.worker.id);
  const marks = ids.map(() => '?').join(',');
  const outputs: CoinOutput[] = batch.map((b) => ({ lock: b.lock, shannons: amount }));
  try {
    const sent = await getFunder().sendCoins(outputs, (txHash) => {
      // Written BEFORE the broadcast: after a crash this hash tells us whether the coins left.
      db.prepare(`UPDATE workers SET coins_tx = ? WHERE id IN (${marks}) AND coins_state = 'sending'`).run(txHash, ...ids);
    });
    db.prepare(`UPDATE workers SET coins_state = 'sent', coins_tx = ?, coins_sent_at = ? WHERE id IN (${marks}) AND coins_state = 'sending'`).run(sent.txHash, now(), ...ids);
    for (const b of batch) {
      logEvent('coins.sent', { workerId: b.worker.id }, { tx: sent.txHash, ckb: config.START_COINS_CKB, workersInTx: batch.length, feeShannons: sent.feeShannons });
    }
  } catch (e) {
    if (e instanceof FundingError && e.maybeSent) {
      // Unknown outcome. The rows stay 'sending' with the hash; settleSending() finds out, and no new send starts meanwhile.
      logEvent('coins.unclear', {}, { workers: ids.length, error: short(e) });
      return;
    }
    // Certainly not sent: free the workers and try again a little later.
    db.prepare(`UPDATE workers SET coins_state = 'none', coins_tx = NULL, coins_sent_at = NULL WHERE id IN (${marks}) AND coins_state = 'sending'`).run(...ids);
    nextSendAt = now() + SEND_BACKOFF_MS;
    logEvent('coins.error', {}, { workers: ids.length, error: short(e) });
    console.warn(`[coins] send failed, next try in ${SEND_BACKOFF_MS / 1000} s: ${short(e)}`);
  }
}

/** One pass of the coins lane. */
export async function coinsStep(): Promise<void> {
  await settleSending();
  await confirmSent();
  await sendToWaiting();
}

// ---------------------------------------------------------------------------------------------
// Pay line
// ---------------------------------------------------------------------------------------------

/** The pay line is usable: remember it and release the pay that was waiting for it. */
function markReady(w: WorkerRow, ch: FiberChannel): void {
  const db = getDb();
  const at = now();
  const released = db.transaction(() => {
    db.prepare(
      "UPDATE workers SET channel_state = 'ready', channel_id = ?, channel_outpoint = ?, channel_ready_at = ?, channel_error = NULL WHERE id = ?",
    ).run(ch.channel_id, ch.channel_outpoint, at, w.id);
    const queued = db.prepare("SELECT id, task_id FROM payments WHERE worker_id = ? AND state = 'awaiting_channel' ORDER BY created_at, rowid").all(w.id) as { id: string; task_id: string }[];
    db.prepare("UPDATE payments SET state = 'awaiting_invoice' WHERE worker_id = ? AND state = 'awaiting_channel'").run(w.id);
    return queued;
  })();
  logEvent('payline.ready', { workerId: w.id }, {
    channelId: ch.channel_id,
    outpoint: ch.channel_outpoint,
    seconds: w.channel_opened_at ? Math.round((at - w.channel_opened_at) / 1000) : null,
    releasedPayments: released.length,
  });
  for (const p of released) logEvent('payment.released', { workerId: w.id, taskId: p.task_id, paymentId: p.id }, { why: 'pay line ready' });
}

/** One try to open did not work. Inside a round the next try comes 2 s later; a full round ends in 'failed'. */
function openFailed(w: WorkerRow, attempts: number, error: string): void {
  const roundOver = attempts % OPEN_TRIES_PER_ROUND === 0;
  getDb()
    .prepare('UPDATE workers SET channel_state = ?, channel_attempts = ?, channel_error = ?, channel_opened_at = ? WHERE id = ?')
    .run(roundOver ? 'failed' : 'none', attempts, error, now(), w.id);
  logEvent(roundOver ? 'payline.failed' : 'payline.retry', { workerId: w.id }, { attempt: attempts, error, final: attempts >= OPEN_TRIES_PER_ROUND * OPEN_ROUNDS });
}

/** Follow the pay lines that are being opened. */
async function watchOpening(): Promise<void> {
  const hub = getHub();
  for (const w of workersWhere("channel_state = 'opening'")) {
    const channels = liveChannels(await hub.listChannels({ pubkey: w.pubkey }));
    const ready = readyChannel(channels);
    if (ready) {
      markReady(w, ready);
      continue;
    }
    const age = now() - (w.channel_opened_at ?? 0);
    if (channels.length === 0 && age > OPEN_APPEAR_GRACE_MS) {
      // The hub dropped it (for example it could not build the funding transaction). Ask it why, if it says.
      let why = 'the pay line was dropped while opening';
      try {
        const failed = (await hub.listPendingChannels({ pubkey: w.pubkey })).find((c) => c.failure_detail);
        if (failed?.failure_detail) why = failed.failure_detail.slice(0, 300);
      } catch {
        /* older nodes do not know only_pending; the generic reason stands */
      }
      openFailed(w, w.channel_attempts, why);
    } else if (age > OPEN_GIVE_UP_MS) {
      // Still half-open. We do not abandon it on the hub (not something we tested); we only stop waiting.
      getDb().prepare("UPDATE workers SET channel_state = 'failed', channel_error = ? WHERE id = ?").run('the pay line did not become ready in time', w.id);
      logEvent('payline.failed', { workerId: w.id }, { error: 'not ready in time', seconds: Math.round(age / 1000), final: false });
    }
  }
}

/** Is this worker due for an open try right now? */
function dueForOpen(w: WorkerRow, at: number): boolean {
  const sinceLastTry = at - (w.channel_opened_at ?? 0);
  if (w.channel_state === 'none') return w.channel_attempts === 0 || sinceLastTry >= OPEN_RETRY_GAP_MS;
  // 'failed': a new round after the cool-down, a limited number of times.
  return w.channel_attempts < OPEN_TRIES_PER_ROUND * OPEN_ROUNDS && sinceLastTry >= OPEN_ROUND_COOLDOWN_MS;
}

/**
 * Open the next pay line. ONE at a time across all workers: two at once failed in our tests
 * ("capacity not enough": the hub built both funding transactions from the same coins).
 */
async function openNext(): Promise<void> {
  if (isPaused()) return;
  const db = getDb();
  const at = now();
  const busy = db.prepare("SELECT 1 FROM workers WHERE channel_state = 'opening' AND channel_opened_at > ? LIMIT 1").get(at - OPEN_LANE_MS);
  if (busy) return;

  const candidates = workersWhere(
    "test_state = 'passed' AND coins_state = 'confirmed' AND blocked = 0 AND channel_state IN ('none','failed') AND hub_connected = 1 AND last_seen_at > ?",
    at - ONLINE_WINDOW_MS,
  ).filter((w) => dueForOpen(w, at));
  if (candidates.length === 0) return;

  const hub = getHub();
  let peers: PeerInfo[];
  try {
    peers = await hub.listPeers();
  } catch (e) {
    console.warn(`[payline] cannot ask the hub for its peers: ${short(e)}`);
    return;
  }
  // The page says it is connected AND the hub sees the wallet: a wrong address gives no error, so we always check both.
  const w = candidates.find((c) => peerConnected(peers, c.pubkey));
  if (!w) return;

  // Never open a second pay line next to one that already exists (each locks WORKER_CHANNEL_CKB of ours).
  const existing = liveChannels(await hub.listChannels({ pubkey: w.pubkey }));
  const ready = readyChannel(existing);
  if (ready) {
    markReady(w, ready);
    return;
  }
  const attempt = w.channel_attempts + 1;
  if (existing.length > 0) {
    // Half-open from an earlier try. Wait for that one (counted as a try, so this cannot go on forever).
    db.prepare("UPDATE workers SET channel_state = 'opening', channel_attempts = ?, channel_opened_at = ?, channel_error = NULL WHERE id = ?").run(attempt, at, w.id);
    logEvent('payline.opening', { workerId: w.id }, { attempt, adopted: true, state: existing[0].state.state_name });
    return;
  }

  try {
    const res = await hub.openChannel({ pubkey: w.pubkey, fundingAmount: ckbToShannons(config.WORKER_CHANNEL_CKB), isPublic: false });
    db.prepare("UPDATE workers SET channel_state = 'opening', channel_attempts = ?, channel_error = NULL, channel_opened_at = ? WHERE id = ?").run(attempt, now(), w.id);
    logEvent('payline.opening', { workerId: w.id }, { attempt, ckb: config.WORKER_CHANNEL_CKB, temporaryChannelId: res.temporary_channel_id });
  } catch (e) {
    openFailed(w, attempt, short(e));
  }
}

/**
 * Pay queued for a pay line that is in fact ready. markReady() releases what is queued at that moment;
 * this catches a payment that was written as "queued" a moment later from an older picture of the worker.
 */
function releaseQueued(): void {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT p.id, p.worker_id, p.task_id FROM payments p JOIN workers w ON w.id = p.worker_id
       WHERE p.state = 'awaiting_channel' AND w.channel_state = 'ready'`,
    )
    .all() as { id: string; worker_id: string; task_id: string }[];
  for (const r of rows) {
    const moved = db.prepare("UPDATE payments SET state = 'awaiting_invoice' WHERE id = ? AND state = 'awaiting_channel'").run(r.id);
    if (moved.changes === 1) logEvent('payment.released', { workerId: r.worker_id, taskId: r.task_id, paymentId: r.id }, { why: 'pay line was already ready' });
  }
}

/** One pass of the pay-line lane. */
export async function payLineStep(): Promise<void> {
  releaseQueued();
  await watchOpening();
  await openNext();
}
