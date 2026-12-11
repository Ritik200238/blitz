// State machines for starting coins and the pay line. No network: a fake funding wallet and a fake Fiber RPC.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // Tests must never reach the real wallet or the real hub, whatever engine/.env says.
  process.env.FUNDING_PRIVATE_KEY = '';
  process.env.HUB_RPC_URL = 'http://127.0.0.1:1';
  process.env.HUB_PUBKEY = '';
});

// What each address holds on the chain; a fresh pay line after a close waits for the money to be back.
const onChain = vi.hoisted(() => ({ ckb: 250, committed: new Set<string>() }));
vi.mock('../../src/fiber/chain-balance.ts', () => ({
  onChainBalance: async (address: string) => ({ address, shannons: onChain.ckb * 1e8, blockNumber: 1, coin: 'ckb', coinUnits: null }),
  plainCkbShannons: async () => onChain.ckb * 1e8,
  // Is this funding transaction in a block? Tests add its hash to onChain.committed.
  txCommitted: async (hash: string) => onChain.committed.has(hash),
}));

import { config } from '../../src/config.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { FundingError, lockScriptProblem, setFunderForTests } from '../../src/fiber/funding.ts';
import { setHubForTests } from '../../src/fiber/hub.ts';
import { noteSync, resetPresenceForTests } from '../../src/accounts/presence.ts';
import { coinsStep, payLineAhead, payLineStep, FORCED_CLOSE_MESSAGE, PAY_LINE_REOPENING_MESSAGE, resetOnboardingForTests } from '../../src/flows/onboarding.ts';
import { sha256Hex } from '../../src/util.ts';
import { addPayment, addWorker, CKB, events, FakeFiber, FakeFunder, lockFor, payment, setWorker, worker } from './helpers.ts';

let funder: FakeFunder;
let fiber: FakeFiber;
const realCap = config.MAX_NEW_WORKERS_PER_DAY;

beforeEach(() => {
  resetDbForTests();
  resetOnboardingForTests();
  resetPresenceForTests();
  onChain.ckb = 250;
  onChain.committed.clear();
  funder = new FakeFunder();
  fiber = new FakeFiber();
  setFunderForTests(funder);
  setHubForTests(fiber.hub());
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  config.MAX_NEW_WORKERS_PER_DAY = realCap;
  setFunderForTests(null);
  setHubForTests(null);
});
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe('starting coins', () => {
  it('passed worker: none -> sent -> confirmed, with the amount from the settings', async () => {
    const w = addWorker();
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('sent');
    expect(worker(w.id).coins_tx).toBe(funder.sends[0].txHash);
    expect(funder.sends[0].outputs).toEqual([{ lock: JSON.parse(worker(w.id).lock_script), shannons: config.START_COINS_CKB * CKB }]);
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('sent'); // still pending on-chain
    funder.commit(funder.sends[0].txHash);
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('confirmed');
    expect(funder.sends).toHaveLength(1);
    expect(events().map((e) => e.type)).toEqual(['coins.sent', 'coins.confirmed']);
  });

  it('leaves workers alone who did not pass, or are blocked', async () => {
    const a = addWorker({ test_state: 'none' });
    const b = addWorker({ test_state: 'failed' });
    const c = addWorker({ blocked: 1 });
    await coinsStep();
    expect([a, b, c].map((w) => worker(w.id).coins_state)).toEqual(['none', 'none', 'none']);
    expect(funder.sends).toHaveLength(0);
  });

  it('a judge is set up while still taking the test; a judge who failed it is left alone', async () => {
    const taking = addWorker({ test_state: 'none', judge_code: 'J1' });
    const failed = addWorker({ test_state: 'failed', judge_code: 'J1' });
    await coinsStep();
    expect([taking, failed].map((w) => worker(w.id).coins_state)).toEqual(['sent', 'none']);
  });

  it('several workers at the same moment are paid by ONE transaction', async () => {
    const ws = [addWorker(), addWorker(), addWorker()];
    await coinsStep();
    expect(funder.sends).toHaveLength(1);
    expect(funder.sends[0].outputs).toHaveLength(3);
    expect(new Set(ws.map((w) => worker(w.id).coins_tx)).size).toBe(1);
  });

  it('writes the transaction hash down before broadcasting', async () => {
    const w = addWorker();
    let seen: { state: string; tx: string | null } | null = null;
    const real = funder.sendCoins.bind(funder);
    funder.sendCoins = (outputs, before) =>
      real(outputs, (tx, signed) => {
        before(tx, signed);
        seen = { state: worker(w.id).coins_state, tx: worker(w.id).coins_tx };
      });
    await coinsStep();
    expect(seen).toEqual({ state: 'sending', tx: funder.sends[0].txHash });
  });

  it('same browser: the second wallet is denied, in the same pass and later', async () => {
    const a = addWorker({ device_id: 'd1' });
    const b = addWorker({ device_id: 'd1' });
    await coinsStep();
    expect(worker(a.id).coins_state).toBe('sent');
    expect(worker(b.id)).toMatchObject({ coins_state: 'denied', coins_denied_reason: 'device' });
    const c = addWorker({ device_id: 'd1' });
    await coinsStep();
    expect(worker(c.id)).toMatchObject({ coins_state: 'denied', coins_denied_reason: 'device' });
    expect(funder.sends[0].outputs).toHaveLength(1);
  });

  it('one judge code can only set up so many wallets in a day', async () => {
    const before = config.MAX_JUDGE_WORKERS_PER_DAY;
    config.MAX_JUDGE_WORKERS_PER_DAY = 1;
    const first = addWorker({ judge_code: 'LEAKED' });
    const second = addWorker({ judge_code: 'LEAKED' });
    const other = addWorker({ judge_code: 'J2' });
    await coinsStep();
    config.MAX_JUDGE_WORKERS_PER_DAY = before;
    expect([first, second, other].map((w) => worker(w.id).coins_state)).toEqual(['sent', 'denied', 'sent']);
  });

  it('daily cap: denied over the cap, judges skip it, and tomorrow there is room again', async () => {
    config.MAX_NEW_WORKERS_PER_DAY = 2;
    const a = addWorker();
    const b = addWorker();
    const c = addWorker();
    const judge = addWorker({ judge_code: 'J1' });
    await coinsStep();
    expect([a, b].map((w) => worker(w.id).coins_state)).toEqual(['sent', 'sent']);
    expect(worker(c.id)).toMatchObject({ coins_state: 'denied', coins_denied_reason: 'daily_cap' });
    expect(worker(judge.id).coins_state).toBe('sent');
    funder.commit(funder.sends[0].txHash);
    await coinsStep();
    expect(worker(c.id).coins_state).toBe('denied');
    later(24 * 3600_000);
    await coinsStep();
    expect(worker(c.id)).toMatchObject({ coins_state: 'sent', coins_denied_reason: null });
    expect(events('coins.denied')).toHaveLength(1); // not logged again on every pass
  });

  it('a send that could not be built frees the workers and waits before trying again', async () => {
    const w = addWorker();
    funder.nextError = new FundingError('could not build: Insufficient CKB', false);
    await coinsStep();
    expect(worker(w.id)).toMatchObject({ coins_state: 'none', coins_tx: null });
    await coinsStep();
    expect(funder.sends).toHaveLength(0); // backing off
    later(31_000);
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('sent');
  });

  it('a broadcast with no clear answer: nothing new is sent until the chain says what happened', async () => {
    const a = addWorker();
    funder.nextError = new FundingError('timeout', true);
    await coinsStep();
    const tx = funder.seenBeforeBroadcast[0];
    expect(worker(a.id)).toMatchObject({ coins_state: 'sending', coins_tx: tx });
    const b = addWorker();
    await coinsStep();
    expect(worker(b.id).coins_state).toBe('none');
    expect(funder.sends).toHaveLength(0);
    // The chain has it after all.
    funder.states.set(tx, 'pending');
    await coinsStep();
    expect(worker(a.id).coins_state).toBe('sent');
    expect(funder.adopted).toEqual([tx]);
    expect(worker(b.id).coins_state).toBe('sent');
  });

  it('a broadcast the chain never saw is sent again byte for byte, only after several "unknown" answers in a row', async () => {
    const a = addWorker();
    funder.nextError = new FundingError('timeout', true);
    await coinsStep();
    const tx = worker(a.id).coins_tx!;
    later(70_000);
    for (let i = 0; i < 4; i++) await coinsStep();
    expect(funder.rebroadcasts).toEqual([]); // 4 answers are not enough
    await coinsStep();
    expect(funder.rebroadcasts).toEqual([tx]);
    expect(funder.sends).toHaveLength(0); // never a new, different transaction
    expect(worker(a.id)).toMatchObject({ coins_state: 'sent', coins_tx: tx });
    expect(events('coins.resent')).toHaveLength(1);
  });

  it('a lost send is never replaced by a new transaction while it could still commit', async () => {
    const w = addWorker();
    await coinsStep();
    const tx = worker(w.id).coins_tx!;
    funder.states.delete(tx); // the chain node forgot it
    later(11 * 60_000);
    funder.rebroadcastResult = 'unclear';
    for (let i = 0; i < 10; i++) await coinsStep();
    expect(funder.sends).toHaveLength(1);
    expect(worker(w.id)).toMatchObject({ coins_state: 'sent', coins_tx: tx });
    // Only when the chain says its coins were spent elsewhere can it never commit: then a new send is safe.
    funder.rebroadcastResult = 'cannot_commit';
    await coinsStep();
    expect(funder.sends).toHaveLength(2);
    expect(worker(w.id).coins_tx).not.toBe(tx);
    expect(events('coins.retry')).toHaveLength(1);
  });

  it('a rejected transaction is sent again unchanged; a new one only when it cannot commit, and after 3 sends the coins are failed', async () => {
    const w = addWorker();
    await coinsStep();
    funder.states.set(worker(w.id).coins_tx!, 'rejected');
    await coinsStep();
    expect(funder.rebroadcasts).toHaveLength(1);
    expect(funder.sends).toHaveLength(1);
    expect(worker(w.id).coins_state).toBe('sent');

    funder.rebroadcastResult = 'cannot_commit';
    for (let i = 0; i < 3; i++) {
      funder.states.set(worker(w.id).coins_tx!, 'rejected');
      await coinsStep(); // sees the rejection; a new send follows in the same pass
    }
    expect(worker(w.id).coins_state).toBe('failed');
    expect(funder.sends).toHaveLength(3);
    expect(events('coins.failed')).toHaveLength(1);
  });

  it('a lost transaction sent by an engine that did not keep its bytes is never sent again', async () => {
    const tx = '0x' + 'dd'.repeat(32);
    const w = addWorker({ coins_state: 'sent', coins_tx: tx, coins_sent_at: Date.now() });
    funder.known.add(tx);
    later(11 * 60_000);
    for (let i = 0; i < 5; i++) await coinsStep();
    expect(funder.sends).toHaveLength(0);
    expect(worker(w.id).coins_state).toBe('failed');
  });

  it('the signed bytes are kept until the transaction is on-chain', async () => {
    const w = addWorker();
    await coinsStep();
    const tx = worker(w.id).coins_tx!;
    const kept = () => getDb().prepare('SELECT value FROM settings WHERE key = ?').get(`coins_signed:${tx}`);
    expect(kept()).toEqual({ value: `signed:${tx}` });
    funder.commit(tx);
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('confirmed');
    expect(kept()).toBeUndefined();
  });

  it('holds new sends while a transaction from an earlier run is unconfirmed', async () => {
    const old = addWorker({ coins_state: 'sent', coins_tx: '0x' + 'ee'.repeat(32), coins_sent_at: Date.now() });
    funder.states.set('0x' + 'ee'.repeat(32), 'pending'); // on the chain, but this process did not send it
    const w = addWorker();
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('none');
    funder.commit('0x' + 'ee'.repeat(32));
    await coinsStep();
    expect(worker(old.id).coins_state).toBe('confirmed');
    expect(worker(w.id).coins_state).toBe('sent');
  });

  it('chains: a second batch is sent while the first is unconfirmed, when this process sent the first', async () => {
    addWorker();
    await coinsStep();
    const b = addWorker();
    await coinsStep();
    expect(funder.sends).toHaveLength(2);
    expect(worker(b.id).coins_state).toBe('sent');
  });

  it('a wallet address that cannot be paid fails alone; the rest of the batch is sent', async () => {
    const bad = addWorker({ lock_script: JSON.stringify({ code_hash: '0x12', hash_type: 'type', args: '0x' }) });
    const good = addWorker();
    await coinsStep();
    expect(worker(bad.id).coins_state).toBe('failed');
    expect(worker(good.id).coins_state).toBe('sent');
  });

  it('paused or no funding key: nothing is sent, nobody is failed', async () => {
    const w = addWorker();
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('none');
    getDb().prepare("UPDATE settings SET value = '0' WHERE key = 'paused'").run();
    funder.hasKey = false;
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('none');
  });

  it('after a crash: "sending" with no hash goes back to none and is sent again', async () => {
    const w = addWorker({ coins_state: 'sending', coins_sent_at: Date.now() });
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('sent');
    expect(events('coins.reset')).toHaveLength(1);
  });

  it('a chain node that does not answer changes nothing', async () => {
    const w = addWorker();
    await coinsStep();
    funder.statusDown = true;
    await coinsStep();
    expect(worker(w.id).coins_state).toBe('sent');
  });

  it('lockScriptProblem', () => {
    expect(lockScriptProblem(lockFor(1))).toBeNull();
    expect(lockScriptProblem(null)).not.toBeNull();
    expect(lockScriptProblem({ ...lockFor(1), hash_type: 'weird' })).not.toBeNull();
    expect(lockScriptProblem({ ...lockFor(1), args: '0x' + 'ab'.repeat(200) })).not.toBeNull();
  });
});

describe('pay line', () => {
  const online = (over = {}) => {
    const w = addWorker({ coins_state: 'confirmed', hub_connected: 1, ...over });
    fiber.peers.add(w.pubkey);
    noteSync(w.id);
    return w;
  };
  const keepOnline = (id: string) => noteSync(id);

  it('opens only when coins are confirmed, the page is online and the hub sees the wallet', async () => {
    const noCoins = online({ coins_state: 'sent' });
    const pageOff = online({ hub_connected: 0 });
    const stale = online();
    noteSync(stale.id, Date.now() - 60_000); // its page last synced a minute ago
    const notPeer = online();
    fiber.peers.delete(notPeer.pubkey);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(0);
    expect([noCoins, pageOff, stale, notPeer].map((w) => worker(w.id).channel_state)).toEqual(['none', 'none', 'none', 'none']);

    fiber.peers.add(notPeer.pubkey);
    await payLineStep();
    expect(fiber.callsTo('open_channel')).toEqual([{ pubkey: notPeer.pubkey, funding_amount: '0x' + BigInt(config.WORKER_CHANNEL_CKB * CKB).toString(16), public: false, tlc_fee_proportional_millionths: '0x0' }]);
    expect(worker(notPeer.id)).toMatchObject({ channel_state: 'opening', channel_attempts: 1 });
  });

  it('the next opening starts once the first funding transaction is in a block, a moment after, not before', async () => {
    const a = online();
    const b = online();
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(1);
    fiber.setChannel(a.pubkey, 'AWAITING_CHANNEL_READY'); // the funding transaction is built and sent, not yet in a block
    keepOnline(b.id);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(1);
    expect(worker(b.id).channel_state).toBe('none');

    onChain.committed.add('0x' + sha256Hex(`fund:${a.pubkey}`)); // now it is in a block
    keepOnline(b.id);
    await payLineStep(); // seen, but the chain node's index gets a moment to catch up
    expect(fiber.count('open_channel')).toBe(1);
    expect(events('payline.funded')).toHaveLength(1);

    later(5_000);
    keepOnline(b.id);
    await payLineStep();
    expect(worker(a.id).channel_state).toBe('opening'); // the first is still not ready: it keeps its own place
    expect(worker(b.id).channel_state).toBe('opening');
    expect(fiber.count('open_channel')).toBe(2);
  });

  it('says how many people are ahead of each one waiting for a pay line', async () => {
    const a = online();
    const b = online();
    const c = online();
    expect(payLineAhead(worker(b.id))).toBe(1); // a is first in line and not yet opening
    await payLineStep(); // a starts opening
    expect(payLineAhead(worker(a.id))).toBeNull(); // it already has its turn
    expect(payLineAhead(worker(b.id))).toBe(1);
    expect(payLineAhead(worker(c.id))).toBe(2);
    setWorker(b.id, { coins_state: 'none' });
    expect(payLineAhead(worker(b.id))).toBeNull(); // not waiting for a turn yet
  });

  it('one at a time: the second worker waits until the first is ready', async () => {
    const a = online();
    const b = online();
    await payLineStep();
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(1);
    expect(worker(b.id).channel_state).toBe('none');
    fiber.setChannel(a.pubkey, 'CHANNEL_READY'); // browser spelling
    keepOnline(b.id);
    await payLineStep();
    expect(worker(a.id).channel_state).toBe('ready');
    expect(worker(b.id).channel_state).toBe('opening');
    expect(fiber.count('open_channel')).toBe(2);
  });

  it('someone who closed their page does not hold the next person up', async () => {
    const gone = online();
    const next = online();
    await payLineStep();
    expect(worker(gone.id).channel_state).toBe('opening');
    // A minute ago the opening started, and the page has not synced since.
    getDb().prepare('UPDATE workers SET channel_opened_at = ? WHERE id = ?').run(Date.now() - 60_000, gone.id);
    noteSync(gone.id, Date.now() - 60_000);
    keepOnline(next.id);
    await payLineStep();
    expect(worker(next.id).channel_state).toBe('opening');
  });

  it('ready: stores id, outpoint and time, and releases only that worker\'s queued pay', async () => {
    const a = online();
    const other = online({ channel_state: 'failed', channel_attempts: 20 });
    const p1 = addPayment(a.id, { state: 'awaiting_channel' });
    const p2 = addPayment(a.id, { state: 'awaiting_channel' });
    const px = addPayment(other.id, { state: 'awaiting_channel' });
    await payLineStep();
    const ch = fiber.setChannel(a.pubkey, 'ChannelReady');
    later(50_000);
    await payLineStep();
    expect(worker(a.id)).toMatchObject({ channel_state: 'ready', channel_id: ch.channel_id, channel_outpoint: ch.channel_outpoint, channel_ready_at: Date.now(), channel_error: null });
    expect([p1, p2, px].map((p) => payment(p.paymentId).state)).toEqual(['awaiting_invoice', 'awaiting_invoice', 'awaiting_channel']);
    expect(JSON.parse(events('payline.ready')[0].data!)).toMatchObject({ seconds: 50, releasedPayments: 2 });
    expect(events('payment.released')).toHaveLength(2);
  });

  it('a payment queued after the pay line was already ready is released on the next pass', async () => {
    const a = online({ channel_state: 'ready' });
    const p = addPayment(a.id, { state: 'awaiting_channel' });
    await payLineStep();
    expect(payment(p.paymentId).state).toBe('awaiting_invoice');
  });

  it('the first tries can fail: retried, 5th try works', async () => {
    const a = online();
    fiber.openErrors = Array(4).fill("Peer's feature not found, waiting for peer to send Init message");
    for (let i = 0; i < 4; i++) {
      await payLineStep();
      expect(worker(a.id)).toMatchObject({ channel_state: 'none', channel_attempts: i + 1 });
      await payLineStep(); // too soon: 2 s between tries
      expect(fiber.count('open_channel')).toBe(i + 1);
      later(2_000);
      keepOnline(a.id);
    }
    await payLineStep();
    expect(worker(a.id)).toMatchObject({ channel_state: 'opening', channel_attempts: 5, channel_error: null });
    expect(events('payline.retry')).toHaveLength(4);
  });

  it('5 failed tries -> failed with the error; a new round after the cool-down; 4 rounds at most', async () => {
    const a = online();
    fiber.openErrors = Array(40).fill('capacity not enough');
    for (let round = 1; round <= 4; round++) {
      for (let i = 0; i < 5; i++) {
        keepOnline(a.id);
        await payLineStep();
        later(2_000);
      }
      expect(worker(a.id)).toMatchObject({ channel_state: 'failed', channel_attempts: round * 5 });
      expect(worker(a.id).channel_error).toContain('capacity not enough');
      keepOnline(a.id);
      await payLineStep();
      expect(fiber.count('open_channel')).toBe(round * 5); // cooling down
      later(60_000);
    }
    keepOnline(a.id);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(20); // given up for good
  });

  it('an open the hub drops afterwards counts as a failed try and is retried', async () => {
    const a = online();
    fiber.onOpen = 'nothing';
    await payLineStep();
    expect(worker(a.id).channel_state).toBe('opening');
    later(5_000);
    await payLineStep();
    expect(worker(a.id).channel_state).toBe('opening'); // still inside the grace time
    later(11_000);
    keepOnline(a.id);
    fiber.onOpen = 'negotiating';
    await payLineStep(); // notices the drop
    expect(worker(a.id)).toMatchObject({ channel_state: 'none', channel_attempts: 1 });
    later(2_000);
    keepOnline(a.id);
    await payLineStep(); // next try, 2 s later
    expect(worker(a.id).channel_attempts).toBe(2);
    expect(worker(a.id).channel_state).toBe('opening');
    expect(events('payline.retry')).toHaveLength(1);
  });

  it('never opens a second pay line next to an existing one', async () => {
    const a = online();
    fiber.setChannel(a.pubkey, 'ChannelReady');
    const b = online();
    fiber.setChannel(b.pubkey, 'AwaitingChannelReady');
    await payLineStep();
    expect(worker(a.id).channel_state).toBe('ready');
    keepOnline(b.id);
    await payLineStep();
    expect(worker(b.id).channel_state).toBe('opening');
    expect(fiber.count('open_channel')).toBe(0);
  });

  it('a stuck opening stops blocking the others after 3 minutes and fails after 15', async () => {
    const a = online();
    const b = online();
    await payLineStep();
    later(3 * 60_000 + 1000);
    keepOnline(b.id);
    await payLineStep();
    expect(worker(b.id).channel_state).toBe('opening');
    later(13 * 60_000);
    await payLineStep();
    expect(worker(a.id).channel_state).toBe('failed');
    // ...and the half-open line is dropped on the hub, not left hanging there.
    expect(fiber.callsTo('abandon_channel').length).toBeGreaterThan(0);
  });

  it('gives up on a stuck opening even when the hub refuses to drop it', async () => {
    const a = online();
    await payLineStep();
    fiber.down.add('abandon_channel');
    later(16 * 60_000);
    await payLineStep();
    expect(worker(a.id).channel_state).toBe('failed');
  });

  it('paused: no new pay line, but one that is opening still becomes ready', async () => {
    const a = online();
    await payLineStep();
    const b = online();
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    fiber.setChannel(a.pubkey, 'ChannelReady');
    await payLineStep();
    expect(worker(a.id).channel_state).toBe('ready');
    expect(worker(b.id).channel_state).toBe('none');
  });
});

describe('openings that go wrong for reasons that are not the person', () => {
  const waiting = (n: string) => addWorker({ pubkey: '02' + n.repeat(32), test_state: 'passed', coins_state: 'confirmed', hub_connected: 1 });

  it('our own token coins being busy does not use up a try', async () => {
    const w = waiting('a1');
    fiber.peers.add(w.pubkey);
    noteSync(w.id);
    await payLineStep();
    expect(worker(w.id).channel_state).toBe('opening');
    Object.assign(fiber.channels.get(w.pubkey)![0], {
      failure_detail: 'Insufficient cells available for funding: can not find enough UDT owner cells for funding transaction',
    });
    later(16_000);
    noteSync(w.id);
    await payLineStep();
    expect(events('payline.retry')).toHaveLength(1);
    expect(events('payline.failed')).toHaveLength(0);
    expect(worker(w.id).channel_attempts).toBeLessThanOrEqual(1);
  });

  it('a half-open line of someone who left is dropped after 3 minutes, so it stops holding our coins', async () => {
    const w = waiting('b2');
    fiber.peers.add(w.pubkey);
    noteSync(w.id);
    await payLineStep();
    expect(worker(w.id).channel_state).toBe('opening');
    setWorker(w.id, { hub_connected: 0 });
    fiber.peers.delete(w.pubkey);
    later(3 * 60_000 + 1_000);
    await payLineStep();
    expect(fiber.count('abandon_channel')).toBe(1);
    expect(worker(w.id).channel_state).toBe('failed');
  });
});

describe('pay line closing (the worker cashed out)', () => {
  const readyWorker = () => {
    const pubkey = '03' + 'cd'.repeat(32);
    const ch = fiber.setChannel(pubkey, 'ChannelReady');
    return { w: addWorker({ pubkey, test_state: 'passed', coins_state: 'confirmed', channel_state: 'ready', channel_id: ch.channel_id, channel_outpoint: ch.channel_outpoint }), ch };
  };

  it('moves a ready pay line to closing, then closed, and records the closing transaction', async () => {
    const { w, ch } = readyWorker();
    await payLineStep();
    expect(worker(w.id).channel_state).toBe('ready');

    ch.state = { state_name: 'ShuttingDown' };
    await payLineStep();
    expect(worker(w.id).channel_state).toBe('closing');
    expect(events('payline.closing')).toHaveLength(1);

    ch.state = { state_name: 'Closed' };
    ch.shutdown_transaction_hash = '0x' + 'ab'.repeat(32);
    await payLineStep();
    expect(worker(w.id).channel_state).toBe('closed');
    expect(JSON.parse(events('payline.closed')[0].data!)).toMatchObject({ closeTx: '0x' + 'ab'.repeat(32) });
    await payLineStep();
    expect(events('payline.closed')).toHaveLength(1);
    // One question to our server covers every worker, and it includes closed pay lines.
    expect(fiber.callsTo('list_channels').some((c) => c.include_closed === true && c.pubkey === undefined)).toBe(true);
  });

  it("our server's unpaid pay waits in line again; AI pay the AI never saw is taken over, one it saw is given up", async () => {
    const { w, ch } = readyWorker();
    const own = addPayment(w.id, { state: 'awaiting_invoice' });
    const ai = addPayment(w.id, { payer: 'ai', state: 'invoiced' });
    const unseen = addPayment(w.id, { payer: 'ai', state: 'invoiced' });
    getDb().prepare('UPDATE payments SET pay_started_at = ? WHERE id = ?').run(Date.now(), ai.paymentId);
    const paid = addPayment(w.id, { state: 'paid' });
    ch.state = { state_name: 'ShuttingDown' };
    await payLineStep();
    expect(payment(own.paymentId).state).toBe('awaiting_channel');
    expect(payment(ai.paymentId)).toMatchObject({ state: 'failed', error: 'the pay line closed' });
    expect(payment(unseen.paymentId)).toMatchObject({ payer: 'server', state: 'awaiting_channel' });
    expect(events('payment.covered').map((e) => e.payment_id)).toEqual([unseen.paymentId]);
    expect(payment(paid.paymentId).state).toBe('paid');
    // Queued pay is not released while the pay line is closing.
    await payLineStep();
    expect(payment(own.paymentId).state).toBe('awaiting_channel');
  });

  it('a forced close says at once that the money does not come straight back; an agreed close does not', async () => {
    const { w, ch } = readyWorker();
    ch.state = { state_name: 'ShuttingDown', state_flags: 'WAITING_COMMITMENT_CONFIRMATION' };
    await payLineStep();
    expect(worker(w.id)).toMatchObject({ channel_state: 'closing', channel_error: FORCED_CLOSE_MESSAGE });
    ch.state = { state_name: 'Closed', state_flags: 'UNCOOPERATIVE_LOCAL|WAITING_ONCHAIN_SETTLEMENT' };
    await payLineStep();
    expect(worker(w.id)).toMatchObject({ channel_state: 'closed', channel_error: FORCED_CLOSE_MESSAGE });

    getDb().prepare("UPDATE workers SET channel_state = 'ready', channel_error = NULL WHERE id = ?").run(w.id);
    ch.state = { state_name: 'Closed', state_flags: 'COOPERATIVE' };
    await payLineStep();
    expect(worker(w.id)).toMatchObject({ channel_state: 'closed', channel_error: PAY_LINE_REOPENING_MESSAGE });
  });

  it('after a forced close no new pay line is tried while the money is not on the address, and it still says why', async () => {
    const { w, ch } = readyWorker();
    setWorker(w.id, { hub_connected: 1 });
    fiber.peers.add(w.pubkey);
    ch.state = { state_name: 'Closed', state_flags: 'UNCOOPERATIVE_LOCAL|WAITING_ONCHAIN_SETTLEMENT' };
    await payLineStep();
    onChain.ckb = 65; // what a wallet has left: the rest went to the safety watcher
    later(5 * 3_600_000);
    noteSync(w.id);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(0);
    expect(worker(w.id)).toMatchObject({ channel_state: 'closed', channel_error: FORCED_CLOSE_MESSAGE });
  });

  it('a pay line our server does not list at all is left alone', async () => {
    const { w } = readyWorker();
    fiber.channels.clear();
    await payLineStep();
    expect(worker(w.id).channel_state).toBe('ready');
  });

  /** A ready worker whose pay line has just closed, page open, with our server's pay still owed. */
  const closedWithPayOwed = async () => {
    const { w, ch } = readyWorker();
    setWorker(w.id, { hub_connected: 1, channel_attempts: 3 });
    fiber.peers.add(w.pubkey);
    noteSync(w.id);
    const owed = addPayment(w.id, { state: 'invoiced' });
    ch.state = { state_name: 'Closed' };
    await payLineStep();
    expect(worker(w.id)).toMatchObject({ channel_state: 'closed', channel_error: PAY_LINE_REOPENING_MESSAGE });
    return { w, owed };
  };

  it('a closed pay line gets a new one after a short wait, and the pay owed goes out over it', async () => {
    const { w, owed } = await closedWithPayOwed();
    later(60_000);
    noteSync(w.id);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(0); // the cash-out screen finishes first

    later(61_000);
    noteSync(w.id);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(1);
    expect(worker(w.id)).toMatchObject({ channel_state: 'opening', channel_attempts: 1, channel_error: null });
    expect(JSON.parse(events('payline.opening')[0].data!)).toMatchObject({ reopen: true });
    expect(payment(owed.paymentId).state).toBe('awaiting_channel');

    const fresh = fiber.setChannel(w.pubkey, 'ChannelReady', { channel_outpoint: '0x' + 'ef'.repeat(36) });
    await payLineStep();
    expect(worker(w.id)).toMatchObject({ channel_state: 'ready', channel_outpoint: fresh.channel_outpoint });
    expect(payment(owed.paymentId).state).toBe('awaiting_invoice');
  });

  it('a new pay line waits until the money is back on the address, and the message stays as the close set it', async () => {
    const { w } = await closedWithPayOwed();
    onChain.ckb = 40;
    later(121_000);
    noteSync(w.id);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(0);
    // This close was agreed: a slow chain answer must not turn its message into the forced-close one.
    expect(worker(w.id)).toMatchObject({ channel_state: 'closed', channel_error: PAY_LINE_REOPENING_MESSAGE });
    onChain.ckb = 150;
    noteSync(w.id);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(1);
  });

  it('no new pay line while the page is closed, or after 3 closes in one day', async () => {
    const { w } = await closedWithPayOwed();
    later(5 * 60_000);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(0); // page not open

    for (let i = 0; i < 2; i++) getDb().prepare("INSERT INTO events (at, type, worker_id) VALUES (?, 'payline.closed', ?)").run(Date.now() - 1_000_000, w.id);
    noteSync(w.id);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(0);

    later(24 * 3600_000); // a new day
    noteSync(w.id);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(1);
  });
});
