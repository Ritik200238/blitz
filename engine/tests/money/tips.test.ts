// Tips: an extra payment from a prepaid key to the person behind a paid answer.
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { grantBalance, prepaidBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { answer, readyWorker } from '../accounts/helpers.ts';
import { app, ask, call, newClient, YES } from '../ask/helpers.ts';
import { levelOfWorker, recordOf } from '../../src/accounts/levels.ts';
import { earningsFor } from '../../src/accounts/earnings.ts';

const q = { question: 'Is this menu written in natural Japanese?', answerType: 'yes_no', maxPrice: YES, coin: 'ckb' };

beforeEach(() => resetDbForTests());

async function answered() {
  const ai = newClient();
  setPrepaid(ai.id, true);
  grantBalance(ai.id, 5, 'test');
  const t = (await ask(ai, q)).json.taskId as string;
  const w = await readyWorker(app, { payLine: 'ready' });
  await answer(app, w, t, true);
  const receipt = (getDb().prepare('SELECT id FROM payments WHERE task_id = ?').get(t) as { id: string }).id;
  return { ai, t, w, receipt };
}
const tip = (ai: ReturnType<typeof newClient>, t: string, body: object) => call('POST', `/ask/${t}/tip`, ai.headers, body);

describe('tips', () => {
  it('pays the person the tip in full, from the balance, as its own receipt', async () => {
    const { ai, t, w, receipt } = await answered();
    const before = prepaidBalance(ai.id).balance;
    const res = await tip(ai, t, { receiptId: receipt, amount: 2 * YES });
    expect(res.status).toBe(201);
    const { tipId } = (await res.json()) as { tipId: string };
    expect(getDb().prepare('SELECT worker_id, amount, payer FROM payments WHERE id = ?').get(tipId)).toEqual({ worker_id: w.id, amount: 2 * YES, payer: 'server' });
    expect(prepaidBalance(ai.id).balance).toBe(before - 2 * YES);
    // The person sees it as a tip; it is never listed as a task.
    const mine = (await (await app.request('/api/worker/payments', { headers: { authorization: `Bearer ${w.token}` } })).json()) as { payments: { id: string; basis: string }[] };
    expect(mine.payments.find((p) => p.id === tipId)?.basis).toBe('tip');
    const tasks = (await (await app.request('/api/worker/tasks', { headers: { authorization: `Bearer ${w.token}` } })).json()) as { tasks: { id: string }[] };
    expect(tasks.tasks.map((x) => x.id)).not.toContain(t);
  });
  it('refuses a receipt of another AI, too big a tip, or more than the free balance', async () => {
    const { ai, t, receipt } = await answered();
    const other = newClient('Other');
    expect((await tip(other, t, { receiptId: receipt, amount: 1 })).status).toBe(404);
    expect((await tip(ai, t, { receiptId: receipt, amount: 11 * YES })).status).toBe(400);
    expect((await tip(ai, t, { receiptId: receipt, amount: 0 })).status).toBe(400);
    getDb().prepare("DELETE FROM prepaid_moves WHERE kind = 'grant'").run();
    expect((await tip(ai, t, { receiptId: receipt, amount: YES })).status).toBe(402);
  });
  it('a tip is a gift, not an answer: 30 tips raise no trust level, no answer count and cannot be rated', async () => {
    const { ai, t, w, receipt } = await answered();
    const before = recordOf(w.id);
    const tipIds: string[] = [];
    for (let i = 0; i < 30; i += 1) tipIds.push(((await (await tip(ai, t, { receiptId: receipt, amount: 1 })).json()) as { tipId: string }).tipId);
    expect(recordOf(w.id)).toEqual(before);
    expect(levelOfWorker(w.id)).toBe(1);
    // The people list counts the one paid answer, not the tips (marked paid here: no real pay line in tests).
    getDb().prepare("UPDATE payments SET state = 'paid' WHERE worker_id = ?").run(w.id);
    const people = (await (await call('GET', '/people', ai.headers)).json()) as { people: { answers: number }[] };
    expect(people.people.map((x) => x.answers)).toContain(1);
    expect(people.people.some((x) => x.answers > 1)).toBe(false);
    // Their earnings count the tips as money, not as tasks done or time worked.
    const earned = earningsFor(w.id);
    expect(earned).toMatchObject({ tasksPaid: 1, total: YES + 30 });
    expect(earned.workMs).toBe((getDb().prepare("SELECT duration_ms FROM answers WHERE task_id = ?").get(t) as { duration_ms: number }).duration_ms);
    // A tip's receipt cannot be rated as if it were an answer.
    const tipTask = (getDb().prepare('SELECT task_id FROM payments WHERE id = ?').get(tipIds[0]) as { task_id: string }).task_id;
    expect((await call('POST', `/ask/${tipTask}/rate`, ai.headers, { receiptId: tipIds[0], stars: 5 })).status).toBe(404);
  });
  it('an AI paying from its own node is told tips are not there yet', async () => {
    const { ai, t, receipt } = await answered();
    setPrepaid(ai.id, false);
    const res = await tip(ai, t, { receiptId: receipt, amount: YES });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('not_prepaid');
  });
});

describe('a note with a tip', () => {
  it('reaches the person on the receipt, kept short; a tip without one has none', async () => {
    const { ai, t, w, receipt } = await answered();
    expect((await tip(ai, t, { receiptId: receipt, amount: 1, note: 'x'.repeat(201) })).status).toBe(400);
    expect((await tip(ai, t, { receiptId: receipt, amount: 1, extra: true })).status).toBe(400);
    const withNote = ((await (await tip(ai, t, { receiptId: receipt, amount: 1, note: '  Thank you, that was quick and clear!  ' })).json()) as { tipId: string }).tipId;
    const plain = ((await (await tip(ai, t, { receiptId: receipt, amount: 1 })).json()) as { tipId: string }).tipId;
    const mine = (await (await app.request('/api/worker/payments', { headers: { authorization: `Bearer ${w.token}` } })).json()) as { payments: { id: string; tipNote?: string }[] };
    expect(mine.payments.find((p) => p.id === withNote)?.tipNote).toBe('Thank you, that was quick and clear!');
    expect(mine.payments.find((p) => p.id === plain)).not.toHaveProperty('tipNote');
  });
});
