// Giving force-closed money back (flows/refund.ts). The chain is a fake built from REAL testnet transactions of
// 9 Dec 2026 (forced-close.fixture.json): one pay line closed by force, the step where our safety watcher collected
// the person's share, and the step where our server collected its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.FUNDING_PRIVATE_KEY = '';
  process.env.HUB_RPC_URL = 'http://127.0.0.1:1';
  process.env.HUB_PUBKEY = '';
});

import fixture from './forced-close.fixture.json';
import { FORCED_CLOSE_MESSAGE, FORCED_CLOSE_RETURNED_MESSAGE, FORCED_CLOSE_STUCK_MESSAGE } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { FundingError, setFunderForTests } from '../../src/fiber/funding.ts';
import { setHubForTests, type FiberScript } from '../../src/fiber/hub.ts';
import { coinsStep, resetOnboardingForTests } from '../../src/flows/onboarding.ts';
import {
  cellUnits,
  refundStep,
  resetRefundsForTests,
  setRefundChainForTests,
  setWatcherLockForTests,
  stuckRefunds,
  traceForcedClose,
  type ChainTx,
  type RefundChain,
  type RefundRow,
} from '../../src/flows/refund.ts';
import { addWorker, events, FakeFiber, FakeFunder, setWorker, worker } from './helpers.ts';

type FxTx = { status: string; inputs: [string, number][]; outputs: { capacity: string; lock: FiberScript; type: FiberScript | null; data: string }[] };
const TXS = fixture.txs as unknown as Record<string, FxTx>;
const WATCHER: FiberScript = { ...TXS[fixture.settleTx].outputs.find((o) => o.lock.args === fixture.watcherArgs)!.lock };
const CWBTC = TXS[fixture.closeTx].outputs[0].type!;
/** What the watcher's wallet gained in the collecting transaction, worked out by hand from the explorer. */
const GAINED_SHANNONS = 18_599_998_260n; // 185.9999826 CKB
const GAINED_UNITS = 3800n;

class FixtureChain implements RefundChain {
  hidden = new Set<string>();
  live = new Set<string>();
  calls = 0;
  async committedTx(hash: string): Promise<ChainTx | null> {
    this.calls += 1;
    const t = TXS[hash];
    if (!t || this.hidden.has(hash) || t.status !== 'committed') return null;
    return {
      inputs: t.inputs.map(([txHash, index]) => ({ txHash, index })),
      outputs: t.outputs.map((o) => ({ capacity: BigInt(o.capacity), lock: o.lock, type: o.type, data: o.data })),
    };
  }
  async isLive(txHash: string, index: number) {
    return this.live.has(`${txHash}:${index}`);
  }
  async spendersOfLock(lock: FiberScript) {
    const out: string[] = [];
    for (const [hash, t] of Object.entries(TXS)) {
      if (this.hidden.has(hash)) continue;
      if (t.inputs.some(([h, i]) => TXS[h]?.outputs[i]?.lock.args === lock.args && TXS[h]?.outputs[i]?.lock.code_hash === lock.code_hash)) out.push(hash);
    }
    return out;
  }
}

let chain: FixtureChain;
let funder: FakeFunder;
let fiber: FakeFiber;

beforeEach(() => {
  resetDbForTests();
  resetOnboardingForTests();
  resetRefundsForTests();
  chain = new FixtureChain();
  funder = new FakeFunder();
  fiber = new FakeFiber();
  setRefundChainForTests(chain);
  setWatcherLockForTests(WATCHER);
  setFunderForTests(funder);
  setHubForTests(fiber.hub());
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T10:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  setRefundChainForTests(null);
  setFunderForTests(null);
  setHubForTests(null);
});
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const refunds = () => getDb().prepare('SELECT * FROM refunds ORDER BY created_at').all() as RefundRow[];
const OUTPOINT = '0x68e27882a5fca87c6931048344646e5005d96ce51e3d8b947b8c07e2b38a3b6c00000000';

/** A person whose pay line our hub closed by force, as on testnet. */
function forcedClosedWorker() {
  const w = addWorker({ coins_state: 'confirmed' });
  setWorker(w.id, { channel_state: 'closed', channel_outpoint: OUTPOINT, channel_error: FORCED_CLOSE_MESSAGE });
  fiber.setChannel(w.pubkey, 'Closed', {
    channel_outpoint: OUTPOINT,
    shutdown_transaction_hash: fixture.closeTx,
    state: { state_name: 'Closed', state_flags: 'UNCOOPERATIVE_LOCAL' },
  });
  return w;
}

describe('tracing a forced close on the chain', () => {
  it('finds exactly what the watcher collected, from the real testnet transactions', async () => {
    const t = await traceForcedClose(chain, fixture.closeTx, WATCHER);
    expect(t).not.toBeNull();
    expect(t!.finished).toBe(true);
    expect(t!.collected).toHaveLength(1);
    expect(t!.collected[0]).toEqual({ settleTx: fixture.settleTx, ckbShannons: GAINED_SHANNONS, udt: CWBTC, units: GAINED_UNITS });
  });

  it('owes nothing while the money is still waiting on the chain (not collected yet)', async () => {
    chain.live.add(`${fixture.closeTx}:0`);
    const t = await traceForcedClose(chain, fixture.closeTx, WATCHER);
    expect(t).toEqual({ collected: [], finished: false });
  });

  it('waits when the closing transaction is not in a block yet', async () => {
    chain.hidden.add(fixture.closeTx);
    expect(await traceForcedClose(chain, fixture.closeTx, WATCHER)).toBeNull();
  });

  it('does not guess an amount when an input of the collecting step cannot be read', async () => {
    const watcherInput = TXS[fixture.settleTx].inputs.find(([h]) => h !== fixture.closeTx)![0];
    chain.hidden.add(watcherInput);
    expect(await traceForcedClose(chain, fixture.closeTx, WATCHER)).toEqual({ collected: [], finished: false });
  });

  it('never owes more than the pay line held', async () => {
    // Make the watcher's input in the collecting step look tiny, so its "gain" would be more than the line held.
    const settle = TXS[fixture.settleTx];
    const [prevHash, prevIndex] = settle.inputs.find(([h]) => h !== fixture.closeTx)!;
    const saved = TXS[prevHash].outputs[prevIndex].capacity;
    TXS[prevHash].outputs[prevIndex].capacity = '0x0';
    try {
      await expect(traceForcedClose(chain, fixture.closeTx, WATCHER)).rejects.toThrow(/more than the pay line held/);
    } finally {
      TXS[prevHash].outputs[prevIndex].capacity = saved;
    }
  });

  it('reads token amounts little-endian from the first 16 bytes', () => {
    expect(cellUnits('0x' + 'e80e' + '00'.repeat(14))).toBe(3816n);
    expect(cellUnits('0x')).toBe(0n);
  });
});

describe('sending it back', () => {
  it('owes it once, pays the exact amount to the person, confirms, and tells the person', async () => {
    const w = forcedClosedWorker();
    await refundStep();
    expect(refunds()).toHaveLength(1);
    expect(funder.sends).toHaveLength(1);
    const [out] = funder.sends[0].outputs;
    expect(out.lock).toEqual(JSON.parse(worker(w.id).lock_script));
    expect(out.shannons).toBe(Number(GAINED_SHANNONS));
    expect(out.udt?.units).toBe(GAINED_UNITS.toString());
    expect(out.udt?.script).toEqual(CWBTC);
    expect(refunds()[0]).toMatchObject({ state: 'sent', refund_tx: funder.sends[0].txHash, sends: 1 });

    // Many more passes, and a restart: never owed or paid twice.
    later(10 * 60_000);
    await refundStep();
    resetRefundsForTests();
    setWatcherLockForTests(WATCHER);
    getDb().prepare("DELETE FROM settings WHERE key LIKE 'refund_traced:%'").run();
    await refundStep();
    expect(refunds()).toHaveLength(1);
    expect(funder.sends).toHaveLength(1);

    funder.commit(funder.sends[0].txHash);
    await refundStep();
    expect(refunds()[0].state).toBe('confirmed');
    expect(worker(w.id).channel_error).toBe(FORCED_CLOSE_RETURNED_MESSAGE);
    expect(events('refund.confirmed')).toHaveLength(1);
  });

  it('does not change the message of a person who already has a new pay line', async () => {
    const w = forcedClosedWorker();
    await refundStep();
    setWorker(w.id, { channel_state: 'ready', channel_outpoint: '0x' + '11'.repeat(36), channel_error: null });
    funder.commit(funder.sends[0].txHash);
    await refundStep();
    expect(refunds()[0].state).toBe('confirmed');
    expect(worker(w.id).channel_error).toBeNull();
  });

  it('pays nothing for a pay line that is not a person\'s', async () => {
    fiber.setChannel('03' + 'ab'.repeat(32), 'Closed', {
      channel_outpoint: OUTPOINT,
      shutdown_transaction_hash: fixture.closeTx,
      state: { state_name: 'Closed', state_flags: 'UNCOOPERATIVE_LOCAL' },
    });
    await refundStep();
    expect(refunds()).toHaveLength(0);
    expect(funder.sends).toHaveLength(0);
  });

  it('pays nothing after an agreed close (the person was paid by the close itself)', async () => {
    const w = forcedClosedWorker();
    fiber.channels.get(w.pubkey)![0].state = { state_name: 'Closed', state_flags: 'COOPERATIVE' };
    await refundStep();
    expect(refunds()).toHaveLength(0);
  });

  it('a crash between signing and sending: the same signed bytes go out again, never a second transaction', async () => {
    forcedClosedWorker();
    funder.nextError = new FundingError('no clear answer when broadcasting', true);
    await refundStep();
    const [r] = refunds();
    expect(r.state).toBe('sending');
    expect(r.refund_tx).toBe(funder.seenBeforeBroadcast[0]);
    expect(r.signed_tx).toBe(`signed:${r.refund_tx}`);
    // The chain does not know it, again and again: only then the very same bytes are sent again.
    for (let i = 0; i < 5; i++) {
      later(30_000);
      await refundStep();
    }
    expect(funder.rebroadcasts).toEqual([r.refund_tx]);
    expect(funder.sends).toHaveLength(0);
    expect(refunds()[0].state).toBe('sent');
  });

  it('a transaction that can never commit is rebuilt, a few times at most, then left to our team', async () => {
    forcedClosedWorker();
    funder.rebroadcastResult = 'cannot_commit';
    await refundStep();
    for (let round = 0; round < 3; round++) {
      funder.states.set(refunds()[0].refund_tx!, 'rejected');
      await refundStep();
    }
    expect(funder.sends).toHaveLength(3);
    expect(refunds()[0].state).toBe('failed');
    expect(events('refund.failed')).toHaveLength(1);
  });

  it('never rebuilds a transaction the chain says is already in a block', async () => {
    forcedClosedWorker();
    await refundStep();
    funder.commit(funder.sends[0].txHash);
    funder.rebroadcastResult = 'cannot_commit';
    await refundStep();
    expect(refunds()[0].state).toBe('confirmed');
    expect(funder.sends).toHaveLength(1);
  });

  it('a send the wallet could not even build is tried again later, without counting it', async () => {
    forcedClosedWorker();
    funder.nextError = new FundingError('could not build the transaction: not enough token', false);
    await refundStep();
    expect(refunds()[0]).toMatchObject({ state: 'due', sends: 0, refund_tx: null });
    await refundStep(); // still waiting after the failure
    expect(funder.sends).toHaveLength(0);
    later(61_000);
    await refundStep();
    expect(funder.sends).toHaveLength(1);
    expect(refunds()[0].state).toBe('sent');
  });

  it('holds while our service is paused', async () => {
    forcedClosedWorker();
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    await refundStep();
    expect(refunds()[0].state).toBe('due');
    expect(funder.sends).toHaveLength(0);
  });

  it('one refund that cannot be built does not hold up the others', async () => {
    forcedClosedWorker();
    const other = addWorker({ coins_state: 'confirmed' });
    getDb()
      .prepare("INSERT INTO refunds (settle_tx, worker_id, channel_outpoint, ckb_shannons, udt, units, state, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, '0', 'due', ?, ?)")
      .run('0x' + '33'.repeat(32), other.id, '0x' + '44'.repeat(36), 100 * 1e8, Date.now() + 1, Date.now() + 1);
    funder.nextError = new FundingError('could not build the transaction: not enough token', false);
    await refundStep(); // the token refund fails to build; the CKB one goes out in the same pass
    expect(funder.sends).toHaveLength(1);
    expect(funder.sends[0].outputs[0].udt).toBeUndefined();
    funder.commit(funder.sends[0].txHash);
    later(61_000);
    await refundStep();
    expect(funder.sends).toHaveLength(2);
    expect(funder.sends[1].outputs[0].udt?.units).toBe(GAINED_UNITS.toString());
  });

  it('waits while a starting-coins transaction of the same wallet is not in a block yet', async () => {
    forcedClosedWorker();
    const newcomer = addWorker();
    setWorker(newcomer.id, { coins_state: 'sent', coins_tx: '0x' + '55'.repeat(32) });
    await refundStep();
    expect(refunds()[0].state).toBe('due');
    expect(funder.sends).toHaveLength(0);
    setWorker(newcomer.id, { coins_state: 'confirmed' });
    await refundStep();
    expect(funder.sends).toHaveLength(1);
  });

  it('sends one refund per block, so none is ever built on an unconfirmed one', async () => {
    forcedClosedWorker();
    const other = addWorker({ coins_state: 'confirmed' });
    getDb()
      .prepare("INSERT INTO refunds (settle_tx, worker_id, channel_outpoint, ckb_shannons, udt, units, state, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, '0', 'due', ?, ?)")
      .run('0x' + '33'.repeat(32), other.id, '0x' + '44'.repeat(36), 100 * 1e8, Date.now() + 1, Date.now() + 1);
    await refundStep();
    await refundStep();
    expect(funder.sends).toHaveLength(1);
    funder.commit(funder.sends[0].txHash);
    await refundStep();
    expect(funder.sends).toHaveLength(2);
  });

  it('a token we do not know is not sent', async () => {
    const w = forcedClosedWorker();
    await refundStep();
    // Same row, other token: rewrite it as owed in an unknown token and send again.
    getDb().prepare("UPDATE refunds SET state = 'due', refund_tx = NULL, signed_tx = NULL, udt = ? WHERE 1").run(JSON.stringify({ ...CWBTC, args: '0x' + '22'.repeat(32) }));
    await refundStep();
    expect(refunds()[0].state).toBe('failed');
    expect(refunds()[0].error).toMatch(/token/);
    // The screen stops saying it comes back by itself, and the admin page counts it.
    expect(worker(w.id).channel_error).toBe(FORCED_CLOSE_STUCK_MESSAGE);
    expect(stuckRefunds()).toBe(1);
  });

  it('starting coins wait while a refund from the same wallet is unresolved', async () => {
    forcedClosedWorker();
    funder.nextError = new FundingError('no clear answer when broadcasting', true);
    await refundStep();
    addWorker(); // a new person due for starting coins
    await coinsStep();
    expect(funder.sends).toHaveLength(0);
  });
});
