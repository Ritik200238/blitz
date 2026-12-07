// State machines for starting coins and the pay line. No network: a fake funding wallet and a fake Fiber RPC.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // Tests must never reach the real wallet or the real hub, whatever engine/.env says.
  process.env.FUNDING_PRIVATE_KEY = '';
  process.env.HUB_RPC_URL = 'http://127.0.0.1:1';
  process.env.HUB_PUBKEY = '';
});

import { config } from '../../src/config.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { FundingError, lockScriptProblem, setFunderForTests } from '../../src/fiber/funding.ts';
import { setHubForTests } from '../../src/fiber/hub.ts';
import { coinsStep, payLineStep, resetOnboardingForTests } from '../../src/flows/onboarding.ts';
import { addPayment, addWorker, CKB, events, FakeFiber, FakeFunder, lockFor, payment, setWorker, worker } from './helpers.ts';

let funder: FakeFunder;
let fiber: FakeFiber;
const realCap = config.MAX_NEW_WORKERS_PER_DAY;

beforeEach(() => {
  resetDbForTests();
  resetOnboardingForTests();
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
      real(outputs, (tx) => {
        before(tx);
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

  it('a broadcast the chain never saw is sent again after the grace time', async () => {
    const a = addWorker();
    funder.nextError = new FundingError('timeout', true);
    await coinsStep();
    later(30_000);
    await coinsStep();
    expect(worker(a.id).coins_state).toBe('sending');
    later(40_000);
    await coinsStep();
    expect(worker(a.id).coins_state).toBe('sent');
    expect(events('coins.retry')).toHaveLength(1);
  });

  it('a rejected transaction is retried, and after 3 sends the coins are marked failed', async () => {
    const w = addWorker();
    for (let i = 0; i < 3; i++) {
      await coinsStep();
      expect(worker(w.id).coins_state).toBe('sent');
      funder.states.set(worker(w.id).coins_tx!, 'rejected');
      await coinsStep(); // sees the rejection; a retry is sent in the same pass
    }
    expect(worker(w.id).coins_state).toBe('failed');
    expect(funder.sends).toHaveLength(3);
    expect(events('coins.failed')).toHaveLength(1);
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
    const w = addWorker({ coins_state: 'confirmed', hub_connected: 1, last_seen_at: Date.now(), ...over });
    fiber.peers.add(w.pubkey);
    return w;
  };
  const seen = () => setWorker; // keeps the import used when a test needs it
  void seen;
  const keepOnline = (id: string) => setWorker(id, { last_seen_at: Date.now() });

  it('opens only when coins are confirmed, the page is online and the hub sees the wallet', async () => {
    const noCoins = online({ coins_state: 'sent' });
    const pageOff = online({ hub_connected: 0 });
    const stale = online({ last_seen_at: Date.now() - 60_000 });
    const notPeer = online();
    fiber.peers.delete(notPeer.pubkey);
    await payLineStep();
    expect(fiber.count('open_channel')).toBe(0);
    expect([noCoins, pageOff, stale, notPeer].map((w) => worker(w.id).channel_state)).toEqual(['none', 'none', 'none', 'none']);

    fiber.peers.add(notPeer.pubkey);
    await payLineStep();
    expect(fiber.callsTo('open_channel')).toEqual([{ pubkey: notPeer.pubkey, funding_amount: '0x' + BigInt(config.WORKER_CHANNEL_CKB * CKB).toString(16), public: false }]);
    expect(worker(notPeer.id)).toMatchObject({ channel_state: 'opening', channel_attempts: 1 });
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
