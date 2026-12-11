// Our fee (flows/fee.ts): the number, the pay lines that carry it, and what a prepaid key is charged.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../src/config.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { feeFor, feeStep } from '../../src/flows/fee.ts';
import { feesPaid, grantBalance, prepaidBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { createPayment } from '../../src/accounts/pay.ts';
import { paymentView } from '../../src/accounts/views.ts';
import { answer, readyWorker } from '../accounts/helpers.ts';
import { addAnswer, app, ask, call, newClient, status, taskRow, YES } from '../ask/helpers.ts';
import { FakeFiber, addReadyWorker } from './helpers.ts';

const FIVE_PERCENT = 50_000;
beforeEach(() => {
  resetDbForTests();
  config.feeMillionths = FIVE_PERCENT;
});
afterEach(() => {
  config.feeMillionths = 0;
});

describe('the number', () => {
  it('is a share of the price, rounded up the way Fiber rounds a forwarding fee', () => {
    expect(feeFor(1_000_000)).toBe(50_000);
    expect(feeFor(300)).toBe(15);
    expect(feeFor(301)).toBe(16); // 15.05 -> 16
    expect(feeFor(1)).toBe(1);
  });
  it('is 0 when no fee is set', () => {
    config.feeMillionths = 0;
    expect(feeFor(1_000_000)).toBe(0);
  });
});

describe('the pay lines carry it', () => {
  const publicLine = (fiber: FakeFiber) => {
    const w = addReadyWorker(fiber);
    fiber.channels.get(w.pubkey)![0]!.is_public = true;
    return w;
  };
  it('brings every ready public pay line to a person to our fee, and leaves it alone after that', async () => {
    const fiber = new FakeFiber();
    const a = publicLine(fiber);
    const b = publicLine(fiber);
    expect(await feeStep(fiber.hub())).toBe(2);
    for (const w of [a, b]) expect(fiber.channels.get(w.pubkey)![0]!.tlc_fee_proportional_millionths).toBe('0xc350');
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'payline.fee_set'").get()).toEqual({ n: 2 });
    expect(await feeStep(fiber.hub())).toBe(0);
    expect(fiber.count('update_channel')).toBe(2);
  });
  it('does not touch a pay line that is not a person\'s (the AI\'s own line to us)', async () => {
    const fiber = new FakeFiber();
    publicLine(fiber);
    fiber.setChannel('02' + 'ab'.repeat(32), 'ChannelReady', { is_public: true });
    expect(await feeStep(fiber.hub())).toBe(1);
  });
  it('a private pay line is never tried: fnn cannot change its fee, so it keeps the one it opened with', async () => {
    const fiber = new FakeFiber();
    addReadyWorker(fiber);
    expect(await feeStep(fiber.hub())).toBe(0);
    expect(fiber.count('update_channel')).toBe(0);
  });
  it('with no fee set, a public pay line is brought to 0, not left at Fiber\'s own 0.1% that we never state', async () => {
    config.feeMillionths = 0;
    const fiber = new FakeFiber();
    const w = publicLine(fiber);
    expect(fiber.channels.get(w.pubkey)![0]!.tlc_fee_proportional_millionths).toBe('0x3e8'); // fnn's default
    expect(await feeStep(fiber.hub())).toBe(1);
    expect(fiber.channels.get(w.pubkey)![0]!.tlc_fee_proportional_millionths).toBe('0x0');
    expect(await feeStep(fiber.hub())).toBe(0);
  });
});

describe('what the AI is told and charged', () => {
  const q = { question: 'Is this sentence natural Spanish?', answerType: 'yes_no', maxPrice: YES, coin: 'ckb' };
  const fee = Math.ceil((YES * FIVE_PERCENT) / 1_000_000);

  it('the fee is stated when the question is taken, and in the preview', async () => {
    const ai = newClient();
    expect((await ask(ai, q)).json).toMatchObject({ price: YES, fee });
    expect((await ask(ai, { ...q, dryRun: true })).json).toMatchObject({ price: YES, fee, minCost: YES + fee, maxCost: YES + fee });
  });
  it('a budget counts the fee: it must pay for price + fee per person', async () => {
    const ai = newClient();
    expect((await ask(ai, { ...q, needConfidence: 0.9, maxBudget: 3 * YES })).json).toMatchObject({ maxWorkers: 2 });
    expect((await ask(ai, { ...q, needConfidence: 0.9, maxBudget: 3 * (YES + fee) })).json).toMatchObject({ maxWorkers: 3 });
    const r = await ask(ai, { ...q, needConfidence: 0.9, maxBudget: YES });
    expect(r.status).toBe(422);
    expect(r.json).toMatchObject({ error: 'budget_too_low', price: YES, fee });
  });
  it('a prepaid key is charged the price plus the fee; the person still gets the whole price', async () => {
    const ai = newClient();
    setPrepaid(ai.id, true);
    grantBalance(ai.id, 10, 'test');
    const before = prepaidBalance(ai.id).balance;
    const t = (await ask(ai, q)).json.taskId as string;
    expect(taskRow(t).fee).toBe(fee);
    expect(prepaidBalance(ai.id).held).toBe(YES + fee);
    const w = await readyWorker(app, { payLine: 'ready' });
    await answer(app, w, t, true);
    expect(getDb().prepare('SELECT amount FROM payments WHERE task_id = ?').get(t)).toEqual({ amount: YES });
    const s = await status(ai, t);
    expect(s.json).toMatchObject({ status: 'settled', answers: [true], paid: YES + fee, fee });
    expect(prepaidBalance(ai.id).balance).toBe(before - YES - fee);
  });
  it('a receipt shows the fee only when it was charged: a screen-out our server pays carries none', async () => {
    const ai = newClient();
    setPrepaid(ai.id, true);
    grantBalance(ai.id, 10, 'test');
    const t = (await ask(ai, q)).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await answer(app, w, t, true);
    const charged = (getDb().prepare('SELECT id FROM payments WHERE task_id = ?').get(t) as { id: string }).id;
    // A second person was still on it when it closed: our server pays them the small screen-out fee.
    const late = addAnswer(t, true, 'failed');
    const screened = createPayment({ answerId: late.answerId, workerId: late.workerId, taskId: t, taskKind: 'ai', price: 100, payer: 'server' }).paymentId;
    expect(paymentView(charged)?.fee).toBe(fee);
    expect(paymentView(screened)?.fee).toBeNull();
    expect(feesPaid(t)).toBe(fee);
    expect((await status(ai, t)).json).toMatchObject({ status: 'settled', paid: YES + fee, fee });
    const mine = (await (await call('GET', '/ask', ai.headers)).json()) as { questions: { taskId: string; paid: number; feesPaid: number }[] };
    expect(mine.questions.find((x) => x.taskId === t)).toMatchObject({ paid: YES + fee, feesPaid: fee });
  });
});
