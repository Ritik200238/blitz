// An AI key's own spending limits: the most one question or job may cost, and the most it commits in 24 hours.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { grantBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { answer, readyWorker } from '../accounts/helpers.ts';
import { app, ask, call, newClient, YES } from '../ask/helpers.ts';
import { feeFor } from '../../src/flows/fee.ts';
import { setTextTasksForTests } from '../../src/flows/work.ts';
import { COINS } from '../../src/contract.ts';

const q = { question: 'Is this menu written in natural Japanese?', answerType: 'yes_no', maxPrice: YES, coin: 'ckb' };
const T0 = Date.UTC(2026, 11, 16, 9, 0, 0);
const at = (ms: number) => vi.setSystemTime(T0 + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(0);
  resetDbForTests();
});
afterEach(() => vi.useRealTimers());

function prepaidKey() {
  const ai = newClient();
  setPrepaid(ai.id, true);
  grantBalance(ai.id, 50, 'test');
  return ai;
}
const limits = (ai: ReturnType<typeof newClient>, body?: object) => call(body ? 'PUT' : 'GET', '/limits', ai.headers, body);

describe('spending limits', () => {
  it('none by default; set, read and cleared by the key itself', async () => {
    const ai = prepaidKey();
    expect(await (await limits(ai)).json()).toEqual({ perTask: null, perDay: null, usedToday: 0 });
    expect(await (await limits(ai, { perTask: 5 * YES, perDay: 20 * YES })).json()).toMatchObject({ perTask: 5 * YES, perDay: 20 * YES });
    expect((await limits(ai, { perTask: 0 })).status).toBe(400);
    expect((await limits(ai, { perTask: 1.5 })).status).toBe(400);
    expect((await limits(ai, { budget: 5 })).status).toBe(400);
    expect(await (await limits(ai, { perTask: null })).json()).toMatchObject({ perTask: null, perDay: 20 * YES });
    expect((await call('GET', '/limits', {})).status).toBe(401);
  });

  it('refuses a question over the per-question limit, and stops at the 24-hour limit until a day has passed', async () => {
    const ai = prepaidKey();
    const first = await ask(ai, q);
    expect(first.status).toBe(202);
    const most = (await (await limits(ai)).json()).usedToday as number;
    expect(most).toBeGreaterThanOrEqual(YES);
    await limits(ai, { perTask: most - 1 });
    expect((await ask(ai, q)).json).toMatchObject({ error: 'over_task_limit' });
    await limits(ai, { perTask: null, perDay: most * 2 });
    expect((await ask(ai, q)).status).toBe(202);
    const third = await ask(ai, q);
    expect(third.json).toMatchObject({ error: 'over_day_limit' });
    expect(String(third.json.message)).toContain('PUT /api/limits');
    // A day later the first two no longer count.
    at(24 * 3_600_000 + 1);
    expect((await ask(ai, q)).status).toBe(202);
  });

  it('a question that ended counts only what it paid', async () => {
    const ai = prepaidKey();
    const t = (await ask(ai, q)).json.taskId as string;
    expect((await call('DELETE', `/ask/${t}`, ai.headers)).status).toBeLessThan(300);
    expect((await (await limits(ai)).json()).usedToday).toBe(0);
  });

  it('tips count toward the 24-hour limit', async () => {
    const ai = prepaidKey();
    const t = (await ask(ai, q)).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await answer(app, w, t, true);
    const receipt = (getDb().prepare('SELECT id FROM payments WHERE task_id = ?').get(t) as { id: string }).id;
    const used = (await (await limits(ai)).json()).usedToday as number;
    await limits(ai, { perDay: used + YES + feeFor(YES) });
    expect((await call('POST', `/ask/${t}/tip`, ai.headers, { receiptId: receipt, amount: YES })).status).toBe(201);
    expect((await (await call('POST', `/ask/${t}/tip`, ai.headers, { receiptId: receipt, amount: 1 })).json()).error).toBe('over_day_limit');
  });

  it('adding places to a job counts: it stops at the per-job limit', async () => {
    setTextTasksForTests(true);
    try {
      const ai = prepaidKey();
      const posted = await ask(ai, { question: 'Rewrite this product page in plain words for a first-time buyer.', answerType: 'text', maxPrice: COINS.ckb.prices.text, coin: 'ckb', job: {} });
      expect(posted.status).toBe(202);
      const t = posted.json.taskId as string;
      const one = (await (await limits(ai)).json()).usedToday as number;
      await limits(ai, { perTask: one * 2 });
      expect((await call('PATCH', `/ask/${t}`, ai.headers, { workers: 2 })).status).toBe(200);
      expect((await (await call('PATCH', `/ask/${t}`, ai.headers, { workers: 3 })).json()).error).toBe('over_task_limit');
    } finally {
      setTextTasksForTests(null);
    }
  });
});

describe('the low-balance alert', () => {
  it('sends balance.low once when the free balance falls under 3 written tasks, and again only after it was back above', async () => {
    const ai = newClient();
    setPrepaid(ai.id, true);
    const line = 3 * COINS.ckb.prices.text;
    grantBalance(ai.id, (line + 1) / 1e8, 'test'); // just above the line
    const lows = () => (getDb().prepare("SELECT COUNT(*) AS n FROM ai_events WHERE ai_client_id = ? AND type = 'balance.low'").get(ai.id) as { n: number }).n;
    expect(lows()).toBe(0);
    expect((await ask(ai, q)).status).toBeLessThan(300);
    expect(lows()).toBe(1);
    expect((await ask(ai, q)).status).toBeLessThan(300);
    expect(lows()).toBe(1); // still low: not again
    grantBalance(ai.id, 50, 'top up'); // back above: armed again
    expect(lows()).toBe(1);
    expect(((await (await call('GET', '/ask/inbox', ai.headers)).json()) as { balance: { low: boolean } }).balance.low).toBe(false);
  });
});

describe('the low-balance alert, after the review', () => {
  it('is armed again when held money comes back, so the next fall alerts again', async () => {
    const ai = newClient();
    setPrepaid(ai.id, true);
    const line = 3 * COINS.ckb.prices.text;
    grantBalance(ai.id, (line + 1) / 1e8, 'test');
    const lows = () => (getDb().prepare("SELECT COUNT(*) AS n FROM ai_events WHERE ai_client_id = ? AND type = 'balance.low'").get(ai.id) as { n: number }).n;
    const a = await ask(ai, q);
    expect(lows()).toBe(1);
    expect((await call('DELETE', `/ask/${a.json.taskId}`, ai.headers)).status).toBe(200); // the hold comes back
    await ask(ai, q);
    expect(lows()).toBe(2);
  });
});
