// Invoices, paying from the hub, sync. Through the real routes, with a fake Fiber RPC behind the real typed client.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.FUNDING_PRIVATE_KEY = '';
  process.env.HUB_RPC_URL = 'http://127.0.0.1:1';
  process.env.HUB_PUBKEY = '';
});

import type { InvoiceRes, SyncRes } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { setHubForTests } from '../../src/fiber/hub.ts';
import { RpcError } from '../../src/fiber/rpc.ts';
import { lockAnswer, proofMatches } from '../../src/fiber/swap.ts';
import { SWAP_BLOCK_REASON } from '../../src/flows/after-paid.ts';
import { expireInvoices, paymentsStep, resetPayoutForTests, retryFailedPayment, reviveFailed } from '../../src/flows/payout.ts';
import { publicRoutes } from '../../src/routes/public.ts';
import { addPayment, addReadyWorker, CKB, events, FakeFiber, moneyApp, newPubkey, payment, post, walletOffer, worker } from './helpers.ts';

let fiber: FakeFiber;
const app = moneyApp();
type Err = { error: string; message: string };

beforeEach(() => {
  resetDbForTests();
  resetPayoutForTests();
  fiber = new FakeFiber();
  setHubForTests(fiber.hub());
});
afterEach(() => {
  vi.useRealTimers();
  setHubForTests(null);
});

describe('POST /api/worker/invoices, our own tasks', () => {
  it('checks the invoice, pays at once and answers with the paid payment', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id, { type: 'choice', value: 1, amount: 4 * CKB });
    const offer = walletOffer(fiber, w, p);
    const res = await post<InvoiceRes>(app, 'invoices', w.token, offer.req);
    expect(res.status).toBe(200);
    expect(res.body.payment).toMatchObject({ id: p.paymentId, state: 'paid', amount: 4 * CKB, fee: 0, payer: 'server', paymentHash: offer.req.paymentHash, answer: 1 });
    expect(res.body.payment.payMs).toBeGreaterThanOrEqual(0);
    expect(res.body.payment.payMs).toBeLessThan(1000);
    const row = payment(p.paymentId);
    expect(row).toMatchObject({ state: 'paid', preimage: offer.secret, attempts: 1, error: null });
    expect(proofMatches(row.preimage!, row.payment_hash!)).toBe(true);
    expect(fiber.callsTo('send_payment')).toEqual([{ invoice: offer.req.invoice }]);
    expect(events().map((e) => e.type)).toEqual(['payment.invoiced', 'payment.paying', 'payment.paid']);
    expect(events('payment.flag')).toHaveLength(0);
    // The secret is in the payments table only.
    expect(events().some((e) => (e.data ?? '').includes(offer.secret.slice(2)))).toBe(false);
  });

  it('needs a session', async () => {
    const res = await post<Err>(app, 'invoices', null, {});
    expect(res.status).toBe(401);
  });

  it('refuses a body that is not an invoice request', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    const offer = walletOffer(fiber, w, p);
    for (const bad of [{}, { ...offer.req, iv: '0x00' }, { ...offer.req, paymentHash: 'abc' }, { ...offer.req, ciphertext: 'hello' }, { ...offer.req, lastHop: null }]) {
      expect((await post<Err>(app, 'invoices', w.token, bad)).status).toBe(400);
    }
    expect(payment(p.paymentId).state).toBe('awaiting_invoice');
  });

  it("someone else's payment and an unknown payment look the same: 404", async () => {
    const w = addReadyWorker(fiber);
    const other = addReadyWorker(fiber);
    const p = addPayment(other.id);
    const a = await post<Err>(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
    const b = await post<Err>(app, 'invoices', w.token, { ...walletOffer(fiber, w, p).req, paymentId: 'p_nope' });
    expect([a.status, a.body.error, b.status, b.body.error]).toEqual([404, 'no_such_payment', 404, 'no_such_payment']);
    expect(payment(p.paymentId).state).toBe('awaiting_invoice');
    expect(fiber.count('send_payment')).toBe(0);
  });

  it('wrong state: 409; the same invoice posted again changes nothing and pays nothing twice', async () => {
    const w = addReadyWorker(fiber);
    const queued = addPayment(w.id, { state: 'awaiting_channel' });
    expect((await post<Err>(app, 'invoices', w.token, walletOffer(fiber, w, queued).req)).body.error).toBe('wrong_state');

    const p = addPayment(w.id);
    const offer = walletOffer(fiber, w, p);
    await post(app, 'invoices', w.token, offer.req);
    const again = await post<InvoiceRes>(app, 'invoices', w.token, offer.req);
    expect(again.status).toBe(200);
    expect(again.body.payment.state).toBe('paid');
    const different = await post<Err>(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
    expect([different.status, different.body.error]).toEqual([409, 'wrong_state']);
    expect(fiber.count('send_payment')).toBe(1);
  });

  it('two requests for one payment at the same moment: one payment', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    const [a, b] = await Promise.all([post(app, 'invoices', w.token, walletOffer(fiber, w, p).req), post(app, 'invoices', w.token, walletOffer(fiber, w, p).req)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(fiber.count('send_payment')).toBe(1);
    expect(payment(p.paymentId).state).toBe('paid');
  });

  const refusals: [string, Parameters<typeof walletOffer>[3], string][] = [
    ['wrong amount', { amount: 3 * CKB + 1 }, 'invoice_amount'],
    ['no amount', { amount: null }, 'invoice_amount'],
    ['wrong payee', { payee: newPubkey() }, 'invoice_payee'],
    ['not sha256', { algorithm: 'ckb_hash' }, 'invoice_algorithm'],
    ['no algorithm named (Fiber default is ckb_hash)', { algorithm: null }, 'invoice_algorithm'],
    ['expired', { createdAt: Date.now() - 7200_000 }, 'invoice_expired'],
    ['runs out too soon', { expirySeconds: 10 }, 'invoice_expired'],
    ['real-money invoice', { currency: 'Fibb' }, 'invoice_currency'],
  ];
  for (const [name, over, code] of refusals) {
    it(`refuses an invoice: ${name}`, async () => {
      const w = addReadyWorker(fiber);
      const p = addPayment(w.id);
      const res = await post<Err>(app, 'invoices', w.token, walletOffer(fiber, w, p, over).req);
      expect([res.status, res.body.error]).toEqual([422, code]);
      expect(payment(p.paymentId)).toMatchObject({ state: 'awaiting_invoice', invoice: null, attempts: 0 });
      expect(fiber.count('send_payment')).toBe(0);
    });
  }

  it('refuses a hash that is not the invoice\'s, an unreadable invoice, a reused secret', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    const offer = walletOffer(fiber, w, p);
    const wrongHash = await post<Err>(app, 'invoices', w.token, { ...offer.req, paymentHash: lockAnswer({}).paymentHash });
    expect([wrongHash.status, wrongHash.body.error]).toEqual([422, 'invoice_hash']);
    const garbage = await post<Err>(app, 'invoices', w.token, { ...offer.req, invoice: 'fibt1garbage' });
    expect([garbage.status, garbage.body.error]).toEqual([422, 'bad_invoice']);

    await post(app, 'invoices', w.token, offer.req); // paid
    const p2 = addPayment(w.id);
    const reused = await post<Err>(app, 'invoices', w.token, { ...offer.req, paymentId: p2.paymentId });
    expect([reused.status, reused.body.error]).toEqual([409, 'invoice_reused']);
  });

  it('refuses when the pay line is not ready or the hint names another pay line or another server', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    const offer = walletOffer(fiber, w, p);
    const otherLine = await post<Err>(app, 'invoices', w.token, { ...offer.req, lastHop: { ...offer.req.lastHop, channel_outpoint: '0x' + '77'.repeat(36) } });
    expect(otherLine.body.error).toBe('bad_last_hop');
    const otherHub = await post<Err>(app, 'invoices', w.token, { ...offer.req, lastHop: { ...offer.req.lastHop, pubkey: '0x' + newPubkey() } });
    expect(otherHub.body.error).toBe('bad_last_hop');

    const notReady = addReadyWorker(fiber, { channel_state: 'opening' });
    const p2 = addPayment(notReady.id);
    const res = await post<Err>(app, 'invoices', notReady.token, walletOffer(fiber, notReady, p2).req);
    expect([res.status, res.body.error]).toEqual([409, 'pay_line_not_ready']);
  });

  it('wallet not connected to the hub: 503, nothing stored, no try used up', async () => {
    const w = addReadyWorker(fiber);
    fiber.peers.delete(w.pubkey);
    const p = addPayment(w.id);
    const res = await post<Err>(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
    expect([res.status, res.body.error]).toEqual([503, 'wallet_not_connected']);
    expect(payment(p.paymentId)).toMatchObject({ state: 'awaiting_invoice', invoice: null, attempts: 0 });
  });

  it('hub not reachable: 503 and the payment still waits for an invoice', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    fiber.down.add('parse_invoice');
    const res = await post<Err>(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
    expect([res.status, res.body.error]).toEqual([503, 'server_wallet_down']);
    expect(payment(p.paymentId).state).toBe('awaiting_invoice');
  });

  it('a failed payment asks for a new invoice, up to 3 tries, then it is failed', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    fiber.defaultScript = { end: 'Failed', failedError: 'no path found' };
    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = await post<InvoiceRes>(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
      expect(res.status).toBe(200);
      const row = payment(p.paymentId);
      expect(row.attempts).toBe(attempt);
      expect(row.error).toBe('no path found');
      if (attempt < 3) expect(row).toMatchObject({ state: 'awaiting_invoice', invoice: null, payment_hash: null, ciphertext: null });
      else expect(row.state).toBe('failed');
      expect(res.body.payment.state).toBe(attempt < 3 ? 'awaiting_invoice' : 'failed');
    }
    expect(events('payment.retry')).toHaveLength(2);
    expect(events('payment.failed')).toHaveLength(1);
    const dead = await post<Err>(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
    expect(dead.status).toBe(409);
  });

  it('after one failure the next invoice is paid', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    const first = walletOffer(fiber, w, p);
    fiber.scripts.set(first.req.paymentHash, { end: 'Failed' });
    await post(app, 'invoices', w.token, first.req);
    const res = await post<InvoiceRes>(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
    expect(res.body.payment.state).toBe('paid');
    expect(payment(p.paymentId).attempts).toBe(2);
  });

  it('the hub refusing send_payment counts as a failed try', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    const offer = walletOffer(fiber, w, p);
    fiber.scripts.set(offer.req.paymentHash, { end: 'Success', sendError: new RpcError('rpc', 'send_payment', 'Failed to build route', -32000) });
    await post(app, 'invoices', w.token, offer.req);
    expect(payment(p.paymentId)).toMatchObject({ state: 'awaiting_invoice', attempts: 1 });
    expect(payment(p.paymentId).error).toContain('Failed to build route');
  });

  it('no clear answer from the hub: stays "paying" (never re-invoiced), and the ticker finishes it', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    const offer = walletOffer(fiber, w, p);
    fiber.scripts.set(offer.req.paymentHash, { end: 'Success', sendError: new RpcError('timeout', 'send_payment', 'no answer after 15000 ms') });
    const res = await post<InvoiceRes>(app, 'invoices', w.token, offer.req);
    expect(res.body.payment.state).toBe('paying');
    expect((await post<SyncRes>(app, 'sync', w.token, { hubConnected: true, payLine: null, settled: [] })).body.invoiceRequests).toEqual([]);

    await paymentsStep();
    expect(payment(p.paymentId).state).toBe('paying'); // the request may still be watching: hands off for 5 s

    // The hub never got it ("Payment session not found"): the ticker sends it, once.
    fiber.scripts.set(offer.req.paymentHash, { end: 'Success', pollsBeforeEnd: 0, fee: 7 });
    getDb().prepare('UPDATE payments SET pay_started_at = pay_started_at - 6000 WHERE id = ?').run(p.paymentId);
    await paymentsStep();
    expect(payment(p.paymentId)).toMatchObject({ state: 'paid', fee: 7, preimage: offer.secret });
    expect(fiber.count('send_payment')).toBe(2); // the one that timed out + this one
    expect(events('payment.resent')).toHaveLength(1);
  });

  it('a payment the hub did get, found again after a restart: settled from what the hub says, never sent twice', async () => {
    const w = addReadyWorker(fiber);
    for (const end of ['Success', 'Failed'] as const) {
      const p = addPayment(w.id);
      const offer = walletOffer(fiber, w, p);
      fiber.scripts.set(offer.req.paymentHash, { end, pollsBeforeEnd: 0 });
      const before = fiber.count('send_payment');
      await fiber.hub().sendPayment(offer.req.invoice); // the hub has it...
      getDb() // ...and the engine died right after writing 'paying'
        .prepare("UPDATE payments SET state = 'paying', invoice = ?, payment_hash = ?, ciphertext = ?, iv = ?, attempts = 1, pay_started_at = ? WHERE id = ?")
        .run(offer.req.invoice, offer.req.paymentHash, offer.req.ciphertext, offer.req.iv, Date.now() - 60_000, p.paymentId);
      await paymentsStep();
      expect(payment(p.paymentId).state).toBe(end === 'Success' ? 'paid' : 'awaiting_invoice');
      expect(fiber.count('send_payment')).toBe(before + 1);
    }
  });

  it('a stored invoice that was never paid (the request died) is paid by the ticker', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    const offer = walletOffer(fiber, w, p);
    getDb()
      .prepare("UPDATE payments SET state = 'invoiced', invoice = ?, payment_hash = ?, ciphertext = ?, iv = ?, invoiced_at = ? WHERE id = ?")
      .run(offer.req.invoice, offer.req.paymentHash, offer.req.ciphertext, offer.req.iv, Date.now() - 10_000, p.paymentId);
    await paymentsStep();
    expect(payment(p.paymentId).state).toBe('paid');
  });

  it('still on its way when the request gives up: answered as "paying", not failed', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    const offer = walletOffer(fiber, w, p);
    fiber.scripts.set(offer.req.paymentHash, { end: 'never' });
    const { payFromHub, acceptInvoice } = await import('../../src/flows/payout.ts');
    const { worker } = await import('./helpers.ts');
    await acceptInvoice(worker(w.id), offer.req);
    await payFromHub(p.paymentId, 150);
    expect(payment(p.paymentId)).toMatchObject({ state: 'paying', attempts: 1 });
  });

  it('fraud flags: paid stays paid, the mismatch is logged', async () => {
    const w = addReadyWorker(fiber);
    // 1. the locked data is a different answer
    const p1 = addPayment(w.id, { value: true });
    await post(app, 'invoices', w.token, walletOffer(fiber, w, p1, { lockedPayload: { ...p1.payload, value: false } }).req);
    // 2. extra field smuggled into the locked data
    const p2 = addPayment(w.id);
    await post(app, 'invoices', w.token, walletOffer(fiber, w, p2, { lockedPayload: { ...p2.payload, note: 'pay me more' } }).req);
    // 3. the hub reports a secret that does not open the hash
    const p3 = addPayment(w.id);
    const o3 = walletOffer(fiber, w, p3);
    fiber.scripts.set(o3.req.paymentHash, { end: 'Success', preimage: '0x' + '42'.repeat(32) });
    await post(app, 'invoices', w.token, o3.req);
    // 4. garbage instead of locked data
    const p4 = addPayment(w.id);
    const o4 = walletOffer(fiber, w, p4);
    await post(app, 'invoices', w.token, { ...o4.req, ciphertext: '0x' + '00'.repeat(40) });
    // 5. no secret reported at all
    const p5 = addPayment(w.id);
    const o5 = walletOffer(fiber, w, p5);
    fiber.scripts.set(o5.req.paymentHash, { end: 'Success', preimage: null });
    await post(app, 'invoices', w.token, o5.req);

    expect([p1, p2, p3, p4, p5].map((p) => payment(p.paymentId).state)).toEqual(Array(5).fill('paid'));
    const flags = events('payment.flag');
    expect(flags.map((f) => [f.payment_id, JSON.parse(f.data!).problem])).toEqual([
      [p1.paymentId, 'wrong_answer'],
      [p2.paymentId, 'wrong_answer'],
      [p3.paymentId, 'proof_mismatch'],
      [p4.paymentId, 'cannot_unlock'],
      [p5.paymentId, 'no_proof'],
    ]);
    // Locking a different answer is the wallet's doing: no more tasks for it.
    expect(worker(w.id)).toMatchObject({ blocked: 1, blocked_reason: SWAP_BLOCK_REASON });
    expect(events('worker.blocked')).toHaveLength(1);
  });

  it("a missing or wrong secret from our own hub is flagged but does not block the worker", async () => {
    const w = addReadyWorker(fiber);
    const p1 = addPayment(w.id);
    const o1 = walletOffer(fiber, w, p1);
    fiber.scripts.set(o1.req.paymentHash, { end: 'Success', preimage: '0x' + '42'.repeat(32) });
    await post(app, 'invoices', w.token, o1.req);
    const p2 = addPayment(w.id);
    const o2 = walletOffer(fiber, w, p2);
    fiber.scripts.set(o2.req.paymentHash, { end: 'Success', preimage: null });
    await post(app, 'invoices', w.token, o2.req);
    expect(events('payment.flag')).toHaveLength(2);
    expect(worker(w.id).blocked).toBe(0);
  });

  it('a payment that failed 3 times starts over once the wallet is connected again, and our team can retry it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id);
    getDb().prepare("UPDATE payments SET state = 'failed', attempts = 3, error = 'no path found' WHERE id = ?").run(p.paymentId);
    getDb().prepare("INSERT INTO events (at, type, worker_id, payment_id) VALUES (?, 'payment.failed', ?, ?)").run(Date.now(), w.id, p.paymentId);

    expect(await reviveFailed()).toBe(0); // failed just now: not yet
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    fiber.peers.delete(w.pubkey);
    expect(await reviveFailed()).toBe(0); // wallet not connected
    fiber.peers.add(w.pubkey);
    expect(await reviveFailed()).toBe(1);
    expect(payment(p.paymentId)).toMatchObject({ state: 'awaiting_invoice', attempts: 0, error: null });
    expect(events('payment.revived')).toHaveLength(1);

    // and it is paid like any other
    const ok = await post<InvoiceRes>(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
    expect(ok.body.payment.state).toBe('paid');

    const q = addPayment(w.id);
    getDb().prepare("UPDATE payments SET state = 'failed', attempts = 3 WHERE id = ?").run(q.paymentId);
    expect(retryFailedPayment(q.paymentId)).toMatchObject({ state: 'awaiting_invoice', attempts: 0 });
    expect(() => retryFailedPayment(q.paymentId)).toThrow(/Only a failed payment/);
    const ai = addPayment(w.id, { payer: 'ai', state: 'failed' });
    expect(() => retryFailedPayment(ai.paymentId)).toThrow(/AI that asked pays/);
  });
});

describe('POST /api/worker/invoices, AI-paid tasks', () => {
  it('stores the offer and does not pay', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id, { payer: 'ai' });
    const offer = walletOffer(fiber, w, p);
    const res = await post<InvoiceRes>(app, 'invoices', w.token, offer.req);
    expect(res.body.payment).toMatchObject({ state: 'invoiced', payer: 'ai', paymentHash: offer.req.paymentHash });
    expect(payment(p.paymentId)).toMatchObject({ invoice: offer.req.invoice, ciphertext: offer.req.ciphertext, iv: offer.req.iv, preimage: null });
    expect(JSON.parse(payment(p.paymentId).last_hop!)).toEqual(offer.req.lastHop);
    expect(fiber.count('send_payment')).toBe(0);
  });

  it("the last hop's fee and expiry come from our server's own record of the pay line, not from the wallet", async () => {
    const w = addReadyWorker(fiber);
    fiber.channels.get(w.pubkey)![0].tlc_fee_proportional_millionths = '0x7d0';
    fiber.channels.get(w.pubkey)![0].tlc_expiry_delta = '0x5265c00';
    const p = addPayment(w.id, { payer: 'ai' });
    const offer = walletOffer(fiber, w, p);
    offer.req.lastHop = { ...offer.req.lastHop, fee_rate: '0x0', tlc_expiry_delta: '0x1' };
    expect((await post(app, 'invoices', w.token, offer.req)).status).toBe(200);
    expect(JSON.parse(payment(p.paymentId).last_hop!)).toEqual({ ...offer.req.lastHop, fee_rate: '0x7d0', tlc_expiry_delta: '0x5265c00' });
  });

  it('refuses when our server does not see that pay line as ready', async () => {
    const w = addReadyWorker(fiber);
    fiber.channels.get(w.pubkey)![0].state = { state_name: 'ShuttingDown' };
    const p = addPayment(w.id, { payer: 'ai' });
    const res = await post<Err>(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
    expect([res.status, res.body.error]).toEqual([409, 'pay_line_not_ready']);
    expect(payment(p.paymentId).state).toBe('awaiting_invoice');
  });

  it('works while the wallet is not connected to the hub yet, but needs an invoice that allows routing hints', async () => {
    const w = addReadyWorker(fiber);
    fiber.peers.delete(w.pubkey);
    const p = addPayment(w.id, { payer: 'ai' });
    const noHints = await post<Err>(app, 'invoices', w.token, walletOffer(fiber, w, p, { trampoline: false }).req);
    expect([noHints.status, noHints.body.error]).toEqual([422, 'invoice_no_hints']);
    expect((await post(app, 'invoices', w.token, walletOffer(fiber, w, p).req)).status).toBe(200);
  });
});

describe('POST /api/worker/sync', () => {
  const sync = (token: string, over: Record<string, unknown> = {}) => post<SyncRes>(app, 'sync', token, { hubConnected: true, payLine: null, settled: [], ...over });

  it('stores "online", returns the worker, open invoice requests, the 10 newest payments and paused', async () => {
    const w = addReadyWorker(fiber, { hub_connected: 0, last_seen_at: null });
    const other = addReadyWorker(fiber);
    addPayment(other.id);
    const ps = Array.from({ length: 12 }, (_, i) => addPayment(w.id, { state: i < 2 ? 'awaiting_invoice' : i === 2 ? 'awaiting_channel' : 'paid', createdAt: 1000 + i }));
    const res = await sync(w.token);
    expect(res.status).toBe(200);
    expect(res.body.worker).toMatchObject({ id: w.id, payLineState: 'ready', queuedPayments: 1 });
    expect(res.body.invoiceRequests).toEqual([
      { paymentId: ps[0].paymentId, amount: ps[0].amount, coin: 'ckb', payload: ps[0].payload },
      { paymentId: ps[1].paymentId, amount: ps[1].amount, coin: 'ckb', payload: ps[1].payload },
    ]);
    expect(res.body.recentPayments.map((p) => p.id)).toEqual(ps.slice(2).reverse().map((p) => p.paymentId));
    expect(res.body.paused).toBe(false);
    const row = getDb().prepare('SELECT hub_connected, last_seen_at FROM workers WHERE id = ?').get(w.id) as { hub_connected: number; last_seen_at: number };
    expect(row.hub_connected).toBe(1);
    expect(Date.now() - row.last_seen_at).toBeLessThan(2000);

    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    const off = await sync(w.token, { hubConnected: false });
    expect(off.body.paused).toBe(true);
    expect((getDb().prepare('SELECT hub_connected FROM workers WHERE id = ?').get(w.id) as { hub_connected: number }).hub_connected).toBe(0);
    expect(events('worker.online')).toHaveLength(1);
    expect(events('worker.offline')).toHaveLength(1);
  });

  it('refuses a bad body and a missing session', async () => {
    const w = addReadyWorker(fiber);
    expect((await post(app, 'sync', w.token, { hubConnected: 'yes' })).status).toBe(400);
    expect((await post(app, 'sync', null, { hubConnected: true, payLine: null, settled: [] })).status).toBe(401);
  });

  it("the wallet's settled report is only a hint: nothing becomes paid, no receipt opens, the offer is kept", async () => {
    const w = addReadyWorker(fiber);
    const other = addReadyWorker(fiber);
    const mine = addPayment(w.id, { payer: 'ai' });
    const theirs = addPayment(other.id, { payer: 'ai' });
    const offer = walletOffer(fiber, w, mine);
    const theirOffer = walletOffer(fiber, other, theirs);
    await post(app, 'invoices', w.token, offer.req);
    await post(app, 'invoices', other.token, theirOffer.req);
    // A server-paid payment that is still on its way must not be touched either.
    const serverPaid = addPayment(w.id);
    const so = walletOffer(fiber, w, serverPaid);
    fiber.scripts.set(so.req.paymentHash, { end: 'Success', sendError: new RpcError('timeout', 'send_payment', 'no answer') });
    await post(app, 'invoices', w.token, so.req);

    const settled = [offer.req.paymentHash.toUpperCase().replace('0X', '0x'), theirOffer.req.paymentHash, so.req.paymentHash];
    const res = await sync(w.token, { settled });
    await sync(w.token, { settled });
    expect(payment(mine.paymentId)).toMatchObject({ state: 'invoiced', paid_at: null, preimage: null });
    expect(payment(theirs.paymentId).state).toBe('invoiced');
    expect(payment(serverPaid.paymentId).state).toBe('paying');
    expect(res.body.recentPayments.find((p) => p.id === mine.paymentId)?.state).toBe('invoiced');
    expect(events('payment.paid')).toEqual([]);
    expect(events('payment.wallet_settled').map((e) => e.payment_id)).toEqual([mine.paymentId]);
    // The answer stays locked: no receipt for an AI payment the AI has not proved.
    const receipt = await publicRoutes.request(`/receipts/${mine.paymentId}`);
    expect(receipt.status).toBe(404);
  });

  it('an AI invoice the wallet saw settle is not recycled when it runs out, so the AI is never asked to pay twice', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id, { payer: 'ai' });
    const offer = walletOffer(fiber, w, p, { expirySeconds: 60 });
    await post(app, 'invoices', w.token, offer.req);
    await sync(w.token, { settled: [offer.req.paymentHash] });
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(await expireInvoices()).toBe(0);
    expect(payment(p.paymentId)).toMatchObject({ state: 'invoiced', payment_hash: offer.req.paymentHash });
  });

  it('an unpaid invoice past its expiry goes back to awaiting_invoice, and not before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id, { payer: 'ai' });
    await post(app, 'invoices', w.token, walletOffer(fiber, w, p, { expirySeconds: 3600 }).req);

    vi.setSystemTime(Date.now() + 3600_000 + 5_000); // expired, inside the 10 s grace
    expect((await sync(w.token)).body.invoiceRequests).toEqual([]);
    expect(payment(p.paymentId).state).toBe('invoiced');

    vi.setSystemTime(Date.now() + 6_000);
    const res = await sync(w.token);
    expect(payment(p.paymentId)).toMatchObject({ state: 'awaiting_invoice', invoice: null, payment_hash: null, ciphertext: null, last_hop: null });
    expect(res.body.invoiceRequests.map((r) => r.paymentId)).toEqual([p.paymentId]);
    expect(events('payment.expired')).toHaveLength(1);
    // A new invoice is accepted.
    expect((await post(app, 'invoices', w.token, walletOffer(fiber, w, p).req)).status).toBe(200);
  });

  it("an AI invoice that runs out after the AI's question closed is handed to our server, which then pays it", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    const w = addReadyWorker(fiber);
    const open = addPayment(w.id, { payer: 'ai' });
    const done = addPayment(w.id, { payer: 'ai' });
    await post(app, 'invoices', w.token, walletOffer(fiber, w, open, { expirySeconds: 60 }).req);
    await post(app, 'invoices', w.token, walletOffer(fiber, w, done, { expirySeconds: 60 }).req);
    getDb().prepare("UPDATE tasks SET state = 'expired' WHERE id = ?").run(done.taskId);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(await expireInvoices()).toBe(2);
    expect(payment(open.paymentId)).toMatchObject({ state: 'awaiting_invoice', payer: 'ai' }); // the AI may still pay a new one
    expect(payment(done.paymentId)).toMatchObject({ state: 'awaiting_invoice', payer: 'server', pay_started_at: null });
    expect(events('payment.covered').map((e) => e.payment_id)).toEqual([done.paymentId]);
    // The wallet's next invoice is paid by our server.
    expect((await post(app, 'invoices', w.token, walletOffer(fiber, w, done).req)).status).toBe(200);
    await vi.waitFor(() => expect(payment(done.paymentId).state).toBe('paid'));
  });

  it('expiry is read from the invoice itself after a restart, and an invoice with no expiry never runs out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    const w = addReadyWorker(fiber);
    const a = addPayment(w.id, { payer: 'ai' });
    const b = addPayment(w.id, { payer: 'ai' });
    await post(app, 'invoices', w.token, walletOffer(fiber, w, a, { expirySeconds: 60 }).req);
    await post(app, 'invoices', w.token, walletOffer(fiber, w, b, { expirySeconds: null }).req);
    resetPayoutForTests(); // the engine restarted: nothing remembered
    vi.setSystemTime(Date.now() + 24 * 3600_000);
    expect(await expireInvoices()).toBe(1);
    expect([payment(a.paymentId).state, payment(b.paymentId).state]).toEqual(['awaiting_invoice', 'invoiced']);
  });

  it('keeps working when the hub is down', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id, { payer: 'ai' });
    await post(app, 'invoices', w.token, walletOffer(fiber, w, p).req);
    resetPayoutForTests();
    fiber.down.add('parse_invoice');
    expect((await sync(w.token)).status).toBe(200);
  });
});
