// Giving force-closed money back to the person (PLAN-REFUND.md, part D). Driven by the ticker.
//
// Why this exists: a browser wallet has no watcher of its own, so it hands its settlement key to our safety watcher.
// When a pay line is closed by force, the watcher collects the person's share after the waiting time (one epoch,
// about 4 hours) and Fiber v0.10.1 pays it to the WATCHER's own address (watchtower/actor.rs, build_settlement_tx:
// the output lock is `fee_provider_lock_script`, the watcher's key). Nothing in Fiber sends it on. This does:
//
//   1. trace    each force-closed pay line of a person, from the closing transaction along the commitment cell to
//               its end. In each step, what the watcher's wallet gained is read from the chain: its outputs minus
//               its inputs, in CKB and in token units.
//   2. owe      one row per collecting transaction (table refunds). The transaction hash is the key, so the same
//               money is owed once, ever, however often the trace runs.
//   3. pay      from our funding wallet, exactly that, to the person's own address. The signed transaction is written
//               down BEFORE it is broadcast; a lost one is sent again byte for byte, and a new one is built only when
//               the chain says the old one can never commit (the same rules as starting coins, fiber/funding.ts).
//   4. confirm  once it is in a block, the person's pay line message says the money is back, and onboarding opens a
//               new pay line by itself as soon as the CKB is at the address (onboarding.ts, moneyIsBack).
//
// Paid from the funding wallet, not from the watcher's: the watcher's key stays inside its own node, and the engine
// never holds it. What the watcher collected stays in its wallet (it is ours, and pays its fees).
import { coinOfUdt } from '../coin.ts';
import { COINS, FORCED_CLOSE_RETURNED_MESSAGE, FORCED_CLOSE_STUCK_MESSAGE, type ScriptJson } from '../contract.ts';
import { config } from '../config.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { getFunder, FundingError, lockScriptProblem, type CoinOutput, type TxStatus } from '../fiber/funding.ts';
import { getHub, isChannelClosed, type FiberChannel, type FiberScript } from '../fiber/hub.ts';
import { makeRpc, type RpcCall } from '../fiber/rpc.ts';
import { watcherWallet } from '../judge/nodes.ts';
import { isPaused, type WorkerRow } from '../session.ts';
import { errorText as short, normPubkey, parseJson } from '../util.ts';

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

/** A pay line whose money is not collected yet is looked at again after this long (collection takes ~4 h). */
const RETRACE_MS = 5 * 60_000;
/** Steps followed along one commitment cell. Seen on testnet: 3 (close, the watcher's share, our server's share). */
const MAX_STEPS = 12;
/** After a refund could not even be built (for example the funding wallet lacks the token), that refund waits this
 *  long before its next try. Others go ahead: one that cannot be paid must not hold up the rest. */
const SEND_BACKOFF_MS = 60_000;
/** A broadcast with no clear answer: how long the chain may not know it before it counts as lost. */
const UNCLEAR_SEND_GRACE_MS = 60_000;
/** A broadcast refund the chain no longer knows: wait this long before acting (public nodes can lag). */
const LOST_TX_MS = 10 * 60_000;
/** "The chain does not know it" this many times in a row before we act on it. */
const LOST_ANSWERS = 5;
/** Transactions built for one refund before we stop and leave it to our team (each one could not commit). */
const MAX_BUILDS = 3;

// ---------------------------------------------------------------------------------------------
// Reading the chain
// ---------------------------------------------------------------------------------------------

export interface ChainCell { capacity: bigint; lock: FiberScript; type: FiberScript | null; data: string }
export interface ChainTx { inputs: { txHash: string; index: number }[]; outputs: ChainCell[] }

/** What the refund needs from the CKB chain. Tests put a fake here. */
export interface RefundChain {
  /** The transaction if it is in a block, else null (not there yet, or the chain could not say). */
  committedTx(hash: string): Promise<ChainTx | null>;
  /** true while the cell is unspent. */
  isLive(txHash: string, index: number): Promise<boolean>;
  /** Transactions that spent some cell with exactly this lock, oldest first. */
  spendersOfLock(lock: FiberScript): Promise<string[]>;
}

type RawTx = {
  transaction: {
    inputs: { previous_output: { tx_hash: string; index: string } }[];
    outputs: { capacity: string; lock: FiberScript; type: FiberScript | null }[];
    outputs_data: string[];
  };
  tx_status: { status: string };
} | null;

function chainFromRpc(call: RpcCall): RefundChain {
  // A committed transaction never changes, so it is kept (bounded) and not asked for again.
  const seen = new Map<string, ChainTx>();
  return {
    async committedTx(hash) {
      const hit = seen.get(hash);
      if (hit) return hit;
      const r = await call<RawTx>('get_transaction', [hash]);
      if (r?.tx_status?.status !== 'committed' || !r.transaction) return null;
      const t = r.transaction;
      const tx: ChainTx = {
        inputs: t.inputs.map((i) => ({ txHash: i.previous_output.tx_hash, index: Number(BigInt(i.previous_output.index)) })),
        outputs: t.outputs.map((o, i) => ({ capacity: BigInt(o.capacity), lock: o.lock, type: o.type ?? null, data: t.outputs_data[i] ?? '0x' })),
      };
      if (seen.size > 2_000) seen.clear();
      seen.set(hash, tx);
      return tx;
    },
    async isLive(txHash, index) {
      const r = await call<{ status?: string }>('get_live_cell', [{ tx_hash: txHash, index: `0x${index.toString(16)}` }, false]);
      return r?.status === 'live';
    },
    async spendersOfLock(lock) {
      const r = await call<{ objects?: { tx_hash: string; io_type: string }[] }>('get_transactions', [
        { script: lock, script_type: 'lock', script_search_mode: 'exact' },
        'asc',
        '0x64',
        null,
      ]);
      return [...new Set((r?.objects ?? []).filter((o) => o.io_type === 'input').map((o) => o.tx_hash))];
    },
  };
}

let chain: RefundChain | undefined;
const getChain = (): RefundChain => (chain ??= chainFromRpc(makeRpc(config.CKB_RPC_URL, { timeoutMs: 20_000 })));
export function setRefundChainForTests(c: RefundChain | null): void {
  chain = c ?? undefined;
}

const sameScript = (a: FiberScript | null, b: FiberScript | null): boolean =>
  !!a && !!b && a.code_hash.toLowerCase() === b.code_hash.toLowerCase() && a.hash_type === b.hash_type && a.args.toLowerCase() === b.args.toLowerCase();
const scriptKey = (s: FiberScript) => `${s.code_hash.toLowerCase()}|${s.hash_type}|${s.args.toLowerCase()}`;

/** A token cell's amount: the first 16 bytes of its data, little-endian. */
export function cellUnits(data: string): bigint {
  const hex = data.replace(/^0x/i, '');
  if (hex.length < 32) return 0n;
  let v = 0n;
  for (let i = 15; i >= 0; i -= 1) v = (v << 8n) | BigInt(parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  return v;
}

// ---------------------------------------------------------------------------------------------
// 1. Trace
// ---------------------------------------------------------------------------------------------

export interface Collected {
  /** The transaction in which the watcher collected it. */
  settleTx: string;
  ckbShannons: bigint;
  udt: FiberScript | null;
  units: bigint;
}

export interface Trace {
  collected: Collected[];
  /** true when the commitment cell is fully spent: nothing more can come. */
  finished: boolean;
}

/** What the watcher's wallet gained in one transaction: its outputs minus its inputs. null if an input cannot be read. */
async function watcherGain(c: RefundChain, tx: ChainTx, watcher: FiberScript): Promise<{ ckb: bigint; byToken: Map<string, { udt: FiberScript; units: bigint }> } | null> {
  let ckb = 0n;
  const byToken = new Map<string, { udt: FiberScript; units: bigint }>();
  const add = (cell: ChainCell, sign: 1n | -1n) => {
    ckb += sign * cell.capacity;
    if (cell.type) {
      const k = scriptKey(cell.type);
      const t = byToken.get(k) ?? { udt: cell.type, units: 0n };
      t.units += sign * cellUnits(cell.data);
      byToken.set(k, t);
    }
  };
  for (const o of tx.outputs) if (sameScript(o.lock, watcher)) add(o, 1n);
  for (const i of tx.inputs) {
    const prev = await c.committedTx(i.txHash);
    const cell = prev?.outputs[i.index];
    if (!cell) return null; // cannot be sure what the watcher put in: do not guess an amount
    if (sameScript(cell.lock, watcher)) add(cell, -1n);
  }
  return { ckb, byToken };
}

/**
 * Follows a force-closed pay line from its closing transaction to the end of its commitment cell, and returns every
 * step in which the watcher's wallet gained money. null when the closing transaction is not in a block yet.
 * The commitment cell is the closing transaction's first output (Fiber's commitment transaction; seen on all five
 * forced closes on testnet, 9 Dec 2026); each step that does not end it makes a new one with the same lock code.
 */
export async function traceForcedClose(c: RefundChain, closeTx: string, watcher: FiberScript): Promise<Trace | null> {
  const close = await c.committedTx(closeTx);
  if (!close || close.outputs.length === 0) return null;
  const commitmentCode = close.outputs[0].lock.code_hash.toLowerCase();
  const collected: Collected[] = [];
  let cur = { txHash: closeTx, index: 0, lock: close.outputs[0].lock };

  for (let step = 0; step < MAX_STEPS; step += 1) {
    if (await c.isLive(cur.txHash, cur.index)) return { collected, finished: false }; // not collected yet
    let next: { hash: string; tx: ChainTx } | null = null;
    for (const hash of await c.spendersOfLock(cur.lock)) {
      const tx = await c.committedTx(hash);
      if (tx?.inputs.some((i) => i.txHash.toLowerCase() === cur.txHash.toLowerCase() && i.index === cur.index)) {
        next = { hash, tx };
        break;
      }
    }
    if (!next) return { collected, finished: false }; // spent, but the spender is not readable yet: look again later

    const gain = await watcherGain(c, next.tx, watcher);
    if (!gain) return { collected, finished: false };
    if (gain.ckb > 0n) {
      const tokens = [...gain.byToken.values()].filter((t) => t.units > 0n);
      if (tokens.length > 1) throw new Error(`the watcher gained more than one kind of token in ${next.hash}`);
      // The money can only have come out of the pay line's cell: never owe more than that cell held.
      const spent = (await c.committedTx(cur.txHash))?.outputs[cur.index];
      if (!spent || gain.ckb > spent.capacity || (tokens[0] && tokens[0].units > cellUnits(spent.data))) {
        throw new Error(`the watcher's gain in ${next.hash} is more than the pay line held: not paid, left to our team`);
      }
      collected.push({ settleTx: next.hash, ckbShannons: gain.ckb, udt: tokens[0]?.udt ?? null, units: tokens[0]?.units ?? 0n });
    }

    const at = next.tx.outputs.findIndex((o) => o.lock.code_hash.toLowerCase() === commitmentCode && !sameScript(o.lock, watcher));
    if (at < 0) return { collected, finished: true };
    cur = { txHash: next.hash, index: at, lock: next.tx.outputs[at].lock };
  }
  return { collected, finished: false };
}

// ---------------------------------------------------------------------------------------------
// 2. Owe
// ---------------------------------------------------------------------------------------------

export interface RefundRow {
  settle_tx: string;
  worker_id: string;
  channel_outpoint: string;
  ckb_shannons: number;
  udt: string | null;
  units: string;
  state: 'due' | 'sending' | 'sent' | 'confirmed' | 'failed';
  refund_tx: string | null;
  signed_tx: string | null;
  sends: number;
  error: string | null;
  created_at: number;
  updated_at: number;
}

const tracedKey = (outpoint: string) => `refund_traced:${outpoint.toLowerCase()}`;
const isTraced = (outpoint: string) => !!getDb().prepare('SELECT 1 FROM settings WHERE key = ?').get(tracedKey(outpoint));
const markTraced = (outpoint: string) =>
  getDb().prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO NOTHING").run(tracedKey(outpoint));

/** Not looked at again before this time (in memory: a restart looks at once). */
const nextTraceAt = new Map<string, number>();
let watcherLock: FiberScript | null = null;

async function watcherLockScript(): Promise<FiberScript | null> {
  if (watcherLock) return watcherLock;
  try {
    const info = await watcherWallet().nodeInfo();
    const lock = info.default_funding_lock_script as FiberScript | undefined;
    if (lock && !lockScriptProblem(lock)) watcherLock = lock;
  } catch {
    /* the watcher did not answer: try again on the next pass */
  }
  return watcherLock;
}

const forcedAndClosed = (ch: FiberChannel) => isChannelClosed(ch) && /UNCOOPERATIVE/i.test(String(ch.state.state_flags ?? ''));

/** Finds money the watcher collected from people's pay lines and writes down what is owed to whom. */
async function discover(): Promise<void> {
  const db = getDb();
  const channels = (await getHub().listChannels({ includeClosed: true })).filter(
    (ch) => forcedAndClosed(ch) && ch.shutdown_transaction_hash && ch.channel_outpoint && !isTraced(ch.channel_outpoint),
  );
  if (channels.length === 0) return;
  const watcher = await watcherLockScript();
  if (!watcher) return;

  const workers = db.prepare('SELECT id, pubkey FROM workers').all() as { id: string; pubkey: string }[];
  const byPubkey = new Map(workers.map((w) => [normPubkey(w.pubkey), w.id]));
  const at = now();
  for (const ch of channels) {
    const outpoint = ch.channel_outpoint!;
    if ((nextTraceAt.get(outpoint) ?? 0) > at) continue;
    nextTraceAt.set(outpoint, at + RETRACE_MS);
    const workerId = byPubkey.get(normPubkey(ch.pubkey));
    if (!workerId) {
      markTraced(outpoint); // not a person's pay line (for example the demo AI's): nothing of theirs to give back
      continue;
    }
    let trace: Trace | null;
    try {
      trace = await traceForcedClose(getChain(), ch.shutdown_transaction_hash!, watcher);
    } catch (e) {
      console.warn(`[refund] could not follow ${outpoint}: ${short(e)}`);
      // Something on the chain is not as expected (for example more than the line held). Not paid by itself:
      // our team looks (admin page), and the person is told it is not on its way by itself.
      const key = `refund_blocked:${outpoint.toLowerCase()}`;
      if (db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO NOTHING").run(key).changes === 1) {
        logEvent('refund.blocked', { workerId }, { outpoint, error: short(e) });
        tellStuck(workerId, outpoint);
      }
      continue;
    }
    if (!trace) continue;
    db.transaction(() => {
      for (const c of trace!.collected) {
        const added = db
          .prepare(
            `INSERT INTO refunds (settle_tx, worker_id, channel_outpoint, ckb_shannons, udt, units, state, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'due', ?, ?) ON CONFLICT(settle_tx) DO NOTHING`,
          )
          .run(c.settleTx, workerId, outpoint, Number(c.ckbShannons), c.udt ? JSON.stringify(c.udt) : null, c.units.toString(), at, at);
        if (added.changes === 1) {
          logEvent('refund.owed', { workerId }, { outpoint, settleTx: c.settleTx, ckb: Number(c.ckbShannons) / 1e8, units: c.units.toString() });
        }
      }
      if (trace!.finished) markTraced(outpoint);
    })();
    if (trace.finished) nextTraceAt.delete(outpoint);
  }
}

// ---------------------------------------------------------------------------------------------
// 3. Pay, and 4. confirm
// ---------------------------------------------------------------------------------------------

const rows = (where: string, ...args: unknown[]) =>
  getDb().prepare(`SELECT * FROM refunds WHERE ${where} ORDER BY created_at, rowid`).all(...args) as RefundRow[];

/** Refund transactions on their way that this process did not broadcast (sent before a restart). */
export function unknownRefundTxs(): string[] {
  const funder = getFunder();
  return rows("state IN ('sending', 'sent') AND refund_tx IS NOT NULL").map((r) => r.refund_tx!).filter((tx) => !funder.knows(tx));
}

/** The bytes a cell takes on the chain, which is the least CKB it must hold. */
function cellSizeShannons(lock: FiberScript, udt: FiberScript | null): number {
  const scriptBytes = (s: FiberScript) => 32 + 1 + (s.args.length - 2) / 2;
  const bytes = 8 + scriptBytes(lock) + (udt ? scriptBytes(udt) + 16 : 0);
  return bytes * 100_000_000;
}

/** The output that pays one refund, or why it cannot be paid. */
export function refundOutput(r: RefundRow, lock: FiberScript): CoinOutput | string {
  const problem = lockScriptProblem(lock);
  if (problem) return `the address cannot be paid: ${problem}`;
  const udt = parseJson<FiberScript>(r.udt);
  const shannons = Math.max(r.ckb_shannons, cellSizeShannons(lock, udt));
  if (!udt) return { lock, shannons };
  const coin = coinOfUdt(udt as ScriptJson);
  const dep = coin && coin !== 'ckb' ? COINS[coin].udtCellDep : null;
  if (!dep || !('cell_dep' in dep)) return 'the token is not one we know how to send';
  const d = dep.cell_dep;
  return { lock, shannons, udt: { script: udt, cellDep: { txHash: d.out_point.tx_hash, index: d.out_point.index, depType: d.dep_type }, units: r.units } };
}

/** Per refund: not tried again before this time (in memory: a restart tries at once). */
const nextTryAt = new Map<string, number>();
const unknownStreak = new Map<string, number>();

export function resetRefundsForTests(): void {
  nextTryAt.clear();
  unknownStreak.clear();
  nextTraceAt.clear();
  watcherLock = null;
}
export function setWatcherLockForTests(lock: FiberScript | null): void {
  watcherLock = lock;
}

function set(r: RefundRow, fields: Partial<RefundRow>, onlyIfState = r.state): boolean {
  const keys = Object.keys(fields);
  const res = getDb()
    .prepare(`UPDATE refunds SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE settle_tx = ? AND state = ?`)
    .run(...keys.map((k) => (fields as Record<string, unknown>)[k]), now(), r.settle_tx, onlyIfState);
  return res.changes === 1;
}

function lostLongEnough(tx: string, st: TxStatus): boolean {
  if (st.state !== 'unknown') {
    unknownStreak.delete(tx);
    return false;
  }
  const n = (unknownStreak.get(tx) ?? 0) + 1;
  unknownStreak.set(tx, n);
  return n >= LOST_ANSWERS;
}

/** Puts a message on the person's screen, if the pay line it is about is still the one they see. */
function tellPerson(workerId: string, outpoint: string, message: string): void {
  const db = getDb();
  const w = db.prepare('SELECT id, channel_state, channel_outpoint FROM workers WHERE id = ?').get(workerId) as Pick<WorkerRow, 'id' | 'channel_state' | 'channel_outpoint'> | undefined;
  if (w && w.channel_state === 'closed' && (w.channel_outpoint ?? '').toLowerCase() === outpoint.toLowerCase()) {
    db.prepare('UPDATE workers SET channel_error = ? WHERE id = ? AND channel_state = ?').run(message, w.id, 'closed');
  }
}
/** The money is in the person's address. */
const announce = (r: RefundRow) => tellPerson(r.worker_id, r.channel_outpoint, FORCED_CLOSE_RETURNED_MESSAGE);
/** It will not come back by itself: the screen must stop saying it will. Our team sees it on the admin page. */
const tellStuck = (workerId: string, outpoint: string) => tellPerson(workerId, outpoint, FORCED_CLOSE_STUCK_MESSAGE);

/** Refunds that will not be paid by themselves, or keep failing: for the admin page. */
export function stuckRefunds(): number {
  return (getDb().prepare("SELECT COUNT(*) AS n FROM refunds WHERE state = 'failed' OR (state = 'due' AND error IS NOT NULL)").get() as { n: number }).n;
}

/** A refund transaction looks lost or was refused: same bytes again; a new one only when it can never commit. */
async function sendAgainOrRebuild(r: RefundRow, why: string): Promise<void> {
  const funder = getFunder();
  const outcome = await funder.rebroadcast(r.signed_tx!).catch(() => 'unclear' as const);
  if (outcome === 'unclear') return; // asked again on a later pass
  unknownStreak.delete(r.refund_tx!);
  if (outcome === 'accepted') {
    if (set(r, { state: 'sent' })) logEvent('refund.resent', { workerId: r.worker_id }, { settleTx: r.settle_tx, tx: r.refund_tx, why });
    return;
  }
  // "Its inputs are spent." If they were spent by this very transaction, it is in a block: never build a second one.
  const st = await funder.status(r.refund_tx!).catch(() => null);
  if (!st || (st.state !== 'unknown' && st.state !== 'rejected')) return;
  if (r.sends >= MAX_BUILDS) {
    if (set(r, { state: 'failed', error: `${why}; built ${r.sends} times, left to our team` })) {
      logEvent('refund.failed', { workerId: r.worker_id }, { settleTx: r.settle_tx, tx: r.refund_tx, why });
      tellStuck(r.worker_id, r.channel_outpoint);
    }
    return;
  }
  if (set(r, { state: 'due', refund_tx: null, signed_tx: null, error: `${why}; its coins were spent elsewhere, so a new one is built` })) {
    logEvent('refund.rebuild', { workerId: r.worker_id }, { settleTx: r.settle_tx, tx: r.refund_tx, why });
  }
}

/** Refunds on their way: confirmed once in a block; lost or refused ones are sent again. */
async function follow(): Promise<void> {
  const funder = getFunder();
  for (const r of rows("state IN ('sending', 'sent')")) {
    if (!r.refund_tx) {
      // Marked for sending, never signed: nothing left us.
      set(r, { state: 'due' });
      continue;
    }
    let st: TxStatus;
    try {
      st = await funder.status(r.refund_tx);
    } catch {
      continue;
    }
    const lost = lostLongEnough(r.refund_tx, st);
    if (st.state === 'committed') {
      if (set(r, { state: 'confirmed', error: null })) {
        logEvent('refund.confirmed', { workerId: r.worker_id }, { settleTx: r.settle_tx, tx: r.refund_tx, ckb: r.ckb_shannons / 1e8, units: r.units });
        announce(r);
      }
    } else if (st.state === 'pending' || st.state === 'proposed') {
      if (r.state === 'sending') {
        await funder.adopt(r.refund_tx).catch(() => false);
        set(r, { state: 'sent' });
      }
    } else if (st.state === 'rejected') {
      await sendAgainOrRebuild(r, `refused: ${st.reason ?? 'no reason given'}`);
    } else if (lost && now() - r.updated_at > (r.state === 'sending' ? UNCLEAR_SEND_GRACE_MS : LOST_TX_MS)) {
      await sendAgainOrRebuild(r, 'the chain does not know the transaction');
    }
  }
}

/**
 * Why no new refund may be built right now, or null. A refund is built only while every earlier transaction of the
 * funding wallet is in a block, so it spends only confirmed coins: if an earlier transaction were lost, a refund
 * built on its change could never commit and never be resolved (it would not even count as "spent elsewhere").
 * Refunds are rare, so waiting one block costs nothing.
 */
function heldBecause(): string | null {
  if (isPaused()) return 'paused';
  if (!getFunder().available()) return 'no funding key';
  if (rows("state IN ('sending', 'sent')").length > 0) return 'an earlier refund is not confirmed yet';
  const coins = getDb().prepare("SELECT 1 FROM workers WHERE coins_state IN ('sending', 'sent') LIMIT 1").get();
  if (coins) return 'a starting-coins transaction is not confirmed yet';
  return null;
}

/** Sends at most one refund per pass (see heldBecause). One that cannot be built waits; the next one is tried. */
async function payDue(): Promise<void> {
  const at = now();
  const due = rows("state = 'due'").filter((r) => (nextTryAt.get(r.settle_tx) ?? 0) <= at);
  if (due.length === 0 || heldBecause()) return;
  const db = getDb();
  for (const r of due) {
    const w = db.prepare('SELECT lock_script FROM workers WHERE id = ?').get(r.worker_id) as { lock_script: string | null } | undefined;
    let lock: FiberScript | null = null;
    try {
      lock = parseJson<FiberScript>(w?.lock_script);
    } catch {
      lock = null;
    }
    const out = lock ? refundOutput(r, lock) : 'the person has no address on file';
    if (typeof out === 'string') {
      if (set(r, { state: 'failed', error: out })) {
        logEvent('refund.failed', { workerId: r.worker_id }, { settleTx: r.settle_tx, why: out });
        tellStuck(r.worker_id, r.channel_outpoint);
      }
      continue;
    }
    if (!set(r, { state: 'sending', sends: r.sends + 1, error: null })) continue;
    try {
      const sent = await getFunder().sendCoins([out], (txHash, signed) => {
        // Written BEFORE the broadcast: after a crash this tells us whether the money left, and lets us send the
        // very same transaction again instead of a second one.
        db.prepare("UPDATE refunds SET refund_tx = ?, signed_tx = ?, updated_at = ? WHERE settle_tx = ? AND state = 'sending'").run(txHash, signed, now(), r.settle_tx);
      });
      db.prepare("UPDATE refunds SET state = 'sent', updated_at = ? WHERE settle_tx = ? AND state = 'sending'").run(now(), r.settle_tx);
      nextTryAt.delete(r.settle_tx);
      logEvent('refund.sent', { workerId: r.worker_id }, { settleTx: r.settle_tx, tx: sent.txHash, ckb: out.shannons / 1e8, units: r.units, feeShannons: sent.feeShannons });
      return; // one per pass: the next is built once this one is in a block
    } catch (e) {
      if (e instanceof FundingError && e.maybeSent) {
        // Unknown outcome: the row stays 'sending' with its hash, and follow() finds out. Nothing new meanwhile.
        logEvent('refund.unclear', { workerId: r.worker_id }, { settleTx: r.settle_tx, error: short(e) });
        return;
      }
      // Certainly not sent. Not counted as a build; this refund waits, the next one is tried now.
      db.prepare("UPDATE refunds SET state = 'due', refund_tx = NULL, signed_tx = NULL, sends = sends - 1, error = ?, updated_at = ? WHERE settle_tx = ? AND state = 'sending'").run(short(e), now(), r.settle_tx);
      nextTryAt.set(r.settle_tx, now() + SEND_BACKOFF_MS);
      logEvent('refund.error', { workerId: r.worker_id }, { settleTx: r.settle_tx, error: short(e) });
      console.warn(`[refund] could not build a refund, it waits ${SEND_BACKOFF_MS / 1000} s: ${short(e)}`);
    }
  }
}

/** One pass of the refunds lane. */
export async function refundStep(): Promise<void> {
  await follow();
  await discover();
  await payDue();
}
