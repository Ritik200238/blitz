// Native-speaker questions (language) and sign-offs (purpose: 'signoff'): what an AI may send, who sees the task,
// and what the worker is told.
import { beforeEach, describe, expect, it } from 'vitest';
import { COINS, MAX_WORKER_LANGUAGES, SIGNOFF_DEADLINE, type TasksRes, type WorkerView } from '../../src/contract.ts';
import { expireOverdueAsks } from '../../src/flows/ask.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { auth, readyWorker } from '../accounts/helpers.ts';
import { addAnswer, app, ask, newClient, taskRow, YES, CHOICE } from './helpers.ts';

beforeEach(() => {
  resetDbForTests();
});

const base = { question: 'Does this Tamil line sound natural?', answerType: 'yes_no', maxPrice: YES };

const setLanguages = (token: string, languages: unknown) =>
  app.request('/api/worker/languages', {
    method: 'PUT',
    headers: { ...auth(token), 'content-type': 'application/json' },
    body: JSON.stringify({ languages }),
  });
const listIds = async (token: string) =>
  ((await (await app.request('/api/worker/tasks', { headers: auth(token) })).json()) as TasksRes).tasks.map((t) => t.id);

describe('asking for a language', () => {
  it('stores a known language and refuses an unknown one', async () => {
    const ai = newClient();
    const ok = await ask(ai, { ...base, language: 'ta' });
    expect(ok.status).toBe(202);
    expect(taskRow(ok.json.taskId as string).language).toBe('ta');
    const bad = await ask(ai, { ...base, language: 'klingon' });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBe('bad_language');
  });

  it('shows the task only to workers who speak it, and refuses a start from anyone else', async () => {
    const ai = newClient();
    const { json } = await ask(ai, { ...base, language: 'ta' });
    const taskId = json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });

    expect(await listIds(w.token)).not.toContain(taskId);
    const refused = await app.request(`/api/worker/tasks/${taskId}/start`, { method: 'POST', headers: auth(w.token) });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe('not_your_language');

    expect((await setLanguages(w.token, ['hi', 'ta'])).status).toBe(200);
    expect(await listIds(w.token)).toContain(taskId);
    const started = await app.request(`/api/worker/tasks/${taskId}/start`, { method: 'POST', headers: auth(w.token) });
    expect(started.status).toBe(200);
  });

  it('a question with no language is shown to everyone', async () => {
    const ai = newClient();
    const { json } = await ask(ai, base);
    const w = await readyWorker(app, { payLine: 'ready' });
    expect(await listIds(w.token)).toContain(json.taskId);
  });
});

describe('PUT /api/worker/languages', () => {
  it('saves the list without repeats and returns it on the worker view', async () => {
    const w = await readyWorker(app);
    const res = await setLanguages(w.token, ['ta', 'hi', 'ta']);
    expect(res.status).toBe(200);
    expect(((await res.json()) as WorkerView).languages).toEqual(['ta', 'hi']);
    const me = (await (await app.request('/api/worker/me', { headers: auth(w.token) })).json()) as WorkerView;
    expect(me.languages).toEqual(['ta', 'hi']);
  });

  it('refuses unknown languages, a non-list and too many', async () => {
    const w = await readyWorker(app);
    expect((await setLanguages(w.token, ['xx'])).status).toBe(400);
    expect((await setLanguages(w.token, 'hi')).status).toBe(400);
    const many = ['hi', 'ta', 'bn', 'mr', 'te', 'kn', 'ml', 'gu'].slice(0, MAX_WORKER_LANGUAGES + 1);
    expect((await setLanguages(w.token, many)).status).toBe(400);
    expect((await setLanguages(w.token, [])).status).toBe(200);
  });

  it('refuses names that only look like languages to JavaScript', async () => {
    const w = await readyWorker(app);
    expect((await setLanguages(w.token, ['constructor'])).status).toBe(400);
    expect((await setLanguages(w.token, ['toString', 'hi'])).status).toBe(400);
  });
});

describe('sign-offs', () => {
  const signoff = {
    question: 'An agent is about to send this refund note to an upset customer. OK to send?',
    context: 'Sorry for the delay. Your refund is on its way.',
    answerType: 'yes_no',
    maxPrice: YES,
    purpose: 'signoff',
    // This key has no people of its own, so it says strangers may decide (accounts/group.ts).
    pool: 'crowd',
  };

  it('uses the default deadline, and the worker sees purpose and the end time', async () => {
    const ai = newClient();
    const before = Date.now();
    const { status, json } = await ask(ai, signoff);
    expect(status).toBe(202);
    const row = taskRow(json.taskId as string);
    expect(row.purpose).toBe('signoff');
    const ttl = (row.expires_at as number) - (row.created_at as number);
    expect(ttl).toBe(SIGNOFF_DEADLINE.defaultSeconds * 1000);
    expect(row.created_at as number).toBeGreaterThanOrEqual(before);

    const w = await readyWorker(app, { payLine: 'ready' });
    const { tasks } = (await (await app.request('/api/worker/tasks', { headers: auth(w.token) })).json()) as TasksRes;
    const t = tasks.find((x) => x.id === json.taskId);
    expect(t).toMatchObject({ purpose: 'signoff', answerType: 'yes_no', expiresAt: row.expires_at, language: null });
  });

  it('takes a deadline inside the limits and refuses one outside', async () => {
    const ai = newClient();
    const ok = await ask(ai, { ...signoff, deadlineSeconds: 60 });
    expect(ok.status).toBe(202);
    const row = taskRow(ok.json.taskId as string);
    expect((row.expires_at as number) - (row.created_at as number)).toBe(60_000);
    for (const d of [SIGNOFF_DEADLINE.minSeconds - 1, SIGNOFF_DEADLINE.maxSeconds + 1, 1.5, '60']) {
      const bad = await ask(ai, { ...signoff, deadlineSeconds: d });
      expect(bad.status, String(d)).toBe(400);
      expect(bad.json.error).toBe('bad_deadline');
    }
  });

  it('must be yes/no, and only a sign-off has a deadline', async () => {
    const ai = newClient();
    const choice = await ask(ai, { ...signoff, answerType: 'choice', options: ['Send', 'Hold'], maxPrice: CHOICE });
    expect(choice.status).toBe(400);
    expect(choice.json.error).toBe('bad_purpose');
    const plain = await ask(ai, { ...base, deadlineSeconds: 60 });
    expect(plain.status).toBe(400);
    expect(plain.json.error).toBe('bad_deadline');
    const odd = await ask(ai, { ...base, purpose: 'vote' });
    expect(odd.status).toBe(400);
  });

  it('a 3-person sign-off that runs out of time pays the answers left waiting a screen-out fee', async () => {
    const ai = newClient();
    const { json } = await ask(ai, { ...signoff, workers: 3, deadlineSeconds: 30 });
    const taskId = json.taskId as string;
    const a = addAnswer(taskId, true, 'pending');
    const b = addAnswer(taskId, true, 'pending');
    getDb().prepare('UPDATE tasks SET expires_at = ? WHERE id = ?').run(Date.now() - 1, taskId);
    expireOverdueAsks();
    expect(taskRow(taskId).state).toBe('expired');
    for (const x of [a, b]) {
      expect(getDb().prepare('SELECT check_state, check_reason FROM answers WHERE id = ?').get(x.answerId)).toEqual({ check_state: 'failed', check_reason: 'screened_out' });
      const p = getDb().prepare('SELECT amount, payer FROM payments WHERE answer_id = ?').get(x.answerId);
      expect(p).toEqual({ amount: COINS.ckb.screenOutFee, payer: 'server' });
    }
  });

  it('a sign-off for one language goes only to its speakers', async () => {
    const ai = newClient();
    const { json } = await ask(ai, { ...signoff, language: 'hi' });
    const w = await readyWorker(app, { payLine: 'ready' });
    expect(await listIds(w.token)).not.toContain(json.taskId);
    await setLanguages(w.token, ['hi']);
    expect(await listIds(w.token)).toContain(json.taskId);
    expect(getDb().prepare('SELECT language, purpose FROM tasks WHERE id = ?').get(json.taskId)).toEqual({ language: 'hi', purpose: 'signoff' });
  });
});
