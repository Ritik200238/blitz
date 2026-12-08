// Answering a task: what can be submitted, how it is checked, and the payment row that a pass creates.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { COINS, type AnswerRes, type AnswerValue, type WorkerView } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { BLOCKED_MESSAGE } from '../../src/accounts/tasks.ts';
import { addTask, answer, answerRaw, auth, listTaskIds, readyWorker, row, rows, start, type App, type TestWorker } from './helpers.ts';

const T0 = 1_800_000_000_000;
let app: App;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  resetDbForTests();
  app = buildApp();
});
afterEach(() => {
  vi.useRealTimers();
});

interface PaymentRow {
  id: string;
  answer_id: string;
  worker_id: string;
  task_id: string;
  payer: string;
  amount: number;
  state: string;
  invoice: string | null;
  payment_hash: string | null;
  created_at: number;
}
const payments = (taskId?: string) =>
  taskId ? rows<PaymentRow>('SELECT * FROM payments WHERE task_id = ? ORDER BY rowid', taskId) : rows<PaymentRow>('SELECT * FROM payments ORDER BY rowid');
const taskRow = (id: string) => row<{ state: string; result: string | null }>('SELECT state, result FROM tasks WHERE id = ?', id);
const answerRow = (taskId: string, w: TestWorker) =>
  row<{ id: string; value: string | null; check_state: string; check_reason: string | null; submitted_at: number | null; duration_ms: number | null }>(
    'SELECT * FROM answers WHERE task_id = ? AND worker_id = ?',
    taskId,
    w.id,
  );
const events = (type: string) => rows<{ type: string; worker_id: string | null; task_id: string | null; payment_id: string | null; data: string | null }>('SELECT * FROM events WHERE type = ?', type);
const me = async (w: TestWorker) => (await (await app.request('/api/worker/me', { headers: auth(w.token) })).json()) as WorkerView;
const workers = (n: number, payLine = 'ready') => Promise.all(Array.from({ length: n }, () => readyWorker(app, { payLine })));

describe('free text is impossible to submit', () => {
  const junk: unknown[] = ['yes', 'no', 'true', '1', '0', '', 'some typed text', null, {}, { text: 'hi' }, [], [true], [1]];

  it.each([
    ['yes_no', [...junk, 1, 0, 2.5]],
    ['choice', [...junk, true, false, -1, 3, 1.5, 1e9]],
    ['number', [...junk, true, false]],
  ] as const)('%s task: every wrong kind of value is a 400 and nothing is stored', async (type, bad) => {
    const w = await readyWorker(app);
    const t = addTask({ type, options: ['A', 'B', 'C'] });
    await start(app, w, t);
    for (const value of bad) {
      const res = await answerRaw(app, w, t, { value });
      expect(res.status, `value ${JSON.stringify(value)}`).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('bad_answer');
    }
    // Also: no value at all, a body that is not an object, a body that is not JSON.
    expect((await answerRaw(app, w, t, {})).status).toBe(400);
    expect((await answerRaw(app, w, t, 'text')).status).toBe(400);
    expect((await answerRaw(app, w, t, [true])).status).toBe(400);
    expect((await app.request(`/api/worker/tasks/${t}/answer`, { method: 'POST', headers: auth(w.token), body: '{oops' })).status).toBe(400);

    expect(answerRow(t, w)).toMatchObject({ value: null, check_state: 'started', submitted_at: null });
    expect(payments()).toEqual([]);
    expect(taskRow(t).state).toBe('open');
  });

  it('extra fields next to the value are ignored and never stored', async () => {
    const w = await readyWorker(app);
    const t = addTask();
    await start(app, w, t);
    const res = await answerRaw(app, w, t, { value: true, note: 'please read this text', text: 'hello' });
    expect(res.status).toBe(200);
    expect(answerRow(t, w).value).toBe('true');
    const dump = JSON.stringify([rows('SELECT * FROM answers'), rows('SELECT * FROM events'), rows('SELECT * FROM payments'), rows('SELECT * FROM tasks')]);
    expect(dump).not.toContain('please read this text');
    expect(dump).not.toContain('hello');
  });

  it.each([
    ['yes_no', false, 'false'],
    ['choice', 2, '2'],
    ['number', 12.5, '12.5'],
    ['number', 0, '0'],
    ['number', -4, '-4'],
  ] as const)('%s task accepts %j', async (type, value, stored) => {
    const w = await readyWorker(app);
    const t = addTask({ type, options: ['A', 'B', 'C'] });
    const res = await answer(app, w, t, value);
    expect(res.check).toBe('passed');
    expect(answerRow(t, w).value).toBe(stored);
    expect(taskRow(t)).toEqual({ state: 'answered', result: stored });
  });
});

describe('who may answer', () => {
  it('needs a session, a passed test, no block and no pause', async () => {
    const t = addTask();
    expect((await app.request(`/api/worker/tasks/${t}/answer`, { method: 'POST', body: '{"value":true}' })).status).toBe(401);
    const w = await readyWorker(app);
    await start(app, w, t);
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    expect((await answerRaw(app, w, t, { value: true })).status).toBe(503);
    getDb().prepare("UPDATE settings SET value = '0' WHERE key = 'paused'").run();
    getDb().prepare('UPDATE workers SET blocked = 1 WHERE id = ?').run(w.id);
    expect((await answerRaw(app, w, t, { value: true })).status).toBe(403);
    getDb().prepare("UPDATE workers SET blocked = 0, test_state = 'none' WHERE id = ?").run(w.id);
    expect((await answerRaw(app, w, t, { value: true })).status).toBe(403);
    expect(payments()).toEqual([]);
  });

  it('409 without a start, 409 when answering twice, 404 for unknown tasks and test questions, 409 when closed', async () => {
    const w = await readyWorker(app);
    const t = addTask();
    const noStart = await answerRaw(app, w, t, { value: true });
    expect(noStart.status).toBe(409);
    expect(((await noStart.json()) as { error: string }).error).toBe('not_started');

    const multi = addTask({ workers: 3 });
    await answer(app, w, multi, true);
    const twice = await answerRaw(app, w, multi, { value: false });
    expect(twice.status).toBe(409);
    expect(((await twice.json()) as { error: string }).error).toBe('already_answered');
    expect(answerRow(multi, w).value).toBe('true');

    expect((await answerRaw(app, w, 't_nope', { value: true })).status).toBe(404);
    expect((await answerRaw(app, w, addTask({ kind: 'test', known: true }), { value: true })).status).toBe(404);

    // Closed while they were on it: the answer is not used, a small fee is paid (pay if screened out).
    await start(app, w, t);
    getDb().prepare("UPDATE tasks SET state = 'cancelled' WHERE id = ?").run(t);
    const late = await answerRaw(app, w, t, { value: true });
    expect(late.status).toBe(200);
    expect(((await late.json()) as AnswerRes).check).toBe('screened_out');
    expect(payments(t)[0]).toMatchObject({ amount: COINS.ckb.screenOutFee, payer: 'server' });
    // Closed and never started by this worker: nothing to pay for.
    const other = addTask();
    getDb().prepare("UPDATE tasks SET state = 'cancelled' WHERE id = ?").run(other);
    expect((await answerRaw(app, w, other, { value: true })).status).toBe(409);
  });

  it('two workers on one single-worker task: the first answer wins, the second is told the task is closed and is not paid', async () => {
    const [w1, w2] = await workers(2);
    const t = addTask();
    await start(app, w1, t);
    vi.setSystemTime(T0 + 5 * 60_000); // w1 left it open; w2 may now start it too
    await start(app, w2, t);
    expect((await answerRaw(app, w2, t, { value: true })).status).toBe(200);
    const late = await answerRaw(app, w1, t, { value: false });
    expect(late.status).toBe(409);
    expect(payments(t)).toHaveLength(1);
    expect(payments(t)[0]!.worker_id).toBe(w2.id);
  });
});

describe('single-worker task: passes when the answer is valid, and a payment row appears', () => {
  it('pay line ready -> awaiting_invoice, with the invoice request in the response', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const t = addTask({ type: 'choice', options: ['A', 'B'], price: 400_000_000 });
    await start(app, w, t);
    vi.setSystemTime(T0 + 9_000);
    const res = (await (await answerRaw(app, w, t, { value: 1 })).json()) as AnswerRes;

    const a = answerRow(t, w);
    const [p] = payments();
    expect(p).toMatchObject({ answer_id: a.id, worker_id: w.id, task_id: t, payer: 'server', amount: 400_000_000, state: 'awaiting_invoice', invoice: null, payment_hash: null, created_at: T0 + 9_000 });
    expect(p!.id).toMatch(/^p_/);
    expect(res).toEqual({
      answerId: a.id,
      check: 'passed',
      reason: null,
      invoiceRequest: { paymentId: p!.id, amount: 400_000_000, coin: 'ckb', payload: { taskId: t, answerId: a.id, type: 'choice', value: 1 } },
      queued: false,
    });
    expect(a).toMatchObject({ value: '1', check_state: 'passed', check_reason: null, submitted_at: T0 + 9_000, duration_ms: 9_000 });
    expect(taskRow(t)).toEqual({ state: 'answered', result: '1' });
  });

  it.each([['none'], ['opening'], ['failed'], ['closing'], ['closed']])('pay line %s -> awaiting_channel, queued, no invoice request', async (payLine) => {
    const w = await readyWorker(app, { payLine });
    const t = addTask({ price: 300_000_000 });
    const res = await answer(app, w, t, true);
    expect(res).toMatchObject({ check: 'passed', reason: null, invoiceRequest: null, queued: true });
    expect(payments()).toHaveLength(1);
    expect(payments()[0]).toMatchObject({ state: 'awaiting_channel', amount: 300_000_000, payer: 'server' });
    const view = await me(w);
    expect(view.queuedPayments).toBe(1);
    expect(view.queuedAmount).toBe(300_000_000);
  });

  it('the pay line state is read at the moment of the answer, not from an old copy', async () => {
    const w = await readyWorker(app, { payLine: 'opening' });
    const t = addTask();
    await start(app, w, t);
    getDb().prepare("UPDATE workers SET channel_state = 'ready' WHERE id = ?").run(w.id); // the money part just finished
    const res = (await (await answerRaw(app, w, t, { value: true })).json()) as AnswerRes;
    expect(res.queued).toBe(false);
    expect(res.invoiceRequest).not.toBeNull();
  });

  it('payer is the AI for an AI task, our server for our own task; the amount is the task price', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const ai = addTask({ kind: 'ai', type: 'number', price: 500_000_000, aiGuess: 3 });
    const own = addTask({ kind: 'platform', price: 300_000_000 });
    await answer(app, w, ai, 4);
    await answer(app, w, own, false);
    expect(payments(ai)[0]).toMatchObject({ payer: 'ai', amount: 500_000_000, state: 'awaiting_invoice' });
    expect(payments(own)[0]).toMatchObject({ payer: 'server', amount: 300_000_000 });
    expect(taskRow(ai)).toEqual({ state: 'answered', result: '4' });
  });

  it('logs answer.passed, payment.created and task.answered with ids and no answer text', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const t = addTask();
    await answer(app, w, t, true);
    const [p] = payments();
    expect(events('answer.passed')).toMatchObject([{ worker_id: w.id, task_id: t }]);
    expect(events('payment.created')).toMatchObject([{ worker_id: w.id, task_id: t, payment_id: p!.id }]);
    expect(JSON.parse(events('payment.created')[0]!.data!)).toEqual({ amount: 300_000_000, payer: 'server', state: 'awaiting_invoice' });
    expect(events('task.answered')).toMatchObject([{ task_id: t }]);
  });

  it('an answer and its payment are written together or not at all', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const t = addTask();
    await start(app, w, t);
    // Make the payment insert fail (the answer already has a payment row from somewhere else).
    const a = answerRow(t, w);
    getDb().prepare("INSERT INTO payments (id, answer_id, worker_id, task_id, payer, amount, state, created_at) VALUES ('p_x', ?, ?, ?, 'server', 1, 'paid', 1)").run(a.id, w.id, t);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await answerRaw(app, w, t, { value: true });
    errors.mockRestore();
    expect(res.status).toBe(500);
    // Rolled back: the answer is still only started, the task is still open, no event says it passed.
    expect(answerRow(t, w)).toMatchObject({ value: null, check_state: 'started' });
    expect(taskRow(t).state).toBe('open');
    expect(events('answer.passed')).toEqual([]);
  });
});

describe('hidden checks', () => {
  it('right answer: passed, paid by our server, counters go up, task stays open for other workers', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const g = addTask({ kind: 'golden', type: 'choice', options: ['A', 'B', 'C'], known: 2, price: 400_000_000 });
    const res = await answer(app, w, g, 2);
    expect(res).toMatchObject({ check: 'passed', reason: null, queued: false });
    expect(res.invoiceRequest).toMatchObject({ amount: 400_000_000, payload: { taskId: g, type: 'choice', value: 2 } });
    expect(payments(g)).toMatchObject([{ payer: 'server', amount: 400_000_000, state: 'awaiting_invoice' }]);
    expect((await me(w)).trust).toEqual({ seen: 1, correct: 1, percent: 100 });
    expect(taskRow(g)).toEqual({ state: 'open', result: null });
  });

  it('wrong answer: failed, not paid, the reason is given in plain words, counters show it', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const g = addTask({ kind: 'golden', known: true });
    const res = await answer(app, w, g, false);
    expect(res).toMatchObject({ check: 'failed', invoiceRequest: null, queued: false });
    expect(res.reason).toBe('Your answer did not pass our check, so it is not paid.');
    expect(res.reason).not.toMatch(/known|hidden|check task/i);
    expect(payments()).toEqual([]);
    expect(answerRow(g, w)).toMatchObject({ check_state: 'failed', check_reason: 'wrong_known_answer', value: 'false' });
    expect((await me(w)).trust).toEqual({ seen: 1, correct: 0, percent: 0 });
    expect(events('answer.failed')).toMatchObject([{ worker_id: w.id, task_id: g }]);
  });

  it('the response to a hidden check never contains the right answer', async () => {
    const w = await readyWorker(app);
    // A long number: a short one can turn up by chance inside a random id or a time.
    const g = addTask({ kind: 'golden', type: 'number', known: 918273645 });
    await start(app, w, g);
    const text = await (await answerRaw(app, w, g, { value: 7 })).text();
    expect(text).not.toContain('918273645');
  });

  /** Answers `total` hidden checks, the first `right` of them correctly. Stops early if the worker gets blocked. */
  const doChecks = async (w: TestWorker, right: number, total: number) => {
    for (let i = 0; i < total; i++) {
      const g = addTask({ kind: 'golden', known: true });
      await answer(app, w, g, i < right);
    }
  };

  it('block rule edge: 7 seen with 5 right (71%) blocks; the worker is told why and loses the task list', async () => {
    const w = await readyWorker(app);
    await doChecks(w, 5, 6);
    expect((await me(w)).blocked).toBe(false); // 6 seen: not looked at yet
    await doChecks(w, 0, 1);
    const view = await me(w);
    expect(view.trust).toEqual({ seen: 7, correct: 5, percent: 71 });
    expect(view.blocked).toBe(true);
    expect(view.blockedReason).toBe(BLOCKED_MESSAGE);
    expect(events('worker.blocked')).toMatchObject([{ worker_id: w.id }]);

    const list = await app.request('/api/worker/tasks', { headers: auth(w.token) });
    expect(list.status).toBe(403);
    expect(((await list.json()) as { error: string }).error).toBe('blocked');
    const t = addTask();
    expect((await start(app, w, t)).status).toBe(403);
    // Passed answers from before the block keep their payment rows.
    expect(payments()).toHaveLength(5);
  });

  it('block rule edge: 7 seen with 6 right (86%) does not block', async () => {
    const w = await readyWorker(app);
    await doChecks(w, 6, 7);
    const view = await me(w);
    expect(view.trust).toEqual({ seen: 7, correct: 6, percent: 86 });
    expect(view.blocked).toBe(false);
    expect(events('worker.blocked')).toEqual([]);
  });

  it('block rule edge: 6 seen and all wrong is not blocked yet; the 7th decides', async () => {
    const w = await readyWorker(app);
    await doChecks(w, 0, 6);
    expect((await me(w)).blocked).toBe(false);
    expect((await app.request('/api/worker/tasks', { headers: auth(w.token) })).status).toBe(200);
    await doChecks(w, 0, 1);
    expect((await me(w)).blocked).toBe(true);
  });

  it('block rule edge: exactly 75% (6 of 8) is not blocked; dropping under it later is', async () => {
    const w = await readyWorker(app);
    await doChecks(w, 6, 7); // 6/7
    const g = addTask({ kind: 'golden', known: true });
    await answer(app, w, g, false); // 6/8 = 75.0%
    expect((await me(w)).trust).toEqual({ seen: 8, correct: 6, percent: 75 });
    expect((await me(w)).blocked).toBe(false);
    const g2 = addTask({ kind: 'golden', known: true });
    await answer(app, w, g2, false); // 6/9 = 66.7%
    expect((await me(w)).blocked).toBe(true);
  });

  it('a right answer that completes a bad record is still paid, then the block applies', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    getDb().prepare('UPDATE workers SET golden_seen = 6, golden_correct = 4 WHERE id = ?').run(w.id);
    const g = addTask({ kind: 'golden', known: true });
    const res = await answer(app, w, g, true); // 5/7 = 71%
    expect(res.check).toBe('passed');
    expect(res.invoiceRequest).not.toBeNull();
    expect((await me(w)).blocked).toBe(true);
  });
});

describe('agreement tasks (3 workers, majority wins)', () => {
  const setup = async (n: number, type: 'yes_no' | 'choice' = 'choice') => {
    const ws = await workers(n);
    const t = addTask({ type, options: ['A', 'B', 'C', 'D', 'E'], workers: 3, price: 400_000_000 });
    return { ws, t };
  };
  const checks = (t: string, ws: TestWorker[]) => ws.map((w) => answerRow(t, w).check_state);

  it('stays pending and unpaid until the 3rd answer', async () => {
    const { ws, t } = await setup(3);
    const first = await answer(app, ws[0]!, t, 1);
    expect(first).toMatchObject({ check: 'pending', invoiceRequest: null, queued: false });
    expect(first.reason).toMatch(/Waiting for other people/);
    const second = await answer(app, ws[1]!, t, 1);
    expect(second.check).toBe('pending'); // 2 agreeing is not enough before the 3rd is in
    expect(payments()).toEqual([]);
    expect(taskRow(t)).toEqual({ state: 'open', result: null });
    expect(events('answer.pending')).toHaveLength(2);
  });

  it('3 agree: all three pass and get a payment row; the task is answered with the result', async () => {
    const { ws, t } = await setup(3);
    await answer(app, ws[0]!, t, 2);
    await answer(app, ws[1]!, t, 2);
    const third = await answer(app, ws[2]!, t, 2);
    expect(third.check).toBe('passed');
    expect(third.invoiceRequest).toMatchObject({ amount: 400_000_000, payload: { taskId: t, value: 2 } });
    expect(checks(t, ws)).toEqual(['passed', 'passed', 'passed']);
    expect(payments(t).map((p) => [p.worker_id, p.amount, p.state, p.payer])).toEqual(ws.map((w) => [w.id, 400_000_000, 'awaiting_invoice', 'server']));
    expect(taskRow(t)).toEqual({ state: 'answered', result: '2' });
    expect(events('answer.passed')).toHaveLength(3);
    expect(events('task.answered')).toHaveLength(1);
  });

  it('2 against 1: the two pass and are paid, the one fails and is not', async () => {
    const { ws, t } = await setup(3, 'yes_no');
    await answer(app, ws[0]!, t, true);
    await answer(app, ws[1]!, t, false);
    const third = await answer(app, ws[2]!, t, true);
    expect(third.check).toBe('passed');
    expect(checks(t, ws)).toEqual(['passed', 'failed', 'passed']);
    expect(answerRow(t, ws[1]!).check_reason).toBe('disagreed');
    expect(payments(t).map((p) => p.worker_id)).toEqual([ws[0]!.id, ws[2]!.id]);
    expect(taskRow(t)).toEqual({ state: 'answered', result: 'true' });
  });

  it('the one who disagrees last is told so right away and is not paid', async () => {
    const { ws, t } = await setup(3, 'yes_no');
    await answer(app, ws[0]!, t, true);
    await answer(app, ws[1]!, t, true);
    const third = await answer(app, ws[2]!, t, false);
    expect(third).toMatchObject({ check: 'failed', invoiceRequest: null, queued: false });
    expect(third.reason).toMatch(/different answer/);
    expect(payments(t).map((p) => p.worker_id)).toEqual([ws[0]!.id, ws[1]!.id]);
  });

  it('each paid worker gets the state of their own pay line', async () => {
    const ws = [await readyWorker(app, { payLine: 'ready' }), await readyWorker(app, { payLine: 'opening' }), await readyWorker(app, { payLine: 'ready' })];
    const t = addTask({ workers: 3 });
    await answer(app, ws[0]!, t, true);
    await answer(app, ws[1]!, t, true);
    await answer(app, ws[2]!, t, true);
    expect(payments(t).map((p) => p.state)).toEqual(['awaiting_invoice', 'awaiting_channel', 'awaiting_invoice']);
  });

  it('1-1-1: nobody is paid yet, the task stays open and asks more workers; 3 of 5 then wins', async () => {
    const { ws, t } = await setup(6);
    await answer(app, ws[0]!, t, 0);
    await answer(app, ws[1]!, t, 1);
    const third = await answer(app, ws[2]!, t, 2);
    expect(third.check).toBe('pending');
    expect(taskRow(t).state).toBe('open');
    expect(payments()).toEqual([]);
    // A 4th and 5th worker now see the task.
    expect(await listTaskIds(app, ws[3]!)).toEqual([t]);

    const fourth = await answer(app, ws[3]!, t, 1);
    expect(fourth.check).toBe('pending'); // 2-1-1 is not more than half
    expect(await listTaskIds(app, ws[4]!)).toEqual([t]);

    const fifth = await answer(app, ws[4]!, t, 1);
    expect(fifth.check).toBe('passed'); // 3 of 5
    expect(checks(t, ws.slice(0, 5))).toEqual(['failed', 'passed', 'failed', 'passed', 'passed']);
    expect(payments(t).map((p) => p.worker_id)).toEqual([ws[1]!.id, ws[3]!.id, ws[4]!.id]);
    expect(taskRow(t)).toEqual({ state: 'answered', result: '1' });
    // Closed: a 6th worker neither sees it nor can start it.
    expect(await listTaskIds(app, ws[5]!)).toEqual([]);
    expect((await start(app, ws[5]!, t)).status).toBe(409);
  });

  it('never asks more than 5 workers', async () => {
    const { ws, t } = await setup(7);
    for (let i = 0; i < 3; i++) await answer(app, ws[i]!, t, i);
    await start(app, ws[3]!, t);
    await start(app, ws[4]!, t);
    expect(await listTaskIds(app, ws[5]!)).toEqual([]);
    const res = await start(app, ws[5]!, t);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('task_taken');
  });

  it('no agreement after 5 (2-2-1): the task ends as no_agreement and nobody is paid', async () => {
    const { ws, t } = await setup(6);
    const values: AnswerValue[] = [0, 1, 2, 0, 1];
    let last: AnswerRes | undefined;
    for (let i = 0; i < 5; i++) last = await answer(app, ws[i]!, t, values[i]!);
    expect(last).toMatchObject({ check: 'failed', invoiceRequest: null, queued: false });
    expect(last!.reason).toMatch(/nobody is paid/);
    expect(checks(t, ws.slice(0, 5))).toEqual(['failed', 'failed', 'failed', 'failed', 'failed']);
    expect(rows<{ check_reason: string }>('SELECT check_reason FROM answers WHERE task_id = ?', t).every((a) => a.check_reason === 'no_agreement')).toBe(true);
    expect(payments()).toEqual([]);
    expect(taskRow(t)).toEqual({ state: 'no_agreement', result: null });
    expect(events('task.no_agreement')).toMatchObject([{ task_id: t }]);
    expect(await listTaskIds(app, ws[5]!)).toEqual([]);
  });

  it('no agreement after 5 when all five differ', async () => {
    const { ws, t } = await setup(5);
    for (let i = 0; i < 5; i++) await answer(app, ws[i]!, t, i);
    expect(taskRow(t).state).toBe('no_agreement');
    expect(payments()).toEqual([]);
  });

  it('an AI task checked by agreement is paid by the AI', async () => {
    const ws = await workers(3);
    const t = addTask({ kind: 'ai', workers: 3, price: 300_000_000 });
    for (const w of ws) await answer(app, w, t, true);
    expect(payments(t).map((p) => p.payer)).toEqual(['ai', 'ai', 'ai']);
  });

  it('agreement results do not touch the trust counters', async () => {
    const { ws, t } = await setup(3, 'yes_no');
    await answer(app, ws[0]!, t, true);
    await answer(app, ws[1]!, t, false);
    await answer(app, ws[2]!, t, true);
    expect((await me(ws[1]!)).trust).toEqual({ seen: 0, correct: 0, percent: null });
    expect((await me(ws[1]!)).blocked).toBe(false);
  });
});
