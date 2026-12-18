// The test task: 3 known-answer questions, all 3 right to pass, 2 tries, answers never leave the server.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import type { AnswerValue, TestGetRes, TestPostRes } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { addTask, auth, json, registerWorker, row, rows, type App, type TestWorker } from './helpers.ts';

let app: App;
/** taskId -> right answer, for the 9 seeded test questions (3 of each type). */
let known: Map<string, AnswerValue>;

beforeEach(() => {
  resetDbForTests();
  app = buildApp();
  known = new Map();
  for (let i = 0; i < 3; i++) {
    known.set(addTask({ kind: 'test', type: 'yes_no', known: i % 2 === 0, price: 0 }), i % 2 === 0);
    known.set(addTask({ kind: 'test', type: 'choice', options: ['A', 'B', 'C'], known: i, price: 0 }), i);
    known.set(addTask({ kind: 'test', type: 'number', known: 10 + i, price: 0 }), 10 + i);
  }
});

const getTest = (w: TestWorker) => app.request('/api/worker/test', { headers: auth(w.token) });
const postTest = (w: TestWorker, answers: unknown) => app.request('/api/worker/test', json({ answers }, auth(w.token)));
const wrongFor = (v: AnswerValue): AnswerValue => (typeof v === 'boolean' ? !v : v === 0 ? 1 : 0);
/** Answers for the questions handed out, with the first `wrong` of them answered wrongly. */
const answersFor = (t: TestGetRes, wrong = 0) =>
  t.questions.map((q, i) => ({ taskId: q.id, value: i < wrong ? wrongFor(known.get(q.id)!) : known.get(q.id)! }));
const workerRow = (w: TestWorker) => row<{ test_state: string; test_attempts: number }>('SELECT test_state, test_attempts FROM workers WHERE id = ?', w.id);

describe('GET /api/worker/test', () => {
  it('needs a session', async () => {
    expect((await app.request('/api/worker/test')).status).toBe(401);
  });

  it('hands out 3 test questions, as attempt 1', async () => {
    const w = await registerWorker(app);
    const res = await getTest(w);
    expect(res.status).toBe(200);
    const t = (await res.json()) as TestGetRes;
    expect(t.attempt).toBe(1);
    expect(t.questions).toHaveLength(3);
    expect(new Set(t.questions.map((q) => q.id)).size).toBe(3);
    for (const q of t.questions) expect(known.has(q.id)).toBe(true);
  });

  it('never sends the right answers, the kind, or anything beyond the task view', async () => {
    const w = await registerWorker(app);
    const res = await getTest(w);
    const text = await res.text();
    const t = JSON.parse(text) as TestGetRes;
    for (const q of t.questions) {
      expect(Object.keys(q).sort()).toEqual(['answerType', 'applied', 'applyFirst', 'askReason', 'context', 'estSeconds', 'expiresAt', 'format', 'fromAi', 'glance', 'hourlyUsd', 'id', 'image', 'job', 'language', 'level', 'near', 'optionImages', 'optionLinks', 'options', 'panel', 'photo', 'picked', 'price', 'purpose', 'question', 'workersNeeded']);
    }
    expect(text).not.toMatch(/"(answer|known|kind|use|result|ai_guess|aiGuess)"/);
  });

  it('gives the same questions again until they are answered (reloading is not a way to shop for easier ones)', async () => {
    const w = await registerWorker(app);
    const a = (await (await getTest(w)).json()) as TestGetRes;
    const b = (await (await getTest(w)).json()) as TestGetRes;
    expect(b.questions.map((q) => q.id)).toEqual(a.questions.map((q) => q.id));
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM answers WHERE worker_id = ?', w.id).n).toBe(3);
  });

  it('says so when there are not enough questions', async () => {
    getDb().exec("DELETE FROM known_answers; DELETE FROM tasks");
    addTask({ kind: 'test', known: true });
    const w = await registerWorker(app);
    expect((await getTest(w)).status).toBe(503);
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM answers').n).toBe(0);
  });

  it('does not use a test task that has no known answer', async () => {
    getDb().exec("DELETE FROM known_answers; DELETE FROM tasks");
    addTask({ kind: 'test' });
    addTask({ kind: 'test' });
    addTask({ kind: 'test' });
    const w = await registerWorker(app);
    expect((await getTest(w)).status).toBe(503);
  });

  it('is closed while the app is paused', async () => {
    const w = await registerWorker(app);
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    expect((await getTest(w)).status).toBe(503);
    expect((await postTest(w, [])).status).toBe(503);
  });
});

describe('POST /api/worker/test', () => {
  it('pass: all 3 right sets test_state = passed and logs it', async () => {
    const w = await registerWorker(app);
    const t = (await (await getTest(w)).json()) as TestGetRes;
    const res = await postTest(w, answersFor(t));
    expect(res.status).toBe(200);
    const body = (await res.json()) as TestPostRes;
    expect(body).toMatchObject({ passed: true, correct: 3, total: 3, attemptsLeft: 1 });
    expect(body.worker.testState).toBe('passed');
    expect(workerRow(w)).toEqual({ test_state: 'passed', test_attempts: 1 });
    expect(rows<{ type: string }>("SELECT type FROM events WHERE type LIKE 'test.%'").map((e) => e.type)).toEqual(['test.passed']);
    // We only write the row: no coins, no pay line, no payment come from this part.
    expect(row<{ coins_state: string; channel_state: string }>('SELECT coins_state, channel_state FROM workers WHERE id = ?', w.id)).toEqual({
      coins_state: 'none',
      channel_state: 'none',
    });
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM payments').n).toBe(0);
    expect(rows<{ check_state: string }>('SELECT check_state FROM answers').map((a) => a.check_state)).toEqual(['passed', 'passed', 'passed']);
  });

  it('the response never carries the right answers or which question was wrong', async () => {
    const w = await registerWorker(app);
    const t = (await (await getTest(w)).json()) as TestGetRes;
    const res = await postTest(w, answersFor(t, 1));
    const text = await res.text();
    expect(Object.keys(JSON.parse(text) as object).sort()).toEqual(['attemptsLeft', 'correct', 'passed', 'total', 'worker']);
    expect(text).not.toMatch(/"(answer|answers|known|kind|byTask|questions)"/);
  });

  it('fail: 2 of 3 is not a pass; one try is left and the state stays open', async () => {
    const w = await registerWorker(app);
    const t = (await (await getTest(w)).json()) as TestGetRes;
    const body = (await (await postTest(w, answersFor(t, 1))).json()) as TestPostRes;
    expect(body).toMatchObject({ passed: false, correct: 2, total: 3, attemptsLeft: 1 });
    expect(body.worker).toMatchObject({ testState: 'none', testAttemptsLeft: 1 });
    expect(workerRow(w)).toEqual({ test_state: 'none', test_attempts: 1 });
  });

  it('the second attempt gets 3 different questions', async () => {
    const w = await registerWorker(app);
    const first = (await (await getTest(w)).json()) as TestGetRes;
    await postTest(w, answersFor(first, 3));
    const second = (await (await getTest(w)).json()) as TestGetRes;
    expect(second.attempt).toBe(2);
    expect(second.questions).toHaveLength(3);
    const firstIds = new Set(first.questions.map((q) => q.id));
    for (const q of second.questions) expect(firstIds.has(q.id)).toBe(false);
  });

  it('passing on the second attempt works', async () => {
    const w = await registerWorker(app);
    await postTest(w, answersFor((await (await getTest(w)).json()) as TestGetRes, 1));
    const body = (await (await postTest(w, answersFor((await (await getTest(w)).json()) as TestGetRes))).json()) as TestPostRes;
    expect(body).toMatchObject({ passed: true, correct: 3, attemptsLeft: 0 });
    expect(workerRow(w)).toEqual({ test_state: 'passed', test_attempts: 2 });
  });

  it('attempt limit: after 2 failed tries the state is failed and there is no third try', async () => {
    const w = await registerWorker(app);
    await postTest(w, answersFor((await (await getTest(w)).json()) as TestGetRes, 2));
    const last = (await (await postTest(w, answersFor((await (await getTest(w)).json()) as TestGetRes, 1))).json()) as TestPostRes;
    expect(last).toMatchObject({ passed: false, attemptsLeft: 0 });
    expect(last.worker).toMatchObject({ testState: 'failed', testAttemptsLeft: 0 });
    expect(workerRow(w)).toEqual({ test_state: 'failed', test_attempts: 2 });

    const third = await getTest(w);
    expect(third.status).toBe(403);
    expect(((await third.json()) as { error: string }).error).toBe('no_attempts_left');
    expect((await postTest(w, [])).status).toBe(403);
    expect(rows<{ type: string }>("SELECT type FROM events WHERE type LIKE 'test.%' ORDER BY id").map((e) => e.type)).toEqual(['test.retry', 'test.failed']);
    // Failing never opens the task list.
    expect((await app.request('/api/worker/tasks', { headers: auth(w.token) })).status).toBe(403);
  });

  it('after passing, the test is closed (409) and cannot be taken again', async () => {
    const w = await registerWorker(app);
    await postTest(w, answersFor((await (await getTest(w)).json()) as TestGetRes));
    expect((await getTest(w)).status).toBe(409);
    expect((await postTest(w, [])).status).toBe(409);
    expect(workerRow(w).test_attempts).toBe(1);
  });

  it('cannot be posted before the questions were handed out', async () => {
    const w = await registerWorker(app);
    const guess = [...known.keys()].slice(0, 3).map((taskId) => ({ taskId, value: known.get(taskId)! }));
    expect((await postTest(w, guess)).status).toBe(409);
    expect(workerRow(w)).toEqual({ test_state: 'none', test_attempts: 0 });
  });

  it('refuses answers that are not exactly for the 3 questions handed out, without using up a try', async () => {
    const w = await registerWorker(app);
    const t = (await (await getTest(w)).json()) as TestGetRes;
    const good = answersFor(t);
    const otherId = [...known.keys()].find((id) => !t.questions.some((q) => q.id === id))!;
    const bad: unknown[] = [
      good.slice(0, 2), // one missing
      [...good, good[0]], // one extra
      [good[0], good[0], good[1]], // one twice
      [good[0], good[1], { taskId: otherId, value: known.get(otherId) }], // a question that was not handed out
      [good[0], good[1], 'x'],
      'nope',
      undefined,
    ];
    for (const answers of bad) expect((await postTest(w, answers)).status).toBe(400);
    expect(workerRow(w)).toEqual({ test_state: 'none', test_attempts: 0 });
    // The honest answers still pass afterwards.
    expect(((await (await postTest(w, good)).json()) as TestPostRes).passed).toBe(true);
  });

  it('refuses typed text (or any wrong kind of value) as a test answer, without using up a try', async () => {
    const w = await registerWorker(app);
    const t = (await (await getTest(w)).json()) as TestGetRes;
    for (const junk of ['yes', 'true', '1', '', null, { a: 1 }, [1]]) {
      for (let at = 0; at < 3; at++) {
        const answers = answersFor(t).map((a, i) => (i === at ? { ...a, value: junk } : a));
        expect((await postTest(w, answers)).status).toBe(400);
      }
    }
    expect(workerRow(w)).toEqual({ test_state: 'none', test_attempts: 0 });
    expect(rows<{ value: string | null }>('SELECT value FROM answers').every((a) => a.value === null)).toBe(true);
  });

  it('a blocked wallet cannot take the test', async () => {
    const w = await registerWorker(app);
    getDb().prepare("UPDATE workers SET blocked = 1, blocked_reason = 'Stopped.' WHERE id = ?").run(w.id);
    expect((await getTest(w)).status).toBe(403);
  });
});
