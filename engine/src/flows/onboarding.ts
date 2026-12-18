// Getting a new worker ready to be paid (BUILD-PLAN phase 3). Driven by the ticker.
//
//   test passed (judges: signed in) -> starting coins (on-chain, ~20 s) -> pay line from the hub (~50-170 s) -> queued pay released
//
// Two lanes, each a function the ticker calls again and again and never runs twice at once:
//   coinsStep()   coins_state:   none -> sending -> sent -> confirmed | failed | denied
//   payLineStep() channel_state: none -> opening -> ready | failed;  ready -> closing -> closed (the worker cashed out)
//                                closed -> opening again (a new pay line, so pay still owed and new work can be paid)
// All state lives in the database, so a restart continues where it stopped.
import { inPayCoin, PAY } from '../coin.ts';
import { FORCED_CLOSE_MESSAGE, FORCED_CLOSE_STUCK_MESSAGE, UNITS_PER_COIN } from '../contract.ts';
import { config, TOKEN_START_MIN_CKB } from '../config.ts';
import { onChainBalance, plainCkbShannons, txCommitted } from '../fiber/chain-balance.ts';
import { fundingTxOf } from '../judge/explorer.ts';
import { feeMillionths } from './fee.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { getFunder, FundingError, lockScriptProblem, type CoinOutput, type TxStatus } from '../fiber/funding.ts';
import {
  getHub,
  isChannelClosed,
  isForcedClose,
  isChannelEnding,
  liveChannels,
  peerConnected,
  readyChannel,
  type FiberChannel,
  type FiberScript,
  type PeerInfo,
} from '../fiber/hub.ts';
import { syncedRecently } from '../accounts/presence.ts';
import { isPaused, type WorkerRow } from '../session.ts';
import { ckbToShannons, errorText as short, parseJson } from '../util.ts';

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
/** "The chain does not know it" must be the answer this many times in a row before we act on it. */
const LOST_ANSWERS = 5;

/** "The first try can fail": tries per round, and rounds before we give up for good. */
const OPEN_TRIES_PER_ROUND = 5;
const OPEN_ROUNDS = 4;
/** Between tries inside a round. */
const OPEN_RETRY_GAP_MS = 2_000;
/** After a full round failed, leave the worker alone this long before the next round. */
const OPEN_ROUND_COOLDOWN_MS = 60_000;
/**
 * ...and not at all once its funding transaction is in a block: from then on our coins are settled, so the next
 * opening builds on the real picture. Measured on 6 real pay lines (9 Dec): committed after 17-46 s, ready only
 * after 49-105 s, so this frees the lane 21-75 s sooner. A short pause lets the chain node's index catch up.
 */
const OPEN_LANE_SETTLE_MS = 4_000;
/** One opening blocks the others at most this long (ready took 47-105 s in our tests). */

const OPEN_LANE_MS = 3 * 60_000;
/** ...and not at all once its page has gone quiet, after this long (so a reload or a blip does not count). */
const OPEN_GONE_AFTER_MS = 40_000;
/** The hub shows a channel right after open_channel returns; if it is gone this long after, the open failed. */
const OPEN_APPEAR_GRACE_MS = 15_000;
/** An opening that is still not ready after this long is marked failed (the worker probably left). */
const OPEN_GIVE_UP_MS = 15 * 60_000;
/** After a pay line closed, wait this long before opening a new one (the cash-out screen finishes first). */
const REOPEN_AFTER_MS = 2 * 60_000;
/** Pay lines of one worker that may close in a day before we stop opening new ones until tomorrow (each locks our coins). */
const MAX_CLOSES_PER_DAY = 3;

const DAY_MS = 86_400_000;
/** "Today" for the daily cap is the UTC calendar day. */
const dayStart = (t: number) => Math.floor(t / DAY_MS) * DAY_MS;

// ---------------------------------------------------------------------------------------------
// Coins
// ---------------------------------------------------------------------------------------------

/** After a failed build, do not try again before this time. Only in memory: a restart may try at once. */
let nextSendAt = 0;
/** How many times in a row the chain said it does not know each transaction. */
const unknownStreak = new Map<string, number>();

export function resetOnboardingForTests(): void {
  nextSendAt = 0;
  unknownStreak.clear();
  fundingCommitted.clear();
  hubFunds = null;
  hubShortWarnedAt = 0;
}

// Every signed coins transaction is kept until it is on-chain, so a lost one can be sent again byte for
// byte (fiber/funding.ts explains why that is the only safe "again"). It is public once broadcast: no secret.
const signedKey = (tx: string) => `coins_signed:${tx}`;
const keepSigned = (tx: string, signed: string) =>
  getDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(signedKey(tx), signed);
const signedOf = (tx: string) => (getDb().prepare('SELECT value FROM settings WHERE key = ?').get(signedKey(tx)) as { value: string } | undefined)?.value ?? null;
const forgetSigned = (tx: string) => getDb().prepare('DELETE FROM settings WHERE key = ?').run(signedKey(tx));

/** Counts one more "unknown" for this transaction (or clears the count) and says whether there were enough in a row. */
function lostLongEnough(tx: string, st: TxStatus): boolean {
  if (st.state !== 'unknown') {
    unknownStreak.delete(tx);
    return false;
  }
  const n = (unknownStreak.get(tx) ?? 0) + 1;
  unknownStreak.set(tx, n);
  return n >= LOST_ANSWERS;
}

/**
 * Whose wallet we set up now: everyone who passed the test, and judges from the moment they sign in, so their setup
 * runs while they take the test (PRD 4.3). Judge codes are ours to hand out, so nobody else gets coins unearned.
 */
const MAY_SET_UP = "(test_state = 'passed' OR (judge_code IS NOT NULL AND test_state != 'failed'))";

const workersWhere = (where: string, ...args: unknown[]): WorkerRow[] =>
  getDb().prepare(`SELECT * FROM workers WHERE ${where} ORDER BY created_at, rowid`).all(...args) as WorkerRow[];

/** Coins that are on their way or have arrived. These count for the device rule and the daily cap. */
const GOT_COINS = "('sending','sent','confirmed')";

export type CoinsVerdict = { ok: true } | { ok: false; reason: 'device' | 'daily_cap' | 'checks' };

/** Someone an account with a real key (not a free test key) invited: the asker vouches for them. */
const vouchedFor = (workerId: string): boolean =>
  getDb().prepare('SELECT 1 FROM ai_members m JOIN ai_clients a ON a.id = m.ai_client_id WHERE m.worker_id = ? AND a.is_demo = 0 LIMIT 1').get(workerId) !== undefined;

/** How many more right answers to checks with a known answer before we send this person coins (0: none). */
export function checksBeforeCoins(w: WorkerRow): number {
  if (config.COINS_AFTER_CHECKS === 0 || w.judge_code != null || w.is_demo === 1 || vouchedFor(w.id)) return 0;
  return Math.max(0, config.COINS_AFTER_CHECKS - w.golden_correct);
}

/** May this worker get starting coins? (BUILD-PLAN 3.4: one wallet per browser, daily cap on new workers.) */
export function coinsVerdict(w: WorkerRow, at = now()): CoinsVerdict {
  const db = getDb();
  const sameDevice = db
    .prepare(`SELECT 1 FROM workers WHERE device_id = ? AND id != ? AND coins_state IN ${GOT_COINS} LIMIT 1`)
    .get(w.device_id, w.id);
  if (sameDevice) return { ok: false, reason: 'device' };
  // Judges neither hit the public cap nor use it up. Each judge code has a cap of its own: a judge is set up
  // before passing the test, so without one a leaked code could empty the starting coins.
  const mine = w.judge_code == null ? 'judge_code IS NULL' : 'judge_code = ?';
  const today = db
    .prepare(`SELECT COUNT(*) AS n FROM workers WHERE ${mine} AND id != ? AND coins_state IN ${GOT_COINS} AND coins_sent_at >= ?`)
    .get(...(w.judge_code == null ? [] : [w.judge_code]), w.id, dayStart(at)) as { n: number };
  const cap = w.judge_code == null ? config.MAX_NEW_WORKERS_PER_DAY : config.MAX_JUDGE_WORKERS_PER_DAY;
  if (today.n >= cap) return { ok: false, reason: 'daily_cap' };
  if (w.judge_code != null || vouchedFor(w.id)) return { ok: true };
  // Many wallets from one place in one day is how a script drains the starting coins. A private window gets past the
  // once-per-browser rule; it does not get a new address.
  if (w.ip_hash !== null && config.COINS_PER_ADDRESS_PER_DAY > 0) {
    const here = db
      .prepare(`SELECT COUNT(*) AS n FROM workers WHERE ip_hash = ? AND id != ? AND judge_code IS NULL AND coins_state IN ${GOT_COINS} AND coins_sent_at >= ?`)
      .get(w.ip_hash, w.id, dayStart(at)) as { n: number };
    if (here.n >= config.COINS_PER_ADDRESS_PER_DAY) return { ok: false, reason: 'daily_cap' };
  }
  return checksBeforeCoins(w) > 0 ? { ok: false, reason: 'checks' } : { ok: true };
}

/**
 * A transaction looks lost (the chain keeps saying it does not know it) or was rejected. It may still be
 * in another node's pool, so it is never replaced by a new one while it could commit: the same signed
 * bytes are sent again. Only when the chain says its inputs are spent elsewhere are its workers freed
 * for a new send.
 */
async function sendAgainOrRelease(tx: string, rows: WorkerRow[], why: string): Promise<void> {
  const db = getDb();
  const signed = signedOf(tx);
  if (!signed) {
    // Sent by an engine that did not keep the bytes. A new send could pay these workers twice.
    for (const w of rows) {
      db.prepare("UPDATE workers SET coins_state = 'failed' WHERE id = ? AND coins_tx = ?").run(w.id, tx);
      logEvent('coins.failed', { workerId: w.id }, { why: `${why}; not sent again, so nobody is paid twice`, tx });
    }
    return;
  }
  const outcome = await getFunder().rebroadcast(signed).catch(() => 'unclear' as const);
  if (outcome === 'unclear') return; // asked again on a later pass
  unknownStreak.delete(tx);
  if (outcome === 'cannot_commit') {
    forgetSigned(tx);
    for (const w of rows) coinsSendLost(w, `${why}; its coins were spent elsewhere`);
    return;
  }
  for (const w of rows) {
    const resent = (db.prepare("SELECT COUNT(*) AS n FROM events WHERE worker_id = ? AND type = 'coins.resent'").get(w.id) as { n: number }).n;
    if (resent >= COINS_MAX_SENDS) {
      // Still the same transaction, so it can still arrive; we only stop watching it.
      db.prepare("UPDATE workers SET coins_state = 'failed' WHERE id = ? AND coins_tx = ?").run(w.id, tx);
      logEvent('coins.failed', { workerId: w.id }, { why: `${why}, again and again`, tx, sends: resent + 1 });
      continue;
    }
    db.prepare("UPDATE workers SET coins_state = 'sent', coins_sent_at = ? WHERE id = ? AND coins_tx = ? AND coins_state IN ('sending', 'sent')").run(now(), w.id, tx);
    logEvent('coins.resent', { workerId: w.id }, { why, tx });
  }
}

/** Workers grouped by the transaction that pays them. */
function byTx(rows: WorkerRow[]): Map<string, WorkerRow[]> {
  const out = new Map<string, WorkerRow[]>();
  for (const w of rows) out.set(w.coins_tx!, [...(out.get(w.coins_tx!) ?? []), w]);
  return out;
}

/** The transaction for this worker can never commit. Try again, or stop after COINS_MAX_SENDS. */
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

  const groups = byTx(rows.filter((r) => r.coins_tx));
  const seen = await statuses(groups.keys());
  for (const [tx, group] of groups) {
    const st = seen.get(tx);
    if (!st) continue;
    const lost = lostLongEnough(tx, st);
    if (st.state === 'pending' || st.state === 'proposed' || st.state === 'committed') {
      // It did reach the pool. Track its cells like any other send of ours, then carry on as 'sent'.
      await getFunder().adopt(tx).catch(() => false);
      for (const w of group) {
        db.prepare("UPDATE workers SET coins_state = 'sent' WHERE id = ? AND coins_state = 'sending'").run(w.id);
        logEvent('coins.sent', { workerId: w.id }, { tx, ckb: config.START_COINS_CKB, recovered: true });
      }
    } else if (st.state === 'rejected') {
      await sendAgainOrRelease(tx, group, `rejected: ${st.reason ?? 'no reason given'}`);
    } else if (lost && now() - Math.max(...group.map((w) => w.coins_sent_at ?? 0)) > UNCLEAR_SEND_GRACE_MS) {
      await sendAgainOrRelease(tx, group, 'the chain never saw the transaction');
    }
  }
}

/** Broadcast transactions: mark the worker confirmed once the transaction is in a block. */
async function confirmSent(): Promise<void> {
  const db = getDb();
  const rows = workersWhere("coins_state = 'sent' AND coins_tx IS NOT NULL");
  if (rows.length === 0) return;
  const groups = byTx(rows);
  const seen = await statuses(groups.keys());
  for (const [tx, group] of groups) {
    const st = seen.get(tx);
    if (!st) continue;
    const lost = lostLongEnough(tx, st);
    if (st.state === 'committed') {
      forgetSigned(tx);
      for (const w of group) {
        db.prepare("UPDATE workers SET coins_state = 'confirmed' WHERE id = ? AND coins_state = 'sent'").run(w.id);
        logEvent('coins.confirmed', { workerId: w.id }, { tx, seconds: Math.round((now() - (w.coins_sent_at ?? now())) / 1000) });
      }
    } else if (st.state === 'rejected') {
      await sendAgainOrRelease(tx, group, `rejected: ${st.reason ?? 'no reason given'}`);
    } else if (lost && now() - Math.max(...group.map((w) => w.coins_sent_at ?? 0)) > LOST_TX_MS) {
      await sendAgainOrRelease(tx, group, 'the chain no longer knows the transaction');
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
  // Refunds (flows/refund.ts) spend from the same wallet. They are rare: wait until each is in a block, so no
  // starting coins are ever built on a refund's change that could still be lost.
  if (db.prepare("SELECT 1 FROM refunds WHERE state IN ('sending', 'sent') LIMIT 1").get()) return 'a refund is not confirmed yet';
  if (unconfirmed.length >= MAX_UNCONFIRMED_SENDS) return 'too many transactions waiting for a block';
  return null;
}

/** Decide who gets coins and pay all of them with ONE transaction. */
async function sendToWaiting(): Promise<void> {
  const db = getDb();
  // A daily-cap "no" is looked at again on every pass: tomorrow there is room again.
  const waiting = workersWhere(
    `${MAY_SET_UP} AND blocked = 0 AND (coins_state = 'none' OR (coins_state = 'denied' AND coins_denied_reason = 'daily_cap'))`,
  );
  if (waiting.length === 0) return;

  const held = sendHeldBecause();
  const batch: { worker: WorkerRow; lock: FiberScript }[] = [];
  const amount = ckbToShannons(config.START_COINS_CKB);

  for (const w of waiting) {
    const verdict = coinsVerdict(w);
    if (!verdict.ok) {
      // Not a "no": they carry on working, and are looked at again on the next pass.
      if (verdict.reason === 'checks') continue;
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
    const sent = await getFunder().sendCoins(outputs, (txHash, signed) => {
      // Written BEFORE the broadcast: after a crash this hash tells us whether the coins left,
      // and the signed bytes let us send exactly this transaction again if it gets lost.
      db.transaction(() => {
        keepSigned(txHash, signed);
        db.prepare(`UPDATE workers SET coins_tx = ? WHERE id IN (${marks}) AND coins_state = 'sending'`).run(txHash, ...ids);
      })();
    });
    db.prepare(`UPDATE workers SET coins_state = 'sent', coins_tx = ?, coins_sent_at = ?, coins_coin = ? WHERE id IN (${marks}) AND coins_state = 'sending'`).run(sent.txHash, now(), PAY.id, ...ids);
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

/** A new CKB cell must hold at least 61 CKB, so a top-up is never smaller than this. */
const MIN_TOPUP_CKB = 62;

/**
 * PAY_COIN became a token: workers whose starting CKB was sized for a CKB pay line (163, with 100 of it locked in
 * that line) cannot put in the ~185 CKB a token pay line needs from their side. Each gets one top-up, sized from
 * their real on-chain balance, up to START_COINS_CKB. It goes out like starting coins (same transaction rules,
 * the pay line waits until it is confirmed), but not under the device rule or the daily cap: one per worker per coin.
 */
async function topUpForCoin(): Promise<void> {
  if (!PAY.udt || sendHeldBecause()) return;
  const db = getDb();
  const due = workersWhere(
    `${MAY_SET_UP} AND blocked = 0 AND coins_state = 'confirmed' AND COALESCE(coins_coin, 'ckb') != ? AND channel_state IN ('none','failed','closed')`,
    PAY.id,
  ).slice(0, MAX_COIN_OUTPUTS);
  if (due.length === 0) return;

  const batch: { worker: WorkerRow; lock: FiberScript; ckb: number }[] = [];
  for (const w of due) {
    const lock = parseJson<FiberScript>(w.lock_script);
    if (!lock || lockScriptProblem(lock)) continue;
    let have: number;
    try {
      have = (await onChainBalance(w.address, lock, now())).shannons / 1e8;
    } catch {
      return; // the chain cannot be asked: try again on the next pass
    }
    if (have >= TOKEN_START_MIN_CKB) {
      db.prepare("UPDATE workers SET coins_coin = ?, channel_attempts = 0, channel_state = CASE WHEN channel_state = 'failed' THEN 'none' ELSE channel_state END WHERE id = ?").run(PAY.id, w.id);
      continue;
    }
    batch.push({ worker: w, lock, ckb: Math.max(MIN_TOPUP_CKB, Math.ceil(config.START_COINS_CKB - have)) });
  }
  if (batch.length === 0) return;

  const ids = batch.map((b) => b.worker.id);
  const marks = ids.map(() => '?').join(',');
  // 'sending' holds back new sends and the pay line until this transaction is known, as for starting coins.
  // The pay line's tries start over: earlier ones failed for want of this CKB.
  db.prepare(
    `UPDATE workers SET coins_state = 'sending', coins_tx = NULL, coins_sent_at = ?, coins_coin = ?, channel_attempts = 0,
       channel_state = CASE WHEN channel_state = 'failed' THEN 'none' ELSE channel_state END WHERE id IN (${marks})`,
  ).run(now(), PAY.id, ...ids);
  try {
    const sent = await getFunder().sendCoins(
      batch.map((b) => ({ lock: b.lock, shannons: ckbToShannons(b.ckb) })),
      (txHash, signed) => {
        db.transaction(() => {
          keepSigned(txHash, signed);
          db.prepare(`UPDATE workers SET coins_tx = ? WHERE id IN (${marks}) AND coins_state = 'sending'`).run(txHash, ...ids);
        })();
      },
    );
    db.prepare(`UPDATE workers SET coins_state = 'sent', coins_tx = ?, coins_sent_at = ? WHERE id IN (${marks}) AND coins_state = 'sending'`).run(sent.txHash, now(), ...ids);
    for (const b of batch) logEvent('coins.topped_up', { workerId: b.worker.id }, { tx: sent.txHash, ckb: b.ckb, coin: PAY.id });
  } catch (e) {
    if (e instanceof FundingError && e.maybeSent) {
      logEvent('coins.unclear', {}, { workers: ids.length, error: short(e) });
      return;
    }
    // Certainly not sent: back to "funded for the old coin", tried again later.
    db.prepare(`UPDATE workers SET coins_state = 'confirmed', coins_tx = NULL, coins_coin = NULL WHERE id IN (${marks}) AND coins_state = 'sending'`).run(...ids);
    nextSendAt = now() + SEND_BACKOFF_MS;
    logEvent('coins.error', {}, { workers: ids.length, error: short(e), topUp: true });
  }
}

/**
 * A token pay line closed (cash-out, or a forced close whose money came back): the wallet's CKB is back, but
 * inside its token cell, which Fiber cannot use to join a new line (see plainCkbShannons). Seen live on testnet
 * 2026-12-09: the new line was refused 14 times ("Funding failed"). Each closed line gets ONE top-up of plain
 * CKB, only while the person's page is open and a new line is due, never while a forced close's money is still
 * on its way back (the refund comes first).
 */
async function topUpForReopen(): Promise<void> {
  if (!PAY.udt || sendHeldBecause()) return;
  const db = getDb();
  const at = now();
  const due = workersWhere(
    `${MAY_SET_UP} AND blocked = 0 AND coins_state = 'confirmed' AND coins_coin = ? AND channel_state IN ('closed', 'failed')
       AND channel_outpoint IS NOT NULL AND COALESCE(channel_error, '') NOT IN (?, ?)
       AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.worker_id = workers.id AND r.state IN ('due', 'sending', 'sent'))
       AND NOT EXISTS (SELECT 1 FROM settings s WHERE s.key = 'reopen_topup:' || workers.channel_outpoint)`,
    PAY.id,
    FORCED_CLOSE_MESSAGE,
    FORCED_CLOSE_STUCK_MESSAGE,
  )
    // 'failed' with an old line's outpoint: a new line was already tried without enough plain CKB.
    .filter((w) => syncedRecently(w.id, at) && (w.channel_state === 'failed' || dueForReopen(w.id, at)))
    .slice(0, MAX_COIN_OUTPUTS);
  if (due.length === 0) return;

  const batch: { worker: WorkerRow; lock: FiberScript; ckb: number }[] = [];
  for (const w of due) {
    const lock = parseJson<FiberScript>(w.lock_script);
    if (!lock || lockScriptProblem(lock)) continue;
    let plain: number;
    try {
      plain = (await plainCkbShannons(lock)) / 1e8;
    } catch {
      return; // the chain cannot be asked: try again on the next pass
    }
    if (plain >= REOPEN_NEEDS_CKB) {
      db.prepare("INSERT INTO settings (key, value) VALUES (?, '0') ON CONFLICT(key) DO NOTHING").run(`reopen_topup:${w.channel_outpoint}`);
      continue;
    }
    batch.push({ worker: w, lock, ckb: Math.max(MIN_TOPUP_CKB, Math.ceil(config.START_COINS_CKB - plain)) });
  }
  if (batch.length === 0) return;

  const ids = batch.map((b) => b.worker.id);
  const marks = ids.map(() => '?').join(',');
  db.transaction(() => {
    for (const b of batch) db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO NOTHING").run(`reopen_topup:${b.worker.channel_outpoint}`);
    // 'sending' holds back other sends and the new pay line until this transaction is known. Earlier tries
    // failed for want of this CKB, so they start over.
    db.prepare(
      `UPDATE workers SET coins_state = 'sending', coins_tx = NULL, coins_sent_at = ?, channel_attempts = 0,
         channel_state = CASE WHEN channel_state = 'failed' THEN 'none' ELSE channel_state END WHERE id IN (${marks})`,
    ).run(now(), ...ids);
  })();
  try {
    const sent = await getFunder().sendCoins(
      batch.map((b) => ({ lock: b.lock, shannons: ckbToShannons(b.ckb) })),
      (txHash, signed) => {
        db.transaction(() => {
          keepSigned(txHash, signed);
          db.prepare(`UPDATE workers SET coins_tx = ? WHERE id IN (${marks}) AND coins_state = 'sending'`).run(txHash, ...ids);
        })();
      },
    );
    db.prepare(`UPDATE workers SET coins_state = 'sent', coins_tx = ?, coins_sent_at = ? WHERE id IN (${marks}) AND coins_state = 'sending'`).run(sent.txHash, now(), ...ids);
    for (const b of batch) logEvent('coins.topped_up', { workerId: b.worker.id }, { tx: sent.txHash, ckb: b.ckb, coin: PAY.id, reopen: true });
  } catch (e) {
    if (e instanceof FundingError && e.maybeSent) {
      logEvent('coins.unclear', {}, { workers: ids.length, error: short(e), reopen: true });
      return;
    }
    // Certainly not sent: tried again later.
    db.transaction(() => {
      for (const b of batch) db.prepare('DELETE FROM settings WHERE key = ?').run(`reopen_topup:${b.worker.channel_outpoint}`);
      db.prepare(`UPDATE workers SET coins_state = 'confirmed', coins_tx = NULL WHERE id IN (${marks}) AND coins_state = 'sending'`).run(...ids);
    })();
    nextSendAt = now() + SEND_BACKOFF_MS;
    logEvent('coins.error', {}, { workers: ids.length, error: short(e), reopen: true });
  }
}

/** One pass of the coins lane. */
export async function coinsStep(): Promise<void> {
  await settleSending();
  await confirmSent();
  await sendToWaiting();
  await topUpForCoin();
  await topUpForReopen();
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
      "UPDATE workers SET channel_state = 'ready', channel_id = ?, channel_outpoint = ?, channel_ready_at = ?, channel_error = NULL, channel_coin = ? WHERE id = ?",
    ).run(ch.channel_id, ch.channel_outpoint, at, PAY.id, w.id);
    // Only pay in this pay line's coin; pay owed in another coin keeps waiting (flows/payout.ts refuses it).
    const queued = db.prepare("SELECT id, task_id FROM payments WHERE worker_id = ? AND state = 'awaiting_channel' AND coin = ? ORDER BY created_at, rowid").all(w.id, PAY.id) as { id: string; task_id: string }[];
    db.prepare("UPDATE payments SET state = 'awaiting_invoice' WHERE worker_id = ? AND state = 'awaiting_channel' AND coin = ?").run(w.id, PAY.id);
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
/** Only our server puts the token into a pay line, so this means our own coins are tied up in another opening. */
const OUR_COINS_BUSY = /UDT owner cells/i;

function openFailed(w: WorkerRow, attempts: number, error: string): void {
  // Not the person's fault: it does not use up one of their tries.
  if (OUR_COINS_BUSY.test(error)) attempts -= 1;
  const roundOver = attempts > 0 && attempts % OPEN_TRIES_PER_ROUND === 0 && !OUR_COINS_BUSY.test(error);
  getDb()
    .prepare('UPDATE workers SET channel_state = ?, channel_attempts = ?, channel_error = ?, channel_opened_at = ? WHERE id = ?')
    .run(roundOver ? 'failed' : 'none', attempts, error, now(), w.id);
  logEvent(roundOver ? 'payline.failed' : 'payline.retry', { workerId: w.id }, { attempt: attempts, error, final: attempts >= OPEN_TRIES_PER_ROUND * OPEN_ROUNDS });
}

/**
 * Plain CKB our own server wallet must hold to start a token pay line: our side's reserve (185 in our spike) plus a
 * change cell (61) and a little for the fee. Seen live on 10 Dec: with 203 plain CKB left, every opening failed with
 * "capacity not enough ... can not create change cell", and people's tries were used up for nothing.
 */
const HUB_NEEDS_PLAIN_CKB = 250;
const HUB_FUNDS_CHECK_MS = 30_000;
const HUB_SHORT_WARN_MS = 10 * 60_000;
let hubFunds: { at: number; ckb: number } | null = null;
let hubShortWarnedAt = 0;

/**
 * Is our server wallet too short on plain CKB to open a token pay line right now? Then we wait, quietly, and do
 * not count a try against anyone. Unknown (the chain or hub cannot be asked) means "try", as before.
 */
async function hubIsShort(at: number): Promise<boolean> {
  if (!PAY.udt) return false;
  if (!hubFunds || at - hubFunds.at >= HUB_FUNDS_CHECK_MS) {
    try {
      const info = await getHub().nodeInfo();
      hubFunds = { at, ckb: (await plainCkbShannons(info.default_funding_lock_script)) / 1e8 };
    } catch {
      return false;
    }
  }
  const short = hubFunds.ckb < HUB_NEEDS_PLAIN_CKB;
  if (short && at - hubShortWarnedAt >= HUB_SHORT_WARN_MS) {
    hubShortWarnedAt = at;
    console.warn(`[payline] our server wallet has only ${hubFunds.ckb.toFixed(0)} plain CKB (needs ${HUB_NEEDS_PLAIN_CKB}) to open a pay line: top it up (admin, Budget). Waiting.`);
    logEvent('payline.hub_short', {}, { plainCkb: Math.round(hubFunds.ckb), needsCkb: HUB_NEEDS_PLAIN_CKB });
  }
  return short;
}

/** Openings whose funding transaction is in a block: "<worker>@<opened at>" -> when we saw that. */
const fundingCommitted = new Map<string, number>();
const openingKey = (w: WorkerRow): string => `${w.id}@${w.channel_opened_at ?? 0}`;

/** Remember the moment an opening's funding transaction got into a block (see OPEN_LANE_SETTLE_MS). */
async function noteFundingCommitted(w: WorkerRow, channels: FiberChannel[]): Promise<void> {
  const key = openingKey(w);
  if (fundingCommitted.has(key)) return;
  const tx = channels.map((c) => fundingTxOf(c.channel_outpoint)).find((h) => h !== null);
  if (tx && (await txCommitted(tx))) {
    if (fundingCommitted.size > 500) fundingCommitted.clear();
    fundingCommitted.set(key, now());
    logEvent('payline.funded', { workerId: w.id }, { seconds: w.channel_opened_at ? Math.round((now() - w.channel_opened_at) / 1000) : null });
  }
}

/** Follow the pay lines that are being opened. */
async function watchOpening(): Promise<void> {
  const hub = getHub();
  for (const w of workersWhere("channel_state = 'opening'")) {
    const channels = liveChannels(await hub.listChannels({ pubkey: w.pubkey })).filter(inPayCoin);
    const ready = readyChannel(channels);
    if (ready) {
      markReady(w, ready);
      continue;
    }
    await noteFundingCommitted(w, channels);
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
    } else if (age > OPEN_GIVE_UP_MS || (age > OPEN_LANE_MS && !(w.hub_connected === 1 && syncedRecently(w.id, now())))) {
      // Still half-open. Drop it on the hub too, or it hangs there for good (seen live: one stayed 7 hours) and
      // keeps our coins tied up, so nobody else's line can open. Sooner when the person has left.
      let refused = false;
      for (const ch of channels) {
        try {
          await hub.abandonChannel(ch.channel_id);
        } catch {
          refused = true; // the funding may already be on its way: then it is left to finish
        }
      }
      if (refused && age <= OPEN_GIVE_UP_MS) continue;
      getDb().prepare("UPDATE workers SET channel_state = 'failed', channel_error = ? WHERE id = ?").run('the pay line did not become ready in time', w.id);
      logEvent('payline.failed', { workerId: w.id }, { error: 'not ready in time', seconds: Math.round(age / 1000), final: false });
    }
  }
}

/** Is this worker due for an open try right now? */
function dueForOpen(w: WorkerRow, at: number): boolean {
  if (w.channel_state === 'closed') return dueForReopen(w.id, at);
  const sinceLastTry = at - (w.channel_opened_at ?? 0);
  if (w.channel_state === 'none') return w.channel_attempts === 0 || sinceLastTry >= OPEN_RETRY_GAP_MS;
  // 'failed': a new round after the cool-down, a limited number of times.
  return w.channel_attempts < OPEN_TRIES_PER_ROUND * OPEN_ROUNDS && sinceLastTry >= OPEN_ROUND_COOLDOWN_MS;
}

/** A closed pay line gets a new one after a short wait, unless this worker's lines closed too often today. */
function dueForReopen(workerId: string, at: number): boolean {
  const closes = getDb()
    .prepare("SELECT COUNT(*) AS n, MAX(at) AS last FROM events WHERE worker_id = ? AND type = 'payline.closed' AND at >= ?")
    .get(workerId, dayStart(at)) as { n: number; last: number | null };
  if (closes.n >= MAX_CLOSES_PER_DAY) return false;
  return closes.last == null || at - closes.last >= REOPEN_AFTER_MS;
}

/** CKB a wallet must hold to join a new pay line (what a pay line locks on its side). */
const REOPEN_NEEDS_CKB = PAY.udt ? 186 : 100;
export { FORCED_CLOSE_MESSAGE };

/**
 * After a close, the CKB that held the old line must be back before a new one can be joined. A cash-out returns it
 * to the wallet's address at once. A forced close does not: the safety watcher settles the wallet's share with the
 * key the wallet gave it, to the watcher's OWN address (fnn v0.10.1 watchtower, seen on testnet 2026-12-09), and
 * nothing sends it on yet. Trying to open a line without that CKB would just use up the tries.
 */
async function moneyIsBack(w: WorkerRow): Promise<boolean> {
  const lock = parseJson<FiberScript>(w.lock_script);
  if (!lock) return false;
  let ckb: number;
  try {
    // Only plain CKB can fund a line (see plainCkbShannons): a token cell's CKB does not count.
    ckb = (PAY.udt ? await plainCkbShannons(lock) : (await onChainBalance(w.address, lock, now())).shannons) / 1e8;
  } catch {
    return false; // the chain cannot be asked: look again on the next pass
  }
  // The message stays as markEnding() set it: only it knows whether the close was forced or agreed.
  return ckb >= REOPEN_NEEDS_CKB;
}

/**
 * How many people will have their pay line opened before this one (null: not waiting for a turn). Counts the
 * openings under way and the people who are ready and waiting since earlier. The page shows it so a crowd at
 * once sees a place in line and a time instead of a bar that seems stuck.
 */
export function payLineAhead(w: WorkerRow): number | null {
  if (w.channel_state !== 'none' || w.coins_state !== 'confirmed' || w.blocked === 1) return null;
  const at = now();
  const db = getDb();
  const opening = (db
    .prepare("SELECT COUNT(*) AS n FROM workers WHERE channel_state = 'opening' AND channel_opened_at > ? AND id != ?")
    .get(at - OPEN_LANE_MS, w.id) as { n: number }).n;
  const waiting = (db
    .prepare(
      `SELECT COUNT(*) AS n FROM workers WHERE ${MAY_SET_UP} AND coins_state = 'confirmed' AND blocked = 0 AND channel_state = 'none' AND hub_connected = 1
         AND id != ? AND (created_at < ? OR (created_at = ? AND rowid < (SELECT rowid FROM workers WHERE id = ?)))`,
    )
    .get(w.id, w.created_at, w.created_at, w.id) as { n: number }).n;
  return opening + waiting;
}

/**
 * Open the next pay line. ONE at a time across all workers: two at once failed in our tests
 * ("capacity not enough": the hub built both funding transactions from the same coins).
 */
async function openNext(): Promise<void> {
  if (isPaused()) return;
  const db = getDb();
  const at = now();
  // Someone who closed their page cannot finish the opening, so they must not hold everyone behind them. (If
  // their funding still has our coins tied up, the next try is refused and simply tried again.)
  const busy = workersWhere("channel_state = 'opening' AND channel_opened_at > ?", at - OPEN_LANE_MS).some((w) => {
    const funded = fundingCommitted.get(openingKey(w));
    if (funded !== undefined && at - funded >= OPEN_LANE_SETTLE_MS) return false; // our coins are settled
    return at - (w.channel_opened_at ?? 0) < OPEN_GONE_AFTER_MS || (w.hub_connected === 1 && syncedRecently(w.id, at));
  });
  if (busy) return;

  const candidates = workersWhere(
    // For a token pay line, only once the worker's CKB was sized for it (starting coins or a top-up, see
    // topUpForCoin): with too little the worker's wallet aborts the funding, try after try.
    `${MAY_SET_UP} AND coins_state = 'confirmed' AND blocked = 0 AND channel_state IN ('none','failed','closed') AND hub_connected = 1 AND (? = 'ckb' OR coins_coin = ?)`,
    PAY.id,
    PAY.id,
  ).filter((w) => syncedRecently(w.id, at) && dueForOpen(w, at));
  if (candidates.length === 0) return;
  if (await hubIsShort(at)) return;

  const hub = getHub();
  let peers: PeerInfo[];
  try {
    peers = await hub.listPeers();
  } catch (e) {
    console.warn(`[payline] cannot ask the hub for its peers: ${short(e)}`);
    return;
  }
  // The page says it is connected AND the hub sees the wallet: a wrong address gives no error, so we always check both.
  let w: WorkerRow | undefined;
  for (const c of candidates) {
    if (peerConnected(peers, c.pubkey) && (c.channel_state !== 'closed' || (await moneyIsBack(c)))) {
      w = c;
      break;
    }
  }
  if (!w) return;

  // Never open a second pay line in the pay coin next to one that already exists (each locks money of ours).
  // A line in another coin (from before PAY_COIN changed) does not count: it cannot pay today's tasks.
  const existing = liveChannels(await hub.listChannels({ pubkey: w.pubkey })).filter(inPayCoin);
  const ready = readyChannel(existing);
  if (ready) {
    markReady(w, ready);
    return;
  }
  // A new pay line after a closed one starts its tries from scratch.
  const attempt = (w.channel_state === 'closed' ? 0 : w.channel_attempts) + 1;
  if (existing.length > 0) {
    // Half-open from an earlier try. Wait for that one (counted as a try, so this cannot go on forever).
    db.prepare("UPDATE workers SET channel_state = 'opening', channel_attempts = ?, channel_opened_at = ?, channel_error = NULL WHERE id = ?").run(attempt, at, w.id);
    logEvent('payline.opening', { workerId: w.id }, { attempt, adopted: true, state: existing[0].state.state_name });
    return;
  }

  try {
    // Our fee rides on the pay line itself: Fiber takes it from every payment an AI sends through us (flows/fee.ts).
    // Always set, 0 included: otherwise the line gets Fiber's default forwarding fee, which we never state.
    const res = await hub.openChannel({ pubkey: w.pubkey, fundingAmount: payLineFunding(), fundingUdt: PAY.udt, isPublic: false, feeMillionths: feeMillionths() });
    db.prepare("UPDATE workers SET channel_state = 'opening', channel_attempts = ?, channel_error = NULL, channel_opened_at = ? WHERE id = ?").run(attempt, now(), w.id);
    logEvent('payline.opening', { workerId: w.id }, {
      attempt,
      coin: PAY.id,
      amount: payLineFunding(),
      temporaryChannelId: res.temporary_channel_id,
      reopen: w.channel_state === 'closed',
    });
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
       WHERE p.state = 'awaiting_channel' AND w.channel_state = 'ready' AND p.coin = ?`,
    )
    .all(PAY.id) as { id: string; worker_id: string; task_id: string }[];
  for (const r of rows) {
    const moved = db.prepare("UPDATE payments SET state = 'awaiting_invoice' WHERE id = ? AND state = 'awaiting_channel'").run(r.id);
    if (moved.changes === 1) logEvent('payment.released', { workerId: r.worker_id, taskId: r.task_id, paymentId: r.id }, { why: 'pay line was already ready' });
  }
}

export const PAY_LINE_REOPENING_MESSAGE = 'Your pay line was closed. A new one opens while this page is open, and pay for your work waits for it.';

/**
 * The pay line is closing or closed (the worker cashed out, or one side closed it). Nothing more can be paid
 * over it: our server's unpaid pay waits for the new pay line that openNext() opens once this one is closed.
 * AI pay the AI never saw a request for is taken over by our server and waits too: the person did the work,
 * and the AI cannot reach them any more. A request the AI did see may already be paid, so paying it again
 * could pay twice: it is given up, and a proof that still arrives marks it paid.
 */
function markEnding(w: WorkerRow, ch: FiberChannel): void {
  const db = getDb();
  const state = isChannelClosed(ch) ? 'closed' : 'closing';
  const moved = db.transaction(() => {
    const set = db
      .prepare('UPDATE workers SET channel_state = ?, channel_error = ? WHERE id = ? AND channel_state = ?')
      .run(state, isForcedClose(ch) ? FORCED_CLOSE_MESSAGE : PAY_LINE_REOPENING_MESSAGE, w.id, w.channel_state);
    if (set.changes !== 1) return null;
    const queued = db
      .prepare(
        `UPDATE payments SET state = 'awaiting_channel', invoice = NULL, payment_hash = NULL, ciphertext = NULL, iv = NULL, last_hop = NULL, invoiced_at = NULL
         WHERE worker_id = ? AND payer = 'server' AND state IN ('awaiting_invoice', 'invoiced')`,
      )
      .run(w.id).changes;
    const unseen = "worker_id = ? AND payer = 'ai' AND pay_started_at IS NULL AND state IN ('awaiting_channel', 'awaiting_invoice', 'invoiced')";
    const covered = db.prepare(`SELECT id, task_id FROM payments WHERE ${unseen}`).all(w.id) as { id: string; task_id: string }[];
    db.prepare(
      `UPDATE payments SET payer = 'server', state = 'awaiting_channel', invoice = NULL, payment_hash = NULL, ciphertext = NULL, iv = NULL,
         last_hop = NULL, invoiced_at = NULL WHERE ${unseen}`,
    ).run(w.id);
    const dropped = db
      .prepare(
        `UPDATE payments SET state = 'failed', error = 'the pay line closed'
         WHERE worker_id = ? AND payer = 'ai' AND state IN ('awaiting_channel', 'awaiting_invoice', 'invoiced')`,
      )
      .run(w.id).changes;
    return { queued, dropped, covered };
  })();
  if (!moved) return;
  for (const c of moved.covered) logEvent('payment.covered', { workerId: w.id, taskId: c.task_id, paymentId: c.id }, { why: 'the pay line closed first' });
  logEvent(`payline.${state}`, { workerId: w.id }, {
    outpoint: ch.channel_outpoint,
    closeTx: ch.shutdown_transaction_hash ?? null,
    paymentsQueued: moved.queued,
    aiPaymentsDropped: moved.dropped,
  });
}

/** Ready pay lines that our server sees closing or closed. One question to the hub covers every worker. */
async function watchEnding(): Promise<void> {
  const watched = workersWhere("channel_state IN ('ready', 'closing') AND channel_outpoint IS NOT NULL");
  if (watched.length === 0) return;
  const all = await getHub().listChannels({ includeClosed: true });
  const byOutpoint = new Map(all.filter((c) => c.channel_outpoint).map((c) => [c.channel_outpoint!.toLowerCase(), c]));
  for (const w of watched) {
    // A pay line the hub does not list at all is left alone: an empty answer is not proof that it closed.
    const ch = byOutpoint.get(w.channel_outpoint!.toLowerCase());
    if (!ch || !isChannelEnding(ch)) continue;
    if (w.channel_state === 'closing' && !isChannelClosed(ch)) continue;
    markEnding(w, ch);
  }
}

/** What our server puts into a new pay line, in the pay coin's units. */
const payLineFunding = (): number =>
  PAY.udt ? Math.round(config.WORKER_CHANNEL_COINS * UNITS_PER_COIN) : ckbToShannons(config.WORKER_CHANNEL_CKB);

export const OLD_COIN_MESSAGE = 'We now pay in a different coin, so you get a new pay line. Your old one stays yours: cash it out any time.';

/**
 * PAY_COIN changed: a ready pay line in the old coin cannot pay today's tasks. The worker goes back to "no pay
 * line", so openNext() opens one in the new coin next to it. Our server's unpaid pay in the new coin waits for
 * it; pay owed in the old coin stays owed (flows/payout.ts will not ask for it in the wrong coin).
 */
function leaveOldCoin(): void {
  const db = getDb();
  const rows = db.prepare("SELECT id, channel_outpoint, channel_coin FROM workers WHERE channel_state = 'ready' AND COALESCE(channel_coin, 'ckb') != ?").all(PAY.id) as {
    id: string; channel_outpoint: string | null; channel_coin: string | null;
  }[];
  for (const r of rows) {
    db.transaction(() => {
      db.prepare("UPDATE workers SET channel_state = 'none', channel_attempts = 0, channel_error = ?, channel_outpoint = NULL, channel_id = NULL, channel_ready_at = NULL, channel_coin = NULL WHERE id = ? AND channel_state = 'ready'")
        .run(OLD_COIN_MESSAGE, r.id);
      db.prepare(
        `UPDATE payments SET state = 'awaiting_channel', invoice = NULL, payment_hash = NULL, ciphertext = NULL, iv = NULL, last_hop = NULL, invoiced_at = NULL
         WHERE worker_id = ? AND coin = ? AND payer = 'server' AND state IN ('awaiting_invoice', 'invoiced')`,
      ).run(r.id, PAY.id);
    })();
    logEvent('payline.old_coin', { workerId: r.id }, { outpoint: r.channel_outpoint, was: r.channel_coin ?? 'ckb', now: PAY.id });
  }
}

/** One pass of the pay-line lane. */
export async function payLineStep(): Promise<void> {
  leaveOldCoin();
  releaseQueued();
  await watchEnding();
  await watchOpening();
  await openNext();
}
