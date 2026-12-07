// The small pieces under src/fiber and the ticker loop.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.FUNDING_PRIVATE_KEY = '';
  process.env.HUB_RPC_URL = 'http://127.0.0.1:1';
  process.env.HUB_PUBKEY = '';
});

import { resetDbForTests } from '../../src/db.ts';
import { makeHub, peerConnected, readyChannel } from '../../src/fiber/hub.ts';
import { checkInvoice, invoiceFacts } from '../../src/fiber/invoice.ts';
import { verifyHubPeers } from '../../src/fiber/peers.ts';
import { makeRpc, RpcError } from '../../src/fiber/rpc.ts';
import { checkSwap, lockAnswer, proofMatches, sameLockedAnswer, unlock } from '../../src/fiber/swap.ts';
import { createTicker } from '../../src/ticker.ts';
import { FakeFiber, newPubkey } from './helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
afterEach(() => vi.restoreAllMocks());

describe('rpc client', () => {
  const withFetch = (impl: (url: string, init: RequestInit) => Promise<Response>) => makeRpc('http://node', { timeoutMs: 50, fetchImpl: impl as typeof fetch });
  const failure = async (p: Promise<unknown>) => p.then(() => null, (e) => e as RpcError);

  it('sends JSON-RPC 2.0 and returns the result', async () => {
    let sent: Record<string, unknown> = {};
    const call = withFetch(async (_u, init) => {
      sent = JSON.parse(String(init.body));
      return Response.json({ jsonrpc: '2.0', id: sent.id, result: { ok: 1 } });
    });
    expect(await call('node_info')).toEqual({ ok: 1 });
    expect(sent).toMatchObject({ jsonrpc: '2.0', method: 'node_info', params: [] });
  });

  it('tells "the node said no" apart from "we do not know"', async () => {
    const no = await failure(withFetch(async () => Response.json({ error: { code: -32000, message: 'Payment session not found' } }))('get_payment'));
    expect(no).toMatchObject({ kind: 'rpc', answered: true, code: -32000, method: 'get_payment' });
    expect(no!.message).toBe('get_payment: Payment session not found');

    const slow = await failure(withFetch((_u, init) => new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason))))('send_payment'));
    expect(slow).toMatchObject({ kind: 'timeout', answered: false });
    const gone = await failure(withFetch(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); })('x'));
    expect(gone).toMatchObject({ kind: 'network', answered: false });
    const html = await failure(withFetch(async () => new Response('<html>', { status: 502 }))('x'));
    expect(html).toMatchObject({ kind: 'http', answered: false });
  });
});

describe('hub client', () => {
  it('sends the documented parameter shapes', async () => {
    const fiber = new FakeFiber();
    const hub = makeHub(fiber.rpc);
    const pk = newPubkey();
    await hub.openChannel({ pubkey: `0x${pk.toUpperCase()}`, fundingAmount: 25_000_000_000, isPublic: false });
    await hub.listChannels({ pubkey: pk });
    expect(fiber.callsTo('open_channel')[0]).toEqual({ pubkey: pk, funding_amount: '0x5d21dba00', public: false });
    expect(fiber.callsTo('list_channels')[0]).toEqual({ pubkey: pk });
  });

  it('knows both spellings of "ready" and compares wallet ids without 0x and case', () => {
    const fiber = new FakeFiber();
    const pk = newPubkey();
    expect(readyChannel([fiber.setChannel(pk, 'CHANNEL_READY')])).toBeDefined();
    expect(readyChannel([fiber.setChannel(pk, 'ChannelReady')])).toBeDefined();
    expect(readyChannel([fiber.setChannel(pk, 'AwaitingChannelReady')])).toBeUndefined();
    expect(peerConnected([{ pubkey: `0x${pk.toUpperCase()}`, address: '' }], pk)).toBe(true);
  });
});

describe('invoice facts', () => {
  // Shape copied from a real v0.10.1 node's answer.
  const real = {
    currency: 'Fibt',
    amount: '0x4c4b40',
    signature: 'abcd',
    data: {
      timestamp: '0x1a24f41604a',
      payment_hash: '0xAB' + '12'.repeat(31),
      attrs: [
        { description: 'Encrypted data payment tutorial' },
        { expiry_time: '0xe10' },
        { feature: ['TRAMPOLINE_ROUTING_OPTIONAL'] },
        { final_htlc_minimum_expiry_delta: '0x927c00' },
        { hash_algorithm: 'sha256' },
        { payee_public_key: '02846d5a6e843b376434eb5fb45f36d0656dbf5ad58cdcaf13257b657501cbc8f3' },
      ],
    },
  };
  it('reads a real invoice', () => {
    const f = invoiceFacts(real);
    expect(f).toMatchObject({ currency: 'Fibt', amount: 5_000_000n, hashAlgorithm: 'sha256', payee: '02846d5a6e843b376434eb5fb45f36d0656dbf5ad58cdcaf13257b657501cbc8f3', features: ['TRAMPOLINE_ROUTING_OPTIONAL'] });
    expect(f.paymentHash).toBe('0xab' + '12'.repeat(31));
    expect(f.expiresAt).toBe(0x1a24f41604a + 3600_000);
    const want = { amount: 5_000_000, paymentHash: real.data.payment_hash, payee: '0x02846D5A6E843B376434EB5FB45F36D0656DBF5AD58CDCAF13257B657501CBC8F3', nowMs: 0x1a24f41604a, minLifeMs: 30_000, needsRoutingHints: true };
    expect(checkInvoice(f, want)).toBeNull();
    expect(checkInvoice(f, { ...want, nowMs: want.nowMs + 3600_000 })).toBe('invoice_expired');
  });
});

describe('fair swap', () => {
  const payload = { taskId: 't1', answerId: 'a1', type: 'yes_no' as const, value: true };
  it('locks and unlocks; a wrong key or changed data does not open', () => {
    const l = lockAnswer(payload);
    expect(proofMatches(l.preimage, l.paymentHash)).toBe(true);
    expect(JSON.parse(unlock(l.preimage, l.iv, l.ciphertext))).toEqual(payload);
    expect(() => unlock('0x' + '00'.repeat(32), l.iv, l.ciphertext)).toThrow();
    expect(() => unlock(l.preimage, l.iv, l.ciphertext.slice(0, -2) + (l.ciphertext.endsWith('0') ? '1' : '0'))).toThrow();
    expect(proofMatches('0x' + '00'.repeat(32), l.paymentHash)).toBe(false);
    expect(proofMatches('0x00', l.paymentHash)).toBe(false);
    expect(checkSwap({ preimage: l.preimage, paymentHash: l.paymentHash, iv: l.iv, ciphertext: l.ciphertext }, payload)).toBeNull();
  });
  it('"exactly the payload": no missing, extra or changed field', () => {
    expect(sameLockedAnswer({ value: true, type: 'yes_no', answerId: 'a1', taskId: 't1' }, payload)).toBe(true); // key order is free
    expect(sameLockedAnswer({ ...payload, value: 1 }, payload)).toBe(false);
    expect(sameLockedAnswer({ ...payload, extra: 1 }, payload)).toBe(false);
    expect(sameLockedAnswer({ taskId: 't1', answerId: 'a1', type: 'yes_no' }, payload)).toBe(false);
    expect(sameLockedAnswer('true', payload)).toBe(false);
  });
});

describe('start-up peer check', () => {
  it('reports who is connected and tries to reconnect the others', async () => {
    resetDbForTests();
    const fiber = new FakeFiber();
    const on = newPubkey();
    const off = newPubkey();
    fiber.setChannel(on, 'ChannelReady');
    fiber.setChannel(off, 'ChannelReady');
    fiber.peers.add(on);
    const r = await verifyHubPeers(fiber.hub(), null);
    expect(r).toMatchObject({ channels: 2, connected: 1, offline: [off], reconnected: [] });
    expect(fiber.callsTo('connect_peer')).toEqual([{ pubkey: off }]);
  }, 10_000);
});

describe('ticker', () => {
  it('a step never overlaps itself, and a failing step neither stops itself nor the others', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let inside = 0;
    let maxInside = 0;
    let slowRuns = 0;
    let badRuns = 0;
    let goodRuns = 0;
    const t = createTicker([
      { name: 'slow', everyMs: 1, step: async () => { inside++; maxInside = Math.max(maxInside, inside); await sleep(30); inside--; slowRuns++; } },
      { name: 'bad', everyMs: 5, step: async () => { badRuns++; throw new Error('boom'); } },
      { name: 'good', everyMs: 5, step: async () => { goodRuns++; } },
    ]);
    t.start();
    t.start(); // a second start is ignored
    await sleep(200);
    t.stop();
    const after = [slowRuns, badRuns, goodRuns];
    await sleep(80);
    expect(maxInside).toBe(1);
    expect(slowRuns).toBeGreaterThanOrEqual(3);
    expect(badRuns).toBeGreaterThanOrEqual(5);
    expect(goodRuns).toBeGreaterThanOrEqual(5);
    expect([slowRuns - after[0] <= 1, badRuns, goodRuns]).toEqual([true, after[1], after[2]]); // stopped (a run already inside may finish)
  });

  it('lanes that need the hub wait for the start check; tickOnce runs every step even when one throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const order: string[] = [];
    let release = () => {};
    const t = createTicker(
      [
        { name: 'free', everyMs: 1000, step: async () => { order.push('free'); } },
        { name: 'hub', everyMs: 1000, afterBefore: true, step: async () => { order.push('hub'); throw new Error('x'); } },
      ],
      () => new Promise<void>((r) => { release = r; }),
    );
    t.start();
    await sleep(30);
    expect(order).toEqual(['free']);
    release();
    await sleep(30);
    expect(order).toEqual(['free', 'hub']);
    t.stop();
    await t.tickOnce();
    expect(order).toEqual(['free', 'hub', 'free', 'hub']);
  });
});
