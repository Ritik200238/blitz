// "Buy until sure" from the AI's side (needConfidence): what is sent, what is refused, what comes back.
// A prepaid key is used so no wallet is needed: the server's replies are played by a small stand-in.
import { describe, expect, it } from 'vitest';
import { createAskHuman } from '../src/index.ts';

const PRICE = 300;
interface Script { ask: Record<string, unknown>; settled?: Record<string, unknown>; askStatus?: number }

function blitzWith(script: Script) {
  const sent: Record<string, unknown>[] = [];
  let cancelled = 0;
  const fetchFake = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (init?.method === 'POST' && path === '/api/ask') {
      sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return reply(script.askStatus ?? 202, script.ask);
    }
    if (init?.method === 'DELETE') { cancelled += 1; return reply(200, { status: 'cancelled' }); }
    if (path.startsWith('/api/ask/')) return reply(200, script.settled ?? {});
    return reply(404, {});
  }) as typeof fetch;
  const blitz = createAskHuman({ engineUrl: 'http://blitz.test', apiKey: 'k', limit: { maxPerPayment: 50_000, maxPerWindow: 100_000 }, maxFee: 0, fetch: fetchFake });
  return { blitz, sent, cancelled: () => cancelled };
}
const q = { question: 'Is this label readable?', answerType: 'yes_no' as const, maxPrice: PRICE };
const asked = (more: Record<string, unknown> = {}) => ({ taskId: 't_1', price: PRICE, workers: 2, coin: 'ckb', prepaid: true, needConfidence: 0.9, maxWorkers: 5, fee: 0, ...more });
const settled = (more: Record<string, unknown> = {}) => ({ status: 'settled', prepaid: true, paid: 2 * PRICE, receipts: ['p_1', 'p_2'], answers: [true, true], confidence: 0.9, confidenceReached: true, asked: 2, ...more });

describe('needConfidence', () => {
  it('sends the wish and the budget, and gives back how sure the answer is', async () => {
    const { blitz, sent } = blitzWith({ ask: asked(), settled: settled() });
    const r = await blitz.askHuman({ ...q, needConfidence: 0.9, maxBudget: 5 * PRICE, idempotencyKey: 'order-12345' }, { pollMs: 1 });
    expect(sent[0]).toMatchObject({ needConfidence: 0.9, maxBudget: 5 * PRICE, idempotencyKey: 'order-12345' });
    expect(sent[0]).not.toHaveProperty('workers');
    expect(r).toMatchObject({ ok: true, answer: true, votes: 2, workers: 2, confidence: 0.9, confidenceReached: true, asked: 2, paid: 2 * PRICE });
  });
  it('says plainly when the budget ran out before it was sure', async () => {
    const { blitz } = blitzWith({ ask: asked(), settled: settled({ answers: [true, true], confidence: 0.75, confidenceReached: false, asked: 3 }) });
    const r = await blitz.askHuman({ ...q, needConfidence: 0.95 }, { pollMs: 1 });
    expect(r).toMatchObject({ ok: true, answer: true, confidence: 0.75, confidenceReached: false, workers: 3, votes: 2 });
  });
  it('a short deadline goes with it, and the wait says how sure it is so far', async () => {
    const steps: { step: string; confidence?: number }[] = [];
    let polls = 0;
    const sent: Record<string, unknown>[] = [];
    const fetchFake = (async (url: string | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (init?.method === 'POST' && path === '/api/ask') { sent.push(JSON.parse(String(init.body)) as Record<string, unknown>); return reply(202, asked()); }
      polls += 1;
      return polls === 1 ? reply(202, { status: 'waiting', answers: 1, needed: 2, confidence: 0.75, need: 0.9 }) : reply(200, settled());
    }) as typeof fetch;
    const blitz = createAskHuman({ engineUrl: 'http://blitz.test', apiKey: 'k', limit: { maxPerPayment: 50_000, maxPerWindow: 100_000 }, maxFee: 0, fetch: fetchFake });
    const r = await blitz.askHuman({ ...q, needConfidence: 0.9, deadlineSeconds: 120 }, { pollMs: 1, onStep: (s) => steps.push(s) });
    expect(r.ok).toBe(true);
    expect(sent[0]).toMatchObject({ needConfidence: 0.9, deadlineSeconds: 120 });
    expect(steps.find((s) => s.step === 'waiting')).toMatchObject({ confidence: 0.75 });
  });
  it('a plain question carries no confidence', async () => {
    const { blitz } = blitzWith({ ask: { taskId: 't_1', price: PRICE, workers: 1, coin: 'ckb', prepaid: true }, settled: { status: 'settled', prepaid: true, paid: PRICE, receipts: ['p_1'], answers: [false] } });
    const r = await blitz.askHuman(q, { pollMs: 1 });
    expect(r).toMatchObject({ ok: true, answer: false });
    expect(r).not.toHaveProperty('confidence');
  });
  it.each([
    [{ needConfidence: 0.5 }],
    [{ needConfidence: 1 }],
    [{ needConfidence: 0.9, workers: 3 as const }],
    [{ needConfidence: 0.9, purpose: 'signoff' as const }],
    [{ maxBudget: 900 }],
    [{ needConfidence: 0.9, maxBudget: 0 }],
    [{ idempotencyKey: 'short' }],
    [{ deadlineSeconds: 120 }],
    [{ needConfidence: 0.9, deadlineSeconds: 10 }],
    [{ needConfidence: 0.9, deadlineSeconds: 4000 }],
  ])('refuses %j before anything leaves the program', async (extra) => {
    const { blitz, sent } = blitzWith({ ask: asked() });
    expect(await blitz.askHuman({ ...q, ...extra }, { pollMs: 1 })).toMatchObject({ ok: false, reason: 'bad_request' });
    expect(sent).toHaveLength(0);
  });
  it('takes the question back when the server would ask more people than the budget pays for', async () => {
    const { blitz, cancelled } = blitzWith({ ask: asked({ maxWorkers: 6 }) });
    const r = await blitz.askHuman({ ...q, needConfidence: 0.9, maxBudget: 5 * PRICE }, { pollMs: 1 });
    expect(r).toMatchObject({ ok: false, reason: 'server_error' });
    expect(cancelled()).toBe(1);
  });
  it('refuses answers that do not all say the same thing: only agreed answers are charged for', async () => {
    const { blitz } = blitzWith({ ask: asked(), settled: settled({ answers: [true, false] }) });
    expect(await blitz.askHuman({ ...q, needConfidence: 0.9 }, { pollMs: 1 })).toMatchObject({ ok: false, reason: 'no_majority' });
  });
  it('refuses a settled reply that does not say how sure it is', async () => {
    const { blitz } = blitzWith({ ask: asked(), settled: { status: 'settled', prepaid: true, paid: PRICE, receipts: ['p_1'], answers: [true] } });
    expect(await blitz.askHuman({ ...q, needConfidence: 0.9 }, { pollMs: 1 })).toMatchObject({ ok: false, reason: 'server_error' });
  });
  it('the whole budget must fit the spending limit before anyone is asked to work', async () => {
    const { blitz, cancelled } = blitzWith({ ask: asked({ price: 30_000, maxWorkers: 5 }) });
    const r = await blitz.askHuman({ ...q, maxPrice: 30_000, needConfidence: 0.9 }, { pollMs: 1 });
    expect(r.ok).toBe(false);
    expect(cancelled()).toBe(1);
  });
  it('a budget too small for one person is said as such', async () => {
    const { blitz } = blitzWith({ askStatus: 422, ask: { error: 'budget_too_low', price: PRICE, fee: 0 } });
    expect(await blitz.askHuman({ ...q, needConfidence: 0.9, maxBudget: 100 }, { pollMs: 1 })).toMatchObject({ ok: false, reason: 'budget_too_low', requiredPrice: PRICE });
  });
});

describe('the hub fee the server states', () => {
  it('is refused when it is more than a share of the price: that would be a second price', async () => {
    const { blitz, cancelled } = blitzWith({ ask: { taskId: 't_1', price: PRICE, workers: 1, coin: 'ckb', prepaid: true, fee: PRICE } });
    expect(await blitz.askHuman(q, { pollMs: 1 })).toMatchObject({ ok: false, reason: 'server_error' });
    expect(cancelled()).toBe(1);
  });
  it('a 5% fee is fine, and the budget must cover it per person', async () => {
    const { blitz } = blitzWith({ ask: asked({ fee: 15, maxWorkers: 5 }), settled: settled({ paid: 2 * (PRICE + 15) }) });
    // 5 people at 315 is 1575: a budget of 1500 pays for 4, so a server that says 5 is refused.
    expect(await blitz.askHuman({ ...q, needConfidence: 0.9, maxBudget: 1500 }, { pollMs: 1 })).toMatchObject({ ok: false, reason: 'server_error' });
    expect(await blitz.askHuman({ ...q, needConfidence: 0.9, maxBudget: 1575 }, { pollMs: 1 })).toMatchObject({ ok: true, paid: 2 * (PRICE + 15) });
  });
  it('with no maxBudget, the budget is maxPrice per person plus the fee, as the server counts it', async () => {
    // The server plans 7 people: (300 + 15) x 7 / 315. A budget without the fee would allow 6 and refuse it.
    const { blitz, cancelled } = blitzWith({ ask: asked({ fee: 15, maxWorkers: 7 }), settled: settled({ paid: 2 * (PRICE + 15) }) });
    expect(await blitz.askHuman({ ...q, needConfidence: 0.9 }, { pollMs: 1 })).toMatchObject({ ok: true, paid: 2 * (PRICE + 15) });
    expect(cancelled()).toBe(0);
  });
});

describe('quote (dryRun)', () => {
  it('asks the server for the cost and nothing else', async () => {
    const { blitz, sent } = blitzWith({ askStatus: 200, ask: { dryRun: true, coin: 'ckb', price: PRICE, fee: 15, minWorkers: 2, maxWorkers: 5, minCost: 630, maxCost: 1575, estimate: null } });
    expect(await blitz.quote({ ...q, needConfidence: 0.9 })).toMatchObject({ price: PRICE, fee: 15, minWorkers: 2, maxWorkers: 5, minCost: 630, maxCost: 1575 });
    expect(sent[0]).toMatchObject({ dryRun: true, needConfidence: 0.9 });
  });
});
