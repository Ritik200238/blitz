// The task list and starting a task.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAiClient } from '../../src/flows/ask.ts';
import { buildApp } from '../../src/app.ts';
import type { StartRes, TasksRes } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { START_CLAIM_MS } from '../../src/accounts/tasks.ts';
import { noteSync } from '../../src/accounts/presence.ts';
import { addTask, answer, auth, goOnline, listTaskIds, readyWorker, registerWorker, row, start, type App } from './helpers.ts';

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

const tasksRes = (token: string) => app.request('/api/worker/tasks', { headers: auth(token) });
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

describe('GET /api/worker/tasks: who may see it', () => {
  it('needs a session', async () => {
    expect((await app.request('/api/worker/tasks')).status).toBe(401);
  });
  it('403 until the test is passed', async () => {
    const w = await registerWorker(app);
    const res = await tasksRes(w.token);
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe('test_required');
  });
  it('403 for a blocked wallet, with the reason', async () => {
    const w = await readyWorker(app);
    getDb().prepare("UPDATE workers SET blocked = 1, blocked_reason = 'Stopped for now.' WHERE id = ?").run(w.id);
    const res = await tasksRes(w.token);
    expect(res.status).toBe(403);
    expect((await res.json()) as object).toMatchObject({ error: 'blocked', message: 'Stopped for now.' });
  });
  it('503 while the app is paused, and works again after', async () => {
    const w = await readyWorker(app);
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    expect((await tasksRes(w.token)).status).toBe(503);
    getDb().prepare("UPDATE settings SET value = '0' WHERE key = 'paused'").run();
    expect((await tasksRes(w.token)).status).toBe(200);
  });
});

describe('GET /api/worker/tasks: what is in it', () => {
  it('lists open platform and AI tasks with price, type and time estimate, and nothing that gives the kind away', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const p = addTask({ kind: 'platform', type: 'choice', options: ['Red', 'Green'], price: 400_000_000 });
    const a = addTask({ kind: 'ai', type: 'number', price: 500_000_000, aiGuess: 7 });
    const res = await tasksRes(w.token);
    const text = await res.text();
    const { tasks } = JSON.parse(text) as TasksRes;
    expect(tasks.map((t) => t.id).sort()).toEqual([p, a].sort());
    expect(tasks.find((t) => t.id === p)).toEqual({
      id: p,
      question: expect.any(String),
      context: null,
      answerType: 'choice',
      options: ['Red', 'Green'],
      price: 400_000_000,
      estSeconds: 10,
      hourlyUsd: expect.anything(),
      applyFirst: false,
      applied: false,
      picked: false,
      job: null,
      workersNeeded: 1,
      fromAi: false,
      language: null,
      purpose: 'question',
      expiresAt: null,
      photo: false,
      near: null,
      panel: false,
      optionLinks: null,
      askReason: false,
      format: null,
      image: null,
      optionImages: null,
      glance: false,
      level: 1,
    });
    expect(tasks.find((t) => t.id === a)).toMatchObject({ answerType: 'number', options: null, price: 500_000_000, estSeconds: 15 });
    // No kind, no AI guess, no known answer, no state.
    expect(text).not.toMatch(/kind|guess|known|"answer"|"state"|"result"|platform|golden/i);
  });

  it('never lists test questions', async () => {
    const w = await readyWorker(app);
    addTask({ kind: 'test', known: true });
    const p = addTask();
    expect(await listTaskIds(app, w)).toEqual([p]);
  });

  it('hides tasks that are closed or past their expiry', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    noteSync(w.id, T0 + 60_000); // still online when the clock moves on below
    const open = addTask();
    const expired = addTask({ kind: 'ai', expiresAt: T0 - 1 });
    const later = addTask({ kind: 'ai', expiresAt: T0 + 60_000 });
    for (const state of ['answered', 'settled', 'expired', 'cancelled', 'no_agreement']) {
      getDb().prepare('UPDATE tasks SET state = ? WHERE id = ?').run(state, addTask());
    }
    expect((await listTaskIds(app, w)).sort()).toEqual([open, later].sort());
    expect(expired).toBeTruthy();
    vi.setSystemTime(T0 + 60_000);
    expect(await listTaskIds(app, w)).toEqual([open]);
  });

  it("shows an AI's question only to a worker it can pay now: pay line ready, wallet connected, page open", async () => {
    const own = addTask({ kind: 'platform' });
    const ai = addTask({ kind: 'ai' });
    const notReady = await readyWorker(app, { payLine: 'opening' });
    expect(await listTaskIds(app, notReady)).toEqual([own]);
    expect((await start(app, notReady, ai)).status).toBe(409);

    const w = await readyWorker(app, { payLine: 'ready' });
    expect((await listTaskIds(app, w)).sort()).toEqual([own, ai].sort());
    getDb().prepare('UPDATE workers SET hub_connected = 0 WHERE id = ?').run(w.id);
    expect(await listTaskIds(app, w)).toEqual([own]);
    const startRes = await start(app, w, ai);
    expect(startRes.status).toBe(409);
    expect(((await startRes.json()) as { error: string }).error).toBe('cannot_pay_you_yet');

    getDb().prepare('UPDATE workers SET hub_connected = 1 WHERE id = ?').run(w.id);
    vi.setSystemTime(T0 + 31_000); // no sync for 31 s: the page is gone
    expect(await listTaskIds(app, w)).toEqual([own]);
    goOnline(w);
    expect((await listTaskIds(app, w)).sort()).toEqual([own, ai].sort());
    expect((await start(app, w, ai)).status).toBe(200);
  });

  it('says which tasks an AI asked; hidden checks look exactly like our own tasks', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    const own = addTask({ kind: 'platform' });
    const ai = addTask({ kind: 'ai' });
    const check = addTask({ kind: 'golden', known: true });
    const { tasks } = (await (await tasksRes(w.token)).json()) as TasksRes;
    const fromAi = Object.fromEntries(tasks.map((t) => [t.id, t.fromAi]));
    expect(fromAi).toEqual({ [own]: false, [ai]: true, [check]: false });
  });

  it("our demo worker sees only our demo AI's questions: never a paying AI's, our own tasks, or hidden checks", async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    getDb().prepare('UPDATE workers SET is_demo = 1 WHERE id = ?').run(w.id);
    const demoAi = createAiClient('Demo AI', { isDemo: true }).id;
    const payingAi = createAiClient('Paying customer').id;
    const own = addTask({ kind: 'platform' });
    const ai = addTask({ kind: 'ai' });
    const paying = addTask({ kind: 'ai' });
    const check = addTask({ kind: 'golden', known: true });
    getDb().prepare('UPDATE tasks SET ai_client_id = ? WHERE id = ?').run(demoAi, ai);
    getDb().prepare('UPDATE tasks SET ai_client_id = ? WHERE id = ?').run(payingAi, paying);
    expect(await listTaskIds(app, w)).toEqual([ai]);
    for (const t of [own, paying, check]) expect(await errorOf(await start(app, w, t))).toBe('not_for_demo');
    // A real person still gets the paying AI's question.
    const person = await readyWorker(app, { payLine: 'ready' });
    expect(await listTaskIds(app, person)).toContain(paying);
    expect((await start(app, w, ai)).status).toBe(200);
    getDb().prepare('UPDATE workers SET hub_connected = 0 WHERE id = ?').run(w.id);
    expect(await listTaskIds(app, w)).toEqual([]);
  });

  it('hides a task once I have answered it', async () => {
    const w = await readyWorker(app);
    const a = addTask({ workers: 3 });
    const b = addTask({ workers: 3 });
    await answer(app, w, a, true);
    expect(await listTaskIds(app, w)).toEqual([b]);
  });

  it('keeps showing a task I have started but not answered', async () => {
    const w = await readyWorker(app);
    const a = addTask();
    expect((await start(app, w, a)).status).toBe(200);
    expect(await listTaskIds(app, w)).toEqual([a]);
  });

  it('single-worker task: hidden from others while someone started it in the last 5 minutes, shown again after', async () => {
    const [w1, w2] = [await readyWorker(app), await readyWorker(app)];
    const t = addTask();
    expect(await listTaskIds(app, w2)).toEqual([t]);
    await start(app, w1, t);
    expect(await listTaskIds(app, w2)).toEqual([]);
    expect(await listTaskIds(app, w1)).toEqual([t]);

    vi.setSystemTime(T0 + START_CLAIM_MS - 1);
    expect(await listTaskIds(app, w2)).toEqual([]);
    vi.setSystemTime(T0 + START_CLAIM_MS);
    expect(await listTaskIds(app, w2)).toEqual([t]);
  });

  it('single-worker task: gone for everyone once another worker answered it', async () => {
    const [w1, w2] = [await readyWorker(app), await readyWorker(app)];
    const t = addTask();
    await answer(app, w1, t, true);
    expect(await listTaskIds(app, w2)).toEqual([]);
    expect(await listTaskIds(app, w1)).toEqual([]);
  });

  it('3-worker task: shown until 3 workers are on it', async () => {
    const ws = [await readyWorker(app), await readyWorker(app), await readyWorker(app), await readyWorker(app)];
    const t = addTask({ workers: 3 });
    await start(app, ws[0]!, t);
    await start(app, ws[1]!, t);
    expect(await listTaskIds(app, ws[3]!)).toEqual([t]);
    await start(app, ws[2]!, t);
    expect(await listTaskIds(app, ws[3]!)).toEqual([]);
    // The three who started still see it.
    expect(await listTaskIds(app, ws[2]!)).toEqual([t]);
  });
});

describe('hidden checks in the list', () => {
  const setup = async (platform: number, golden: number) => {
    const w = await readyWorker(app);
    const real = Array.from({ length: platform }, () => addTask());
    const hidden = Array.from({ length: golden }, () => addTask({ kind: 'golden', known: true }));
    return { w, real, hidden };
  };

  it('mixes in about 1 hidden check per 4 normal tasks', async () => {
    const { w, hidden } = await setup(8, 10);
    const ids = await listTaskIds(app, w);
    expect(ids).toHaveLength(10);
    expect(ids.filter((id) => hidden.includes(id))).toHaveLength(2);
  });

  it('the list order secret is made once and kept, not written again on every list', async () => {
    const { w } = await setup(8, 10);
    const first = await listTaskIds(app, w);
    const salt = getDb().prepare("SELECT value FROM settings WHERE key = 'mix_salt'").get();
    expect(salt).toBeDefined();
    getDb().prepare("DELETE FROM settings WHERE key = 'mix_salt'").run();
    expect(await listTaskIds(app, w)).toEqual(first); // read from memory: same order, nothing written
    expect(getDb().prepare("SELECT value FROM settings WHERE key = 'mix_salt'").get()).toBeUndefined();
  });

  it('a hidden check looks exactly like a normal task', async () => {
    const { w, hidden } = await setup(4, 3);
    const { tasks } = (await (await tasksRes(w.token)).json()) as TasksRes;
    const check = tasks.find((t) => hidden.includes(t.id))!;
    const normal = tasks.find((t) => !hidden.includes(t.id))!;
    expect(Object.keys(check)).toEqual(Object.keys(normal));
    expect({ ...check, id: '', question: '' }).toEqual({ ...normal, id: '', question: '' });
  });

  it('polling again gives exactly the same list (no reshuffle)', async () => {
    const { w } = await setup(12, 10);
    const first = await listTaskIds(app, w);
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(T0 + (i + 1) * 2000);
      expect(await listTaskIds(app, w)).toEqual(first);
    }
  });

  it('never lists a hidden check that has no known answer', async () => {
    const w = await readyWorker(app);
    const broken = addTask({ kind: 'golden' });
    addTask();
    expect(await listTaskIds(app, w)).not.toContain(broken);
  });

  it('a hidden check is not taken away by other workers: everyone gets it once', async () => {
    const [w1, w2] = [await readyWorker(app), await readyWorker(app)];
    const g = addTask({ kind: 'golden', known: true });
    await answer(app, w1, g, true);
    expect(await listTaskIds(app, w1)).toEqual([]);
    expect(await listTaskIds(app, w2)).toEqual([g]);
    expect(row<{ state: string }>('SELECT state FROM tasks WHERE id = ?', g).state).toBe('open');
  });

  it('within 6 normal answers in a row, a hidden check is the top task', async () => {
    const { w, real, hidden } = await setup(12, 10);
    let list = await listTaskIds(app, w);
    let done = 0;
    while (done < 6 && !(done > 0 && hidden.includes(list[0]!))) {
      vi.setSystemTime(T0 + (done + 1) * 1000);
      const next = list.find((id) => real.includes(id))!;
      await answer(app, w, next, true);
      done += 1;
      list = await listTaskIds(app, w);
    }
    expect(hidden).toContain(list[0]);
    // Answering it resets the round: the top is whatever the stable order says, and the list is the same minus that check.
    vi.setSystemTime(T0 + 10_000);
    const top = list[0]!;
    await answer(app, w, top, true);
    const after = await listTaskIds(app, w);
    expect(after).not.toContain(top);
  });
});

describe('POST /api/worker/tasks/:id/start', () => {
  it('creates the answers row as started and returns the start time', async () => {
    const w = await readyWorker(app);
    const t = addTask();
    const res = await start(app, w, t);
    expect(res.status).toBe(200);
    expect((await res.json()) as StartRes).toEqual({ startedAt: T0 });
    expect(row<object>('SELECT check_state, value, started_at, submitted_at FROM answers WHERE task_id = ? AND worker_id = ?', t, w.id)).toEqual({
      check_state: 'started',
      value: null,
      started_at: T0,
      submitted_at: null,
    });
  });

  it('starting again soon keeps the first start time; coming back after a long break counts from the new start', async () => {
    const w = await readyWorker(app);
    const t = addTask();
    await start(app, w, t);
    vi.setSystemTime(T0 + 30_000);
    expect((await (await start(app, w, t)).json()) as StartRes).toEqual({ startedAt: T0 });
    vi.setSystemTime(T0 + START_CLAIM_MS + 1);
    expect((await (await start(app, w, t)).json()) as StartRes).toEqual({ startedAt: T0 + START_CLAIM_MS + 1 });
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM answers').n).toBe(1);
  });

  it('same rules as the list: session, test passed, not blocked, not paused', async () => {
    const t = addTask();
    expect((await app.request(`/api/worker/tasks/${t}/start`, { method: 'POST' })).status).toBe(401);
    const fresh = await registerWorker(app);
    expect((await start(app, fresh, t)).status).toBe(403);
    const w = await readyWorker(app);
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    expect((await start(app, w, t)).status).toBe(503);
    getDb().prepare("UPDATE settings SET value = '0' WHERE key = 'paused'").run();
    getDb().prepare('UPDATE workers SET blocked = 1 WHERE id = ?').run(w.id);
    expect((await start(app, w, t)).status).toBe(403);
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM answers').n).toBe(0);
  });

  it('404 for a task that does not exist, and for a test question', async () => {
    const w = await readyWorker(app);
    expect((await start(app, w, 't_nope')).status).toBe(404);
    expect((await start(app, w, addTask({ kind: 'test', known: true }))).status).toBe(404);
  });

  it('409 for a closed or expired task, and for one I already answered', async () => {
    const w = await readyWorker(app);
    const closed = addTask();
    getDb().prepare("UPDATE tasks SET state = 'answered' WHERE id = ?").run(closed);
    expect(await errorOf(await start(app, w, closed))).toBe('task_closed');
    expect(await errorOf(await start(app, w, addTask({ kind: 'ai', expiresAt: T0 })))).toBe('task_closed');
    const mine = addTask({ workers: 3 });
    await answer(app, w, mine, true);
    expect(await errorOf(await start(app, w, mine))).toBe('already_answered');
  });

  it('409 task_taken when another worker holds a single-worker task; free again after 5 minutes', async () => {
    const [w1, w2] = [await readyWorker(app), await readyWorker(app)];
    const t = addTask();
    await start(app, w1, t);
    const res = await start(app, w2, t);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe('task_taken');
    vi.setSystemTime(T0 + START_CLAIM_MS);
    expect((await start(app, w2, t)).status).toBe(200);
    // Now w2 holds it, so w1 (whose hold ran out) cannot simply take it back.
    expect((await start(app, w1, t)).status).toBe(409);
  });

  it('a hidden check can be started by any number of workers at once', async () => {
    const ws = [await readyWorker(app), await readyWorker(app), await readyWorker(app)];
    const g = addTask({ kind: 'golden', known: true });
    for (const w of ws) expect((await start(app, w, g)).status).toBe(200);
  });
});

describe('tasks in another coin', () => {
  it('are not listed and cannot be started: their price is in a coin this site does not pay in', async () => {
    const w = await readyWorker(app);
    goOnline(w);
    const mine = addTask();
    const other = addTask();
    getDb().prepare("UPDATE tasks SET coin = 'rusd' WHERE id = ?").run(other);
    const ids = await listTaskIds(app, w);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(other);
    const res = await start(app, w, other);
    expect(res.status).toBe(409);
  });
});
