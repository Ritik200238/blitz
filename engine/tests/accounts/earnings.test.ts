// Earnings math, the payments list, config and public receipts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { config } from '../../src/config.ts';
import { COINS, UNITS_PER_COIN, type ConfigRes, type PaymentsRes, type ReceiptRes, type WorkerView } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { earningsFor, hourlyUsd, startOfDay } from '../../src/accounts/earnings.ts';
import { invoiceRequestFor, paymentView } from '../../src/accounts/views.ts';
import { checkSwap, lockAnswer } from '../../src/fiber/swap.ts';
import { addTask, answerRaw, auth, readyWorker, row, rows, start, type App, type TestWorker } from './helpers.ts';

// 2027-01-15 12:00:00 in India (06:30 UTC).
const NOON_IST = Date.UTC(2027, 0, 15, 6, 30, 0);
let app: App;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON_IST);
  resetDbForTests();
  app = buildApp();
});
afterEach(() => {
  vi.useRealTimers();
});

const me = async (w: TestWorker) => (await (await app.request('/api/worker/me', { headers: auth(w.token) })).json()) as WorkerView;

/** One answered task that took `durationMs`. Returns the payment id (state as created). */
async function doTask(w: TestWorker, opts: { price: number; durationMs: number; kind?: 'platform' | 'ai'; aiGuess?: number }): Promise<string> {
  const t = addTask({ kind: opts.kind ?? 'platform', type: 'number', price: opts.price, aiGuess: opts.aiGuess });
  await start(app, w, t);
  vi.setSystemTime(Date.now() + opts.durationMs);
  const res = await answerRaw(app, w, t, { value: 5 });
  if (res.status !== 200) throw new Error(await res.text());
  return row<{ id: string }>('SELECT id FROM payments WHERE task_id = ?', t).id;
}
/** What the money part does when a payment settles. */
function markPaid(paymentId: string, at: number, extra: { fee?: number; payMs?: number; hash?: string } = {}) {
  getDb()
    .prepare("UPDATE payments SET state = 'paid', paid_at = ?, fee = ?, pay_ms = ?, payment_hash = ?, preimage = 'secret-preimage' WHERE id = ?")
    .run(at, extra.fee ?? 0, extra.payMs ?? 400, extra.hash ?? '0xabc', paymentId);
}

describe('pure math', () => {
  it('startOfDay is midnight on the given clock, east or west of UTC', () => {
    const noonUtc = Date.UTC(2027, 0, 15, 12, 0, 0);
    expect(startOfDay(noonUtc)).toBe(Date.UTC(2027, 0, 15));
    expect(startOfDay(noonUtc, 330 * 60_000)).toBe(Date.UTC(2027, 0, 14, 18, 30)); // UTC+5:30
    expect(startOfDay(noonUtc, -300 * 60_000)).toBe(Date.UTC(2027, 0, 15, 5)); // UTC-5
    const midnight = startOfDay(noonUtc, 330 * 60_000);
    expect(startOfDay(midnight, 330 * 60_000)).toBe(midnight);
    expect(startOfDay(midnight - 1, 330 * 60_000)).toBe(midnight - 86_400_000);
  });

  it('hourlyUsd = earned CKB x rate / hours worked, to the cent', () => {
    // 3 CKB in 8 s at $0.01 per CKB: $0.03 / (8/3600 h) = $13.50 per hour
    expect(hourlyUsd(300_000_000, 8_000, 0.01)).toBe(13.5);
    // 12 CKB in 60 s: $0.12 * 60 = $7.20 per hour
    expect(hourlyUsd(1_200_000_000, 60_000, 0.01)).toBe(7.2);
    // 100 CKB in one hour at $0.02: $2.00
    expect(hourlyUsd(10_000_000_000, 3_600_000, 0.02)).toBe(2);
    expect(hourlyUsd(100_000_000, 7_000, 0.01)).toBe(5.14); // 5.142857... rounded
  });

  it('hourlyUsd is null when nothing was earned or no time was recorded', () => {
    expect(hourlyUsd(0, 8_000, 0.01)).toBeNull();
    expect(hourlyUsd(300_000_000, 0, 0.01)).toBeNull();
  });

  it('the dollar coin prices give at least the minimum hourly pay at the estimated task times', async () => {
    const { COINS, EST_SECONDS_BY_TYPE } = await import('../../src/contract.ts');
    for (const type of ['yes_no', 'choice', 'number'] as const) {
      expect(hourlyUsd(COINS.rusd.prices[type], EST_SECONDS_BY_TYPE[type] * 1000, COINS.rusd.usdPerCoin)!).toBeGreaterThanOrEqual(config.MINIMUM_HOURLY_USD);
    }
  });
});

describe('earnings in the worker view', () => {
  it('starts at zero, with the rate and the minimum from the settings', async () => {
    const w = await readyWorker(app);
    expect((await me(w)).earnings).toEqual({
      today: 0,
      total: 0,
      tasksPaid: 0,
      workMs: 0,
      hourlyUsd: null,
      hourlyAtDollarPricesUsd: null,
      usdPerCoin: config.USD_PER_CKB,
      minimumHourlyUsd: config.MINIMUM_HOURLY_USD,
    });
  });

  it('counts only settled payments: a passed answer that is not paid yet earns nothing', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const p = await doTask(w, { price: 500_000_000, durationMs: 10_000 });
    expect((await me(w)).earnings).toMatchObject({ today: 0, total: 0, tasksPaid: 0, workMs: 0, hourlyUsd: null });
    for (const state of ['invoiced', 'paying', 'failed']) {
      getDb().prepare('UPDATE payments SET state = ? WHERE id = ?').run(state, p);
      expect((await me(w)).earnings.total).toBe(0);
    }
    markPaid(p, Date.now());
    expect((await me(w)).earnings).toMatchObject({ today: 500_000_000, total: 500_000_000, tasksPaid: 1, workMs: 10_000 });
  });

  it('a tap in a fraction of a second counts as 5 seconds in the hourly figure', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    markPaid(await doTask(w, { price: 500_000_000, durationMs: 100 }), Date.now());
    const e = (await me(w)).earnings;
    expect(e.workMs).toBe(100); // the real time is still what is shown as time worked
    expect(e.hourlyUsd).toBe(hourlyUsd(500_000_000, 5_000, config.USD_PER_CKB));
  });

  it('total, today, tasks paid, time worked and hourly pay add up from the real durations', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const yesterday = NOON_IST - 86_400_000;

    // Paid yesterday: 5 CKB for 20 s of work.
    vi.setSystemTime(yesterday);
    const p1 = await doTask(w, { price: 500_000_000, durationMs: 20_000 });
    markPaid(p1, Date.now());

    // Paid today: 3 CKB for 8 s and 4 CKB for 12 s.
    vi.setSystemTime(NOON_IST);
    const p2 = await doTask(w, { price: 300_000_000, durationMs: 8_000 });
    markPaid(p2, Date.now());
    const p3 = await doTask(w, { price: 400_000_000, durationMs: 12_000 });
    markPaid(p3, Date.now());

    // Passed but still waiting for payment, and one that failed to pay: not counted.
    await doTask(w, { price: 900_000_000, durationMs: 50_000 });
    const p5 = await doTask(w, { price: 900_000_000, durationMs: 50_000 });
    getDb().prepare("UPDATE payments SET state = 'failed' WHERE id = ?").run(p5);

    const e = (await me(w)).earnings;
    expect(e.total).toBe(1_200_000_000);
    expect(e.today).toBe(700_000_000);
    expect(e.tasksPaid).toBe(3);
    expect(e.workMs).toBe(40_000);
    // 12 CKB at the CKB price, in 40 s
    expect(e.hourlyUsd).toBe(Math.round(((12 * config.USD_PER_CKB) / (40_000 / 3_600_000)) * 100) / 100);
    if (config.USD_PER_CKB === 0.0009) expect(e.hourlyUsd).toBe(0.97);

    // The numbers match the receipts: the sum of the paid payments in the list.
    const list = (await (await app.request('/api/worker/payments', { headers: auth(w.token) })).json()) as PaymentsRes;
    const paid = list.payments.filter((p) => p.state === 'paid');
    expect(paid.reduce((s, p) => s + p.amount, 0)).toBe(e.total);
    expect(paid).toHaveLength(e.tasksPaid);
  });

  it("\"today\" turns over at the person's own midnight, by when the payment settled", async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    getDb().prepare('UPDATE workers SET utc_offset_min = -300 WHERE id = ?').run(w.id);
    const midnight = startOfDay(NOON_IST, -300 * 60_000);
    vi.setSystemTime(midnight - 60_000);
    const before = await doTask(w, { price: 300_000_000, durationMs: 5_000 });
    markPaid(before, midnight - 1);
    const after = await doTask(w, { price: 400_000_000, durationMs: 5_000 });
    markPaid(after, midnight);
    vi.setSystemTime(NOON_IST);
    expect((await me(w)).earnings).toMatchObject({ today: 400_000_000, total: 700_000_000 });
    // The next day nothing is "today" any more, and the total is unchanged.
    expect(earningsFor(w.id, NOON_IST + 86_400_000)).toMatchObject({ today: 0, total: 700_000_000 });
  });

  it('one worker never sees another worker in their numbers', async () => {
    const [a, b] = [await readyWorker(app, { payLine: 'ready' }), await readyWorker(app, { payLine: 'ready' })];
    markPaid(await doTask(a, { price: 300_000_000, durationMs: 8_000 }), Date.now());
    expect((await me(b)).earnings).toMatchObject({ total: 0, tasksPaid: 0 });
    const list = (await (await app.request('/api/worker/payments', { headers: auth(b.token) })).json()) as PaymentsRes;
    expect(list.payments).toEqual([]);
  });

  it('queued payments are counted separately while the pay line is not ready', async () => {
    const w = await readyWorker(app, { payLine: 'opening' });
    await doTask(w, { price: 300_000_000, durationMs: 1000 });
    await doTask(w, { price: 500_000_000, durationMs: 1000 });
    const view = await me(w);
    expect([view.queuedPayments, view.queuedAmount]).toEqual([2, 800_000_000]);
    // The money part moves them on when the pay line is ready.
    getDb().prepare("UPDATE payments SET state = 'awaiting_invoice' WHERE worker_id = ?").run(w.id);
    expect((await me(w)).queuedPayments).toBe(0);
  });
});

describe('GET /api/worker/payments', () => {
  it('needs a session', async () => {
    expect((await app.request('/api/worker/payments')).status).toBe(401);
  });

  it('lists my payments newest first, in the contract shape, without secrets', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const p1 = await doTask(w, { price: 300_000_000, durationMs: 1000 });
    const p2 = await doTask(w, { price: 400_000_000, durationMs: 1000, kind: 'ai', aiGuess: 9 });
    const p3 = await doTask(w, { price: 500_000_000, durationMs: 1000 });
    markPaid(p2, Date.now(), { fee: 400_000, payMs: 350, hash: '0xfeed' });

    const res = await app.request('/api/worker/payments', { headers: auth(w.token) });
    const text = await res.text();
    const { payments } = JSON.parse(text) as PaymentsRes;
    expect(payments.map((p) => p.id)).toEqual([p3, p2, p1]);
    const taskId = row<{ task_id: string }>('SELECT task_id FROM payments WHERE id = ?', p2).task_id;
    expect(payments[1]).toEqual({
      id: p2,
      coin: 'ckb',
      taskId,
      question: expect.any(String),
      amount: 400_000_000,
      fee: 400_000,
      payer: 'ai',
      state: 'paid',
      paymentHash: '0xfeed',
      payMs: 350,
      createdAt: expect.any(Number),
      paidAt: expect.any(Number),
      aiGuess: 9,
      answer: 5,
      answerType: 'number',
      options: null,
      isDemoWorker: false,
      basis: 'answer',
      // 1 s of work: too short for a per-hour figure on one receipt.
      workMs: 1000,
      hourlyUsd: null,
      minimumHourlyUsd: 8,
      sure: null, // not a "buy until sure" question
    });
    expect(payments[0]).toMatchObject({ state: 'awaiting_invoice', fee: null, payMs: null, paidAt: null, paymentHash: null, aiGuess: null, payer: 'server' });
    expect(text).not.toContain('secret-preimage');
    // From 5 s of work up, a receipt carries the per-hour figure: 4 CKB in 10 s at $0.0009 per CKB is $1.30 an hour.
    const p4 = await doTask(w, { price: 400_000_000, durationMs: 10_000 });
    expect(paymentView(p4)).toMatchObject({ workMs: 10_000, hourlyUsd: 1.3, minimumHourlyUsd: 8 });
    expect(text).not.toMatch(/preimage|"invoice"|ciphertext|session|last_?hop/i);
  });
});

describe('views used by the other parts', () => {
  it('invoiceRequestFor only answers while the payment is awaiting_invoice', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const p = await doTask(w, { price: 300_000_000, durationMs: 1000 });
    const { answer_id, task_id } = row<{ answer_id: string; task_id: string }>('SELECT answer_id, task_id FROM payments WHERE id = ?', p);
    expect(invoiceRequestFor(p)).toEqual({ paymentId: p, amount: 300_000_000, coin: 'ckb', payload: { taskId: task_id, answerId: answer_id, type: 'number', value: 5 } });
    for (const state of ['awaiting_channel', 'invoiced', 'paying', 'paid', 'failed']) {
      getDb().prepare('UPDATE payments SET state = ? WHERE id = ?').run(state, p);
      expect(invoiceRequestFor(p)).toBeNull();
    }
    expect(invoiceRequestFor('p_nope')).toBeNull();
  });

  it('paymentView is null for an unknown id and marks demo workers', async () => {
    expect(paymentView('p_nope')).toBeNull();
    const w = await readyWorker(app, { payLine: 'ready' });
    const p = await doTask(w, { price: 300_000_000, durationMs: 1000 });
    expect(paymentView(p)!.isDemoWorker).toBe(false);
    getDb().prepare('UPDATE workers SET is_demo = 1 WHERE id = ?').run(w.id);
    expect(paymentView(p)!.isDemoWorker).toBe(true);
  });
});

describe('GET /api/receipts/:paymentId (public)', () => {
  it('shows a paid payment to anyone, with the worker wallet id and nothing secret', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const p = await doTask(w, { price: 400_000_000, durationMs: 9_000, kind: 'ai', aiGuess: 2 });
    markPaid(p, Date.now(), { fee: 400_000, payMs: 420, hash: '0xbeef' });
    const res = await app.request(`/api/receipts/${p}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as ReceiptRes;
    expect(body.workerPubkey).toBe(w.wallet.pubkey);
    expect(body.payment).toMatchObject({ id: p, amount: 400_000_000, fee: 400_000, payer: 'ai', state: 'paid', paymentHash: '0xbeef', payMs: 420, aiGuess: 2, answer: 5 });
    expect(Object.keys(body).sort()).toEqual(['payment', 'proof', 'workerPubkey']);
    // No invoice or locked answer stored for this payment, so there is nothing to prove with.
    expect(body.proof).toBeNull();
    expect(text).not.toContain('secret-preimage');
    expect(text).not.toContain(w.token);
    expect(text).not.toContain(w.wallet.address);
  });

  it('carries a proof that anyone can check: the preimage hashes to the payment hash and opens the shown answer', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const p = await doTask(w, { price: 400_000_000, durationMs: 9_000, kind: 'ai' });
    const row = getDb().prepare('SELECT task_id, answer_id FROM payments WHERE id = ?').get(p) as { task_id: string; answer_id: string };
    const lock = lockAnswer({ taskId: row.task_id, answerId: row.answer_id, type: 'number', value: 5 });
    getDb()
      .prepare("UPDATE payments SET state = 'paid', paid_at = ?, invoice = 'fibt1example', payment_hash = ?, preimage = ?, iv = ?, ciphertext = ? WHERE id = ?")
      .run(Date.now(), lock.paymentHash, lock.preimage, lock.iv, lock.ciphertext, p);
    const body = (await (await app.request(`/api/receipts/${p}`)).json()) as ReceiptRes;
    expect(body.proof).toEqual({ invoice: 'fibt1example', paymentHash: lock.paymentHash, preimage: lock.preimage, iv: lock.iv, ciphertext: lock.ciphertext });
    const want = { taskId: row.task_id, answerId: row.answer_id, type: 'number' as const, value: body.payment.answer as number };
    expect(checkSwap(body.proof!, want)).toBeNull();
  });

  it('404 for a payment that is not paid yet (in every earlier state), and for an unknown id', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const p = await doTask(w, { price: 400_000_000, durationMs: 9_000, kind: 'ai' });
    for (const state of ['awaiting_channel', 'awaiting_invoice', 'invoiced', 'paying', 'failed']) {
      getDb().prepare('UPDATE payments SET state = ? WHERE id = ?').run(state, p);
      const res = await app.request(`/api/receipts/${p}`);
      expect(res.status).toBe(404);
      // An unpaid AI answer must stay locked: the 404 says nothing about it.
      expect(await res.text()).not.toMatch(/"answer"|400000000/);
    }
    expect((await app.request('/api/receipts/p_nope')).status).toBe(404);
  });
});

describe('GET /api/config (public)', () => {
  const saved = { ...config };
  afterEach(() => Object.assign(config, saved));

  it('returns the wallet settings from the config, and never a key or password', async () => {
    Object.assign(config, {
      HUB_PUBKEY: '0x02' + 'AB'.repeat(32),
      HUB_WS_ADDR: '/ip4/127.0.0.1/tcp/8428/ws/p2p/QmHub',
      WATCH_DOOR_URL: 'ws://127.0.0.1:8439',
      FUNDING_PRIVATE_KEY: '0xvery-secret-key',
      ADMIN_PASSWORD: 'very-secret-password',
    });
    const res = await app.request('/api/config');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text) as ConfigRes).toEqual({
      network: 'testnet',
      hubPubkey: '02' + 'ab'.repeat(32),
      hubWsAddr: '/ip4/127.0.0.1/tcp/8428/ws/p2p/QmHub',
      watchDoorUrl: 'ws://127.0.0.1:8439',
      startCoinsCkb: config.START_COINS_CKB,
      payLineCoins: config.WORKER_CHANNEL_CKB,
      coin: 'ckb',
      usdPerCkb: config.USD_PER_CKB,
      paused: false,
      textTasks: false,
      draft: false,
    });
    expect(text).not.toContain('very-secret');
  });

  it('watchDoorUrl is null when not set, and paused follows the setting', async () => {
    Object.assign(config, { WATCH_DOOR_URL: '' });
    expect(((await (await app.request('/api/config')).json()) as ConfigRes).watchDoorUrl).toBeNull();
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    expect(((await (await app.request('/api/config')).json()) as ConfigRes).paused).toBe(true);
    getDb().prepare("UPDATE settings SET value = '0' WHERE key = 'paused'").run();
    expect(((await (await app.request('/api/config')).json()) as ConfigRes).paused).toBe(false);
    expect(rows('SELECT * FROM settings')).toHaveLength(1);
  });
});

describe('GET /api/receipts (the list totals)', () => {
  it('adds up only payments in the coin the site pays in: units of two coins do not add', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const inCkb = await doTask(w, { price: 300_000_000, durationMs: 4_000 });
    const inToken = await doTask(w, { price: 300_000_000, durationMs: 4_000 });
    markPaid(inCkb, Date.now(), { payMs: 100 });
    markPaid(inToken, Date.now(), { payMs: 100 });
    getDb().prepare(`UPDATE payments SET coin = 'cwbtc', amount = 300 WHERE id = ?`).run(inToken);
    const { totals } = (await (await app.request('/api/receipts')).json()) as { totals: { paid: number; amount: number } };
    expect(totals.paid).toBe(2);
    expect(totals.amount).toBe(300_000_000);
  });
});

describe('test points against dollar prices', () => {
  it('every test-point price stands for exactly the dollar price of the same task', () => {
    const { cwbtc, rusd } = COINS;
    for (const type of ['yes_no', 'choice', 'number'] as const) {
      expect((cwbtc.prices[type] / UNITS_PER_COIN) * cwbtc.asDollarsPerCoin!).toBeCloseTo(rusd.prices[type] / UNITS_PER_COIN, 10);
    }
  });
});
