// Prepaid AI keys (flows/prepaid.ts): ask with just a key, our hub pays the workers, the balance pays for it.
import { beforeEach, describe, expect, it } from 'vitest';
import { createPayment } from '../../src/accounts/pay.ts';
import { expireOverdueAsks } from '../../src/flows/ask.ts';
import { paymentView } from '../../src/accounts/views.ts';
import { UNITS_PER_COIN } from '../../src/contract.ts';
import { config } from '../../src/config.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { setHubForTests, type Hub, type InvoiceStatus } from '../../src/fiber/hub.ts';
import { grantBalance, prepaidBalance, setPrepaid, topupStep } from '../../src/flows/prepaid.ts';
import { createAskHuman } from '../../../ai/src/index.ts';
import { addAnswer, app, ask, call, CHOICE, events, newClient, paid, setTaskState, status, taskRow, YES, type Client } from './helpers.ts';

const Q = { question: 'Is this sentence natural English?', answerType: 'yes_no', maxPrice: YES };

function prepaidClient(coins = 0): Client {
  const c = newClient('Prepaid AI');
  setPrepaid(c.id, true);
  if (coins > 0) grantBalance(c.id, coins, null);
  return c;
}

/** The accounts part: an answer passes, and its payment row is made as the real code makes it. */
function pass(taskId: string, value: unknown): string {
  const a = addAnswer(taskId, value, 'passed');
  return createPayment({ answerId: a.answerId, workerId: a.workerId, taskId, taskKind: 'ai', price: taskRow(taskId).price }).paymentId;
}

/** A hub that makes invoices and reports their status from a table the test controls. */
function fakeHub(statuses: Map<string, InvoiceStatus>) {
  const made: { amount: number; udt: unknown }[] = [];
  let n = 0;
  const hub = {
    newInvoice: async (p: { amount: number | bigint; udtTypeScript?: unknown }) => {
      n += 1;
      const hash = `0x${n.toString(16).padStart(64, '0')}`;
      statuses.set(hash, 'Open');
      made.push({ amount: Number(p.amount), udt: p.udtTypeScript ?? null });
      return { invoice_address: `fibt${n}test`, invoice: { currency: 'Fibt', data: { timestamp: '0x0', payment_hash: hash, attrs: [] } } };
    },
    getInvoice: async (hash: string) => ({ invoice_address: 'x', status: statuses.get(hash) ?? 'Open' }),
  } as unknown as Hub;
  return { hub, made };
}

beforeEach(() => {
  resetDbForTests();
  setHubForTests(null);
});

describe('prepaid keys', () => {
  it('a question needs enough free balance, held for every worker it could pay', async () => {
    const c = prepaidClient();
    const refused = await ask(c, Q);
    expect(refused.status).toBe(402);
    expect(refused.json.error).toBe('balance_low');

    grantBalance(c.id, YES / UNITS_PER_COIN, 'test');
    const ok = await ask(c, Q);
    expect(ok.status).toBe(202);
    expect(ok.json.prepaid).toBe(true);
    expect(prepaidBalance(c.id)).toMatchObject({ balance: YES, held: YES, available: 0 });
    // A second question cannot use the same balance.
    expect((await ask(c, Q)).status).toBe(402);
  });

  it('a passed answer: our hub pays the worker, the balance is charged, the answer comes back directly', async () => {
    const c = prepaidClient(1);
    const { json } = await ask(c, Q);
    const taskId = json.taskId as string;
    expect((await status(c, taskId)).status).toBe(202);

    const paymentId = pass(taskId, true);
    const p = getDb().prepare('SELECT payer, amount FROM payments WHERE id = ?').get(paymentId);
    expect(p).toEqual({ payer: 'server', amount: YES });

    const done = await status(c, taskId);
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ status: 'settled', paid: YES, receipts: [paymentId], answers: [true], prepaid: true });
    expect(done.header).toBeNull(); // no 402, no invoice
    // The receipt says who paid: the AI's prepaid balance, through our hub (not "the AI went quiet").
    expect(paymentView(paymentId)?.basis).toBe('prepaid');
    expect(prepaidBalance(c.id)).toMatchObject({ balance: UNITS_PER_COIN - YES, held: 0, available: UNITS_PER_COIN - YES });
    // Asking again gives the same answer and charges nothing more.
    expect((await status(c, taskId)).json.paid).toBe(YES);
    expect(prepaidBalance(c.id).balance).toBe(UNITS_PER_COIN - YES);
  });

  it('three workers: every passed answer is charged once and all come back', async () => {
    const c = prepaidClient(2);
    const taskId = (await ask(c, { ...Q, workers: 3 })).json.taskId as string;
    expect(prepaidBalance(c.id).held).toBe(YES * 3); // may ask 5 if they disagree, but pays only the 3 that agree at most
    pass(taskId, true);
    pass(taskId, true);
    expect((await status(c, taskId)).status).toBe(202);
    pass(taskId, false);
    setTaskState(taskId, 'answered');
    const done = await status(c, taskId);
    expect(done.json).toMatchObject({ status: 'settled', paid: 3 * YES, answers: [true, true, false] });
    expect(prepaidBalance(c.id)).toMatchObject({ balance: 2 * UNITS_PER_COIN - 3 * YES, held: 0 });
  });

  it('the balance a question needs is the most its preview says it can cost', async () => {
    // A 3-person question may ask 5 people when they split (1-1-1, 2-1-1), but pays only the 3 that agree at most.
    const choice = { question: 'Which of these photos shows a ripe mango?', answerType: 'choice', options: ['A', 'B', 'C'], maxPrice: CHOICE };
    for (const [q, workers] of [[choice, 3], [Q, 3], [Q, 1]] as const) {
      const look = (await ask(newClient(), { ...q, workers, dryRun: true })).json as { maxCost: number };
      expect(look).toMatchObject({ maxCost: expect.any(Number) });
      const c = prepaidClient();
      grantBalance(c.id, look.maxCost / UNITS_PER_COIN - 1 / UNITS_PER_COIN, 'test');
      expect((await ask(c, { ...q, workers })).status).toBe(402);
      grantBalance(c.id, 1 / UNITS_PER_COIN, 'test');
      expect((await ask(c, { ...q, workers })).status).toBe(202);
      expect(prepaidBalance(c.id).held).toBe(look.maxCost);
    }
  });

  it('there is no proof step for a prepaid question', async () => {
    const c = prepaidClient(1);
    const taskId = (await ask(c, Q)).json.taskId as string;
    const res = await paid(c, taskId, [{ paymentHash: `0x${'a'.repeat(64)}`, preimage: `0x${'b'.repeat(64)}` }]);
    expect(res.status).toBe(409);
  });

  it('a question nobody answers in time ends and lets go of its hold', async () => {
    const c = prepaidClient(1);
    const taskId = (await ask(c, Q)).json.taskId as string;
    expect(prepaidBalance(c.id).held).toBe(YES);
    getDb().prepare('UPDATE tasks SET expires_at = 1 WHERE id = ?').run(taskId);
    expect((await status(c, taskId)).status).toBe(410);
    expect(prepaidBalance(c.id)).toMatchObject({ balance: UNITS_PER_COIN, held: 0 });
    // An answer that passes after the question closed: the worker is still paid (by our server), the AI is not charged.
    const late = pass(taskId, true);
    expect(getDb().prepare('SELECT payer FROM payments WHERE id = ?').get(late)).toEqual({ payer: 'server' });
    expect(prepaidBalance(c.id).balance).toBe(UNITS_PER_COIN);
    expect(paymentView(late)?.basis).toBe('ai_went_quiet');
  });

  it('charged answers are never lost when the time runs out before the AI looks (sweep or status)', async () => {
    const c = prepaidClient(1);
    // The sweep another AI's request runs: it must settle, not expire, a question with a charged answer.
    const t1 = (await ask(c, Q)).json.taskId as string;
    pass(t1, true);
    getDb().prepare('UPDATE tasks SET expires_at = 1 WHERE id = ?').run(t1);
    expireOverdueAsks();
    expect((getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(t1) as { state: string }).state).toBe('settled');
    expect((await status(c, t1)).json).toMatchObject({ status: 'settled', answers: [true], paid: YES });
    // Safety net: one already marked expired (by older code) still hands over what was charged.
    const t2 = (await ask(c, Q)).json.taskId as string;
    pass(t2, false);
    setTaskState(t2, 'expired');
    expect((await status(c, t2)).json).toMatchObject({ status: 'settled', answers: [false], paid: YES });
  });

  it('a key with its own node is not touched: the AI still pays each invoice', async () => {
    const own = newClient('Own node');
    const taskId = (await ask(own, Q)).json.taskId as string;
    const paymentId = pass(taskId, true);
    expect(getDb().prepare('SELECT payer FROM payments WHERE id = ?').get(paymentId)).toEqual({ payer: 'ai' });
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM prepaid_moves').get()).toEqual({ n: 0 });
    expect((await call('POST', '/prepaid/topup', own.headers, { amount: 1 })).status).toBe(409);
  });

  it('top-up: one hub invoice in the pay coin; paid -> credited once; expired -> never', async () => {
    const statuses = new Map<string, InvoiceStatus>();
    const { hub, made } = fakeHub(statuses);
    setHubForTests(hub);
    const c = prepaidClient();

    const bad = await call('POST', '/prepaid/topup', c.headers, { amount: -1 });
    expect(bad.status).toBe(422);

    const res = await call('POST', '/prepaid/topup', c.headers, { amount: 2 });
    expect(res.status).toBe(201);
    const { topup } = (await res.json()) as { topup: { id: string; paymentHash: string; amount: number; state: string } };
    expect(topup).toMatchObject({ amount: 2 * UNITS_PER_COIN, state: 'open' });
    expect(made).toEqual([{ amount: 2 * UNITS_PER_COIN, udt: null }]); // CKB in tests: no token script

    await topupStep();
    expect(prepaidBalance(c.id).balance).toBe(0);
    statuses.set(topup.paymentHash, 'Received');
    await topupStep();
    expect(prepaidBalance(c.id).balance).toBe(0);
    statuses.set(topup.paymentHash, 'Paid');
    await topupStep();
    await topupStep();
    expect(prepaidBalance(c.id).balance).toBe(2 * UNITS_PER_COIN);
    expect(events('prepaid.topped_up')).toHaveLength(1);

    const second = (await (await call('POST', '/prepaid/topup', c.headers, { amount: 1 })).json()) as { topup: { paymentHash: string } };
    statuses.set(second.topup.paymentHash, 'Expired');
    await topupStep();
    expect(prepaidBalance(c.id).balance).toBe(2 * UNITS_PER_COIN);

    const view = (await (await call('GET', '/prepaid', c.headers)).json()) as { prepaid: boolean; available: number; topups: { state: string }[] };
    expect(view.prepaid).toBe(true);
    expect(view.available).toBe(2 * UNITS_PER_COIN);
    expect(view.topups.map((t) => t.state)).toEqual(['expired', 'paid']);
  });

  it('the admin makes a prepaid key and adds test balance', async () => {
    const admin = { authorization: 'Bearer test-admin', 'content-type': 'application/json' };
    const { config } = await import('../../src/config.ts');
    config.ADMIN_PASSWORD = 'test-admin';
    const made = await call('POST', '/admin/ai-clients', admin, { name: 'Builder', prepaid: true });
    expect(made.status).toBe(201);
    const key = (await made.json()) as { id: string; apiKey: string; prepaid: boolean };
    expect(key.prepaid).toBe(true);
    const granted = await call('POST', `/admin/ai-clients/${key.id}/grant`, admin, { amount: 3 });
    expect(((await granted.json()) as { available: number }).available).toBe(3 * UNITS_PER_COIN);
    const res = await ask({ id: key.id, apiKey: key.apiKey, headers: { authorization: `Bearer ${key.apiKey}`, 'content-type': 'application/json' } }, Q);
    expect(res.status).toBe(202);
  });

  it('the real AI kit with just a key and no node: asks, gets the answer, the balance pays', async () => {
    const c = prepaidClient(1);
    const blitz = createAskHuman({
      engineUrl: 'http://blitz.test',
      apiKey: c.apiKey,
      limit: { maxPerPayment: UNITS_PER_COIN, maxPerWindow: UNITS_PER_COIN, windowSeconds: 3600 },
      fetch: ((url: string, init?: RequestInit) => app.request(url, init)) as typeof fetch,
    });
    expect(blitz.node).toBeNull();
    const steps: string[] = [];
    const asking = blitz.askHuman({ question: 'Is the sky blue?', answerType: 'yes_no', maxPrice: YES }, { pollMs: 5, onStep: (s) => steps.push(s.step) });
    // A person answers while the kit waits.
    let taskId: string | undefined;
    for (let i = 0; i < 200 && !taskId; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
      taskId = (getDb().prepare("SELECT id FROM tasks WHERE kind = 'ai'").get() as { id: string } | undefined)?.id;
    }
    pass(taskId!, false);
    const result = await asking;
    expect(result).toMatchObject({ ok: true, answer: false, paid: YES, votes: 1 });
    expect(steps).toContain('charged');
    expect(prepaidBalance(c.id).balance).toBe(UNITS_PER_COIN - YES);
    const st = await blitz.status();
    expect(st).toMatchObject({ payWith: 'prepaid', payLine: null, prepaid: { prepaid: true, available: UNITS_PER_COIN - YES } });
  });

  it('with a fee set, the kit reports the price and the fee apart, as the server charged them', async () => {
    config.feeMillionths = 50_000;
    try {
      const fee = Math.ceil((YES * 50_000) / 1_000_000);
      const c = prepaidClient(1);
      const blitz = createAskHuman({
        engineUrl: 'http://blitz.test',
        apiKey: c.apiKey,
        limit: { maxPerPayment: UNITS_PER_COIN, maxPerWindow: UNITS_PER_COIN, windowSeconds: 3600 },
        fetch: ((url: string, init?: RequestInit) => app.request(url, init)) as typeof fetch,
      });
      const asking = blitz.askHuman({ question: 'Is the sky blue?', answerType: 'yes_no', maxPrice: YES }, { pollMs: 5 });
      let taskId: string | undefined;
      for (let i = 0; i < 200 && !taskId; i += 1) {
        await new Promise((r) => setTimeout(r, 5));
        taskId = (getDb().prepare("SELECT id FROM tasks WHERE kind = 'ai'").get() as { id: string } | undefined)?.id;
      }
      pass(taskId!, true);
      expect(await asking).toMatchObject({ ok: true, answer: true, paid: YES, fee });
      expect(prepaidBalance(c.id).balance).toBe(UNITS_PER_COIN - YES - fee);
    } finally {
      config.feeMillionths = 0;
    }
  });

  it('the AI kit with no node and a key that needs one: refuses before anyone works', async () => {
    const own = newClient('Own node');
    const blitz = createAskHuman({
      engineUrl: 'http://blitz.test',
      apiKey: own.apiKey,
      limit: { maxPerPayment: UNITS_PER_COIN, maxPerWindow: UNITS_PER_COIN, windowSeconds: 3600 },
      fetch: ((url: string, init?: RequestInit) => app.request(url, init)) as typeof fetch,
    });
    const result = await blitz.askHuman({ question: 'Is the sky blue?', answerType: 'yes_no', maxPrice: YES }, { pollMs: 5 });
    expect(result).toMatchObject({ ok: false, reason: 'needs_node' });
    expect(getDb().prepare("SELECT state FROM tasks WHERE kind = 'ai'").get()).toEqual({ state: 'cancelled' });
  });
});

describe('the balance report download', () => {
  it('is a CSV of every change, newest first, for this key only, with formula-like text made plain', async () => {
    const a = newClient('A');
    setPrepaid(a.id, true);
    grantBalance(a.id, 3, '=HYPERLINK("http://evil.example","click")');
    grantBalance(a.id, 2, 'second, with a comma');
    const b = newClient('B');
    setPrepaid(b.id, true);
    grantBalance(b.id, 9, 'other key');
    const res = await call('GET', '/prepaid/report.csv', a.headers);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="blitz-balance-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = (await res.text()).trim().split('\r\n');
    expect(lines[0]).toBe('time_utc,kind,amount_units,coin,task_id,payment_id,note');
    expect(lines).toHaveLength(3);
    expect(lines.join('\n')).not.toContain('other key');
    expect(lines.some((l) => l.endsWith(',"second, with a comma"'))).toBe(true);
    expect(lines.some((l) => l.includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`))).toBe(true);
    expect((await call('GET', '/prepaid/report.csv', {})).status).toBe(401);
  });
});
