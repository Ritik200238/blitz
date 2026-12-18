// An account's own people (accounts/group.ts, AskReq.pool), private receipts and reports (flows/reports.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { config } from '../../src/config.ts';
import { readyWorker } from '../accounts/helpers.ts';
import { app, ask, call, newClient, YES, type Client } from './helpers.ts';

beforeEach(() => resetDbForTests());
afterEach(() => vi.useRealTimers());

type W = Awaited<ReturnType<typeof readyWorker>>;
const bearer = (w: W) => ({ authorization: `Bearer ${w.token}`, 'content-type': 'application/json' });
const signoff = { question: 'OK to send this refund note to the customer?', answerType: 'yes_no', maxPrice: YES, purpose: 'signoff' };
const question = { question: 'Is this greeting natural?', answerType: 'yes_no', maxPrice: YES };

async function invite(ai: Client, body: object = {}) {
  const r = await call('POST', '/my-people/invites', ai.headers, body);
  expect(r.status).toBe(201);
  return (await r.json()) as { code: string; url: string };
}
const joinGroup = (w: W, code: string) => app.request(`/api/worker/join/${code}`, { method: 'POST', headers: bearer(w) });
const tasksOf = async (w: W) => ((await (await app.request('/api/worker/tasks', { headers: bearer(w) })).json()) as { tasks: { id: string }[] }).tasks.map((t) => t.id);
const worker = () => readyWorker(app, { payLine: 'ready' });

describe('invite links', () => {
  it('brings a person in, shows who asked, and can be revoked', async () => {
    const ai = newClient('Acme support');
    const w = await worker();
    const { code, url } = await invite(ai);
    expect(url).toBe(`${config.SITE_URL}/join/${code}`);
    expect(await (await app.request(`/api/worker/join/${code}`, { headers: bearer(w) })).json()).toEqual({ name: 'Acme support', already: false });
    expect((await joinGroup(w, code)).status).toBe(200);
    expect(((await (await call('GET', '/my-people', ai.headers)).json()) as { people: unknown[] }).people).toHaveLength(1);
    expect((await call('DELETE', `/my-people/invites/${code}`, ai.headers)).status).toBe(200);
    expect((await joinGroup(await worker(), code)).status).toBe(404);
  });
  it('stops at its number of uses, and a stranger cannot guess one', async () => {
    const ai = newClient();
    const { code } = await invite(ai, { maxUses: 1 });
    expect((await joinGroup(await worker(), code)).status).toBe(200);
    expect((await joinGroup(await worker(), code)).status).toBe(404);
    expect((await joinGroup(await worker(), 'AAAAAAAAAAAAAAAA')).status).toBe(404);
  });
});

describe('who a question goes to', () => {
  it('a sign-off with no people of its own must say crowd', async () => {
    const ai = newClient();
    const no = await ask(ai, signoff);
    expect(no.status).toBe(422);
    expect(no.json.error).toBe('signoff_needs_pool');
    expect((await ask(ai, { ...signoff, pool: 'crowd' })).status).toBe(202);
    expect((await ask(newClient('Trying', true), signoff)).status).toBe(202);
  });
  it('mine: a stranger never sees it and cannot start it, a member can', async () => {
    const ai = newClient();
    const [mine, stranger] = [await worker(), await worker()];
    await joinGroup(mine, (await invite(ai)).code);
    const { json } = await ask(ai, signoff);
    expect(json.pool).toBe('mine');
    expect(await tasksOf(mine)).toContain(json.taskId);
    expect(await tasksOf(stranger)).not.toContain(json.taskId);
    expect((await app.request(`/api/worker/tasks/${json.taskId}/start`, { method: 'POST', headers: bearer(stranger) })).status).toBe(409);
    expect((await app.request(`/api/worker/tasks/${json.taskId}/start`, { method: 'POST', headers: bearer(mine) })).status).toBe(200);
  });
  it('a group question cannot take applications, and cannot be reported from outside', async () => {
    const ai = newClient();
    const [mine, stranger] = [await worker(), await worker()];
    await joinGroup(mine, (await invite(ai)).code);
    const { setTextTasksForTests } = await import('../../src/flows/work.ts');
    setTextTasksForTests(true);
    const { setPrepaid, grantBalance } = await import('../../src/flows/prepaid.ts');
    setPrepaid(ai.id, true);
    grantBalance(ai.id, 100, null);
    const r = await ask(ai, { question: 'Write two lines about our refund policy.', answerType: 'text', maxPrice: 6e8, applyFirst: true, pool: 'mine' });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('bad_pool');
    const { json } = await ask(ai, { ...question, pool: 'mine' });
    const report = await app.request(`/api/worker/tasks/${json.taskId}/report`, { method: 'POST', headers: bearer(stranger), body: JSON.stringify({ reason: 'x' }) });
    expect(report.status).toBe(404);
  });
  it('taking a person out takes the question away, and closes every step on it', async () => {
    const ai = newClient();
    const mine = await worker();
    await joinGroup(mine, (await invite(ai)).code);
    const { json } = await ask(ai, { ...question, pool: 'mine' });
    const step = (name: string, body = {}) => app.request(`/api/worker/tasks/${json.taskId}/${name}`, { method: 'POST', headers: bearer(mine), body: JSON.stringify(body) });
    expect((await step('start')).status).toBe(200);
    const person = ((await (await call('GET', '/my-people', ai.headers)).json()) as { people: { id: string }[] }).people[0]!.id;
    expect((await call('DELETE', `/my-people/${person}`, ai.headers)).status).toBe(200);
    expect(await tasksOf(mine)).not.toContain(json.taskId);
    expect((await step('start')).status).toBe(409);
    expect((await step('answer', { value: true })).status).toBe(409);
  });
  it('a replayed ask says the same pool', async () => {
    const ai = newClient();
    await joinGroup(await worker(), (await invite(ai)).code);
    const body = { ...question, pool: 'mine', idempotencyKey: 'replay-key-1' };
    expect((await ask(ai, body)).json.pool).toBe('mine');
    expect((await ask(ai, body)).json).toMatchObject({ repeat: true, pool: 'mine' });
  });
  it('mine with nobody joined is refused', async () => {
    const r = await ask(newClient(), { ...question, pool: 'mine' });
    expect(r.json.error).toBe('no_people');
  });
  it('mine_then_crowd: strangers only after the wait', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ai = newClient();
    const [mine, stranger] = [await worker(), await worker()];
    await joinGroup(mine, (await invite(ai)).code);
    const { json } = await ask(ai, { ...question, pool: 'mine_then_crowd', crowdAfterSeconds: 60 });
    expect(await tasksOf(stranger)).not.toContain(json.taskId);
    vi.advanceTimersByTime(61_000);
    // The page syncs again, as an open page does.
    await app.request('/api/worker/sync', { method: 'POST', headers: bearer(stranger), body: JSON.stringify({ hubConnected: true, payLine: null, settled: [] }) });
    expect(await tasksOf(stranger)).toContain(json.taskId);
  });
});

describe('private receipts', () => {
  const paidReceipt = (taskId: string, workerId: string) => {
    const db = getDb();
    db.prepare("INSERT INTO answers (id, task_id, worker_id, value, check_state, started_at, submitted_at) VALUES ('a_1', ?, ?, 'true', 'passed', 1, 2)").run(taskId, workerId);
    db.prepare("INSERT INTO payments (id, answer_id, worker_id, task_id, payer, amount, state, created_at, paid_at, invoice, payment_hash, preimage, iv, ciphertext) VALUES ('p_1', 'a_1', ?, ?, 'ai', 1, 'paid', 1, 2, 'x', '0x01', '0x02', '00', '00')").run(workerId, taskId);
  };
  const get = async (headers: Record<string, string> = {}) =>
    (await (await app.request('/api/receipts/p_1', { headers })).json()) as { payment: Record<string, unknown>; proof: unknown };
  const listed = async () => ((await (await app.request('/api/receipts')).json()) as { receipts: unknown[] }).receipts;

  it('a real key: strangers see no question, answer or proof; the person paid and the asker do', async () => {
    const ai = newClient();
    const w = await worker();
    const { json } = await ask(ai, question);
    const workerId = (getDb().prepare('SELECT id FROM workers').get() as { id: string }).id;
    paidReceipt(json.taskId as string, workerId);
    const seen = await get();
    expect(seen.payment).toMatchObject({ private: true, question: '', answer: '' });
    expect(seen.proof).toBeNull();
    expect(JSON.stringify(seen)).not.toContain('greeting');
    expect(await listed()).toHaveLength(0);
    expect((await get(bearer(w))).payment.question).toBe(question.question);
    expect((await get(ai.headers)).payment.question).toBe(question.question);
    expect((await get(newClient('Other').headers)).payment.question).toBe('');
  });
  it('public: true shows it, and a free test key is public by default', async () => {
    for (const free of [false, true]) {
      resetDbForTests();
      const ai = newClient('k', free);
      await worker();
      const { json } = await ask(ai, free ? question : { ...question, public: true });
      paidReceipt(json.taskId as string, (getDb().prepare('SELECT id FROM workers').get() as { id: string }).id);
      expect((await get()).payment.question).toBe(question.question);
      expect(await listed()).toHaveLength(1);
    }
  });
});

describe('what there is to earn, without signing in', () => {
  it('shows public AI questions only, never a private, group or own one', async () => {
    const real = newClient();
    await joinGroup(await worker(), (await invite(real)).code);
    await ask(real, { ...question, question: 'Secret roadmap wording?' });
    await ask(real, { ...question, question: 'Group only wording?', pool: 'mine', public: true });
    await ask(real, { ...question, question: 'Open to see wording?', public: true });
    getDb().prepare("INSERT INTO tasks (id, kind, question, answer_type, price, workers_needed, state, created_at, coin) VALUES ('t_own', 'platform', 'Our own starter task?', 'yes_no', 5, 1, 'open', 1, 'ckb')").run();
    const res = (await (await app.request('/api/open-tasks')).json()) as { open: number; questions: { question: string }[] };
    expect(res.questions.map((q) => q.question)).toEqual(['Open to see wording?']);
    expect(res.open).toBe(3);
    expect(JSON.stringify(res)).not.toMatch(/Secret|Group only|starter/);
  });
});

describe('reports', () => {
  it('a hidden check answers a report exactly as a real task does', async () => {
    const w = await worker();
    const db = getDb();
    db.prepare("INSERT INTO tasks (id, kind, question, answer_type, price, workers_needed, state, created_at, coin) VALUES ('t_check', 'golden', 'Is water wet?', 'yes_no', 1, 1, 'open', 1, 'ckb')").run();
    const report = () => app.request('/api/worker/tasks/t_check/report', { method: 'POST', headers: bearer(w), body: JSON.stringify({ reason: 'x' }) });
    expect((await report()).status).toBe(201);
    expect((await report()).status).toBe(404);
  });
  it('a task hidden by reports stays with a person already on it', async () => {
    const ai = newClient();
    const { json } = await ask(ai, { ...question, workers: 3 });
    const people = [await worker(), await worker(), await worker(), await worker()];
    const post = (w: W, name: string, body = {}) => app.request(`/api/worker/tasks/${json.taskId}/${name}`, { method: 'POST', headers: bearer(w), body: JSON.stringify(body) });
    expect((await post(people[0]!, 'start')).status).toBe(200);
    for (const w of people.slice(1)) await post(w, 'report', { reason: 'no' });
    expect(await tasksOf(people[0]!)).toContain(json.taskId);
  });

  it('a report hides the task from that person at once, and from everyone at three', async () => {
    const ai = newClient();
    const { json } = await ask(ai, question);
    const people = [await worker(), await worker(), await worker(), await worker()];
    const report = (w: W) => app.request(`/api/worker/tasks/${json.taskId}/report`, { method: 'POST', headers: bearer(w), body: JSON.stringify({ reason: 'This looks like a scam.' }) });
    expect((await report(people[0]!)).status).toBe(201);
    expect(await tasksOf(people[0]!)).not.toContain(json.taskId);
    expect(await tasksOf(people[3]!)).toContain(json.taskId);
    await report(people[1]!);
    await report(people[2]!);
    expect(await tasksOf(people[3]!)).not.toContain(json.taskId);
    config.ADMIN_PASSWORD = 'test-admin-password';
    const admin = { authorization: 'Bearer test-admin-password' };
    const list = (await (await app.request('/api/admin/reported', { headers: admin })).json()) as { tasks: { reports: number; hidden: boolean }[] };
    expect(list.tasks[0]).toMatchObject({ reports: 3, hidden: true });
    expect((await app.request(`/api/admin/reported/${json.taskId}/restore`, { method: 'POST', headers: admin })).status).toBe(200);
    expect(await tasksOf(people[3]!)).toContain(json.taskId);
  });
});
