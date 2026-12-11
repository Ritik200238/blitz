// "Buy until sure", end to end inside the engine: an AI asks with needConfidence, people answer through the
// worker API, and the question stops as soon as the answers are sure enough (or the budget is used up).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { ASK_LIMITS, FREE_KEY_SURE_WAIT_S } from '../../src/flows/ask.ts';
import { grantBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { setTooFastForTests, TOO_FAST_BLOCK_MESSAGE } from '../../src/accounts/tasks.ts';
import { skillsFor, skillsView } from '../../src/accounts/skills.ts';
import { paymentView } from '../../src/accounts/views.ts';
import { SKILL_RULES, TOO_FAST } from '../../src/contract.ts';
import { addTask, answer, answerRaw, listTaskIds, readyWorker, start, type TestWorker } from '../accounts/helpers.ts';
import { app, ask, events, newClient, status, taskRow, YES, type Client } from './helpers.ts';

const T0 = 1_800_000_000_000;
let ai: Client;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  resetDbForTests();
  ai = newClient();
  setPrepaid(ai.id, true);
  grantBalance(ai.id, 1000, 'test');
});
afterEach(() => {
  setTooFastForTests(false);
  vi.useRealTimers();
});

const q = { question: 'Is this sentence natural Spanish?', answerType: 'yes_no', maxPrice: YES, coin: 'ckb' };
const people = (n: number) => Promise.all(Array.from({ length: n }, () => readyWorker(app, { payLine: 'ready' })));
const checks = (t: string) =>
  (getDb().prepare('SELECT check_state, check_reason FROM answers WHERE task_id = ? ORDER BY submitted_at, rowid').all(t) as { check_state: string; check_reason: string | null }[]).map(
    (a) => a.check_reason ?? a.check_state,
  );

describe('asking with needConfidence', () => {
  it('starts with the fewest people that could be enough and says the most it may take', async () => {
    const r = await ask(ai, { ...q, needConfidence: 0.85, maxBudget: 5 * YES });
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ price: YES, workers: 2, needConfidence: 0.85, maxWorkers: 5, fee: 0 });
    expect(taskRow(r.json.taskId as string)).toMatchObject({ workers_needed: 1, need_confidence: 0.85, max_workers: 5, answers_wanted: 2 });
  });
  it('a free test key waits 3 minutes by default, not half an hour; its own deadline still wins', async () => {
    const free = newClient('Free', true);
    setPrepaid(free.id, true);
    grantBalance(free.id, 100, 'test');
    const expiry = (t: string) => (taskRow(t) as { expires_at: number }).expires_at - T0;
    const a = (await ask(free, { ...q, needConfidence: 0.9 })).json.taskId as string;
    expect(expiry(a)).toBe(FREE_KEY_SURE_WAIT_S * 1000);
    const b = (await ask(free, { ...q, needConfidence: 0.9, deadlineSeconds: 600 })).json.taskId as string;
    expect(expiry(b)).toBe(600_000);
    const c = (await ask(ai, { ...q, needConfidence: 0.9 })).json.taskId as string;
    expect(expiry(c)).toBe(ASK_LIMITS.ttlMs);
    // A plain question from the free key keeps the usual wait.
    const d = (await ask(free, q)).json.taskId as string;
    expect(expiry(d)).toBe(ASK_LIMITS.ttlMs);
  });
  it('without maxBudget: up to the most people we ever ask, at maxPrice each', async () => {
    expect((await ask(ai, { ...q, needConfidence: 0.7 })).json).toMatchObject({ workers: 1, maxWorkers: 7 });
  });
  it('refuses a budget that does not pay for one person', async () => {
    const r = await ask(ai, { ...q, needConfidence: 0.9, maxBudget: YES - 1 });
    expect(r.status).toBe(422);
    expect(r.json).toMatchObject({ error: 'budget_too_low', price: YES });
  });
  it.each([
    [{ needConfidence: 0.5 }, 'bad_confidence'],
    [{ needConfidence: 1 }, 'bad_confidence'],
    [{ needConfidence: '0.9' }, 'bad_confidence'],
    [{ needConfidence: 0.9, workers: 3 }, 'bad_confidence'],
    [{ needConfidence: 0.9, purpose: 'signoff' }, 'bad_confidence'],
    [{ maxBudget: 5 * YES }, 'bad_budget'],
    [{ needConfidence: 0.9, maxBudget: 1.5 }, 'bad_budget'],
    [{ idempotencyKey: 'short' }, 'bad_idempotency_key'],
    [{ idempotencyKey: 'has spaces in it' }, 'bad_idempotency_key'],
    [{ dryRun: 'yes' }, 'bad_dry_run'],
  ])('refuses %j', async (extra, error) => {
    const r = await ask(ai, { ...q, ...extra });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe(error);
  });
  it('holds the whole budget of a prepaid key, so it can never spend more than it has', async () => {
    const poor = newClient('poor');
    setPrepaid(poor.id, true);
    grantBalance(poor.id, (3 * YES) / 100_000_000, 'test');
    expect((await ask(poor, { ...q, needConfidence: 0.9, maxBudget: 3 * YES })).status).toBe(202);
    expect((await ask(poor, q)).status).toBe(402);
    const r = await ask(poor, { ...q, needConfidence: 0.9, maxBudget: 4 * YES });
    expect(r.status).toBe(402);
  });
});

describe('dryRun: what it would cost', () => {
  it('asks nobody and stores nothing', async () => {
    const r = await ask(ai, { ...q, needConfidence: 0.95, maxBudget: 4 * YES, dryRun: true });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ dryRun: true, price: YES, fee: 0, minWorkers: 3, maxWorkers: 4, minCost: 3 * YES, maxCost: 4 * YES });
    expect(r.json.estimate).toBeTruthy();
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });
  });
  it('a plain 3-person question: 3 at least, 5 when they disagree, but never more than 3 paid', async () => {
    expect((await ask(ai, { ...q, workers: 3, dryRun: true })).json).toMatchObject({ minWorkers: 3, maxWorkers: 5, minCost: 3 * YES, maxCost: 3 * YES });
    expect((await ask(ai, { ...q, dryRun: true })).json).toMatchObject({ minWorkers: 1, maxWorkers: 1, maxCost: YES });
  });
});

describe('idempotencyKey: a retried call', () => {
  it('gets the first question back and creates no second one', async () => {
    const first = await ask(ai, { ...q, idempotencyKey: 'order-12345' });
    const again = await ask(ai, { ...q, idempotencyKey: 'order-12345' });
    expect(again.status).toBe(202);
    expect(again.json).toMatchObject({ taskId: first.json.taskId, repeat: true, price: YES });
    expect(first.json.repeat).toBeUndefined();
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 1 });
    expect(events('ask.created')).toHaveLength(1);
  });
  it('another AI using the same key gets its own question', async () => {
    const other = newClient('other');
    const a = await ask(ai, { ...q, idempotencyKey: 'order-12345' });
    const b = await ask(other, { ...q, idempotencyKey: 'order-12345' });
    expect(b.json.taskId).not.toBe(a.json.taskId);
  });
});

describe('people answer until it is sure', () => {
  const asked = async (need: number, budgetPeople: number) => (await ask(ai, { ...q, needConfidence: need, maxBudget: budgetPeople * YES })).json.taskId as string;

  it('two who agree are enough for 0.85: both are paid, and the AI is told how sure', async () => {
    const [a, b, c] = await people(3);
    const t = await asked(0.85, 5);
    expect((await answer(app, a!, t, true)).check).toBe('pending');
    expect((await status(ai, t)).json).toMatchObject({ status: 'waiting', answers: 1, needed: 2 });
    expect((await answer(app, b!, t, true)).check).toBe('passed');
    expect(checks(t)).toEqual(['passed', 'passed']);
    expect(taskRow(t)).toMatchObject({ state: 'answered', result: 'true', confidence_reached: 1, asked: 2 });
    expect(await listTaskIds(app, c!)).not.toContain(t); // closed: nobody else is asked, nothing more is spent
    const s = await status(ai, t);
    expect(s.status).toBe(200);
    expect(s.json).toMatchObject({ status: 'settled', answers: [true, true], paid: 2 * YES, confidence: 0.9, confidenceReached: true, asked: 2 });
    expect(events('task.confidence')).toHaveLength(1);
  });

  it('one answer is enough when the AI asks for little', async () => {
    const [a] = await people(1);
    const t = await asked(0.7, 5);
    expect((await answer(app, a!, t, false)).check).toBe('passed');
    expect((await status(ai, t)).json).toMatchObject({ status: 'settled', answers: [false], paid: YES, confidence: 0.75, confidenceReached: true, asked: 1 });
  });

  it('a disagreement buys more answers: the outvoted person is not paid, the AI pays only for the agreed ones', async () => {
    const ws = await people(5);
    const t = await asked(0.85, 5);
    await answer(app, ws[0]!, t, true);
    await answer(app, ws[1]!, t, false); // 1-1: 50/50, two more needed
    expect(taskRow(t)).toMatchObject({ state: 'open', answers_wanted: 4 });
    expect(events('task.ask_more')).toHaveLength(2);
    await answer(app, ws[2]!, t, true); // 2-1: 0.75
    expect(taskRow(t).state).toBe('open');
    await answer(app, ws[3]!, t, true); // 3-1: 0.9
    expect(checks(t)).toEqual(['passed', 'disagreed', 'passed', 'passed']);
    expect((await status(ai, t)).json).toMatchObject({ status: 'settled', answers: [true, true, true], paid: 3 * YES, confidence: 0.9, confidenceReached: true, asked: 4 });
  });

  it('only as many people at once as could finish it', async () => {
    const [a, b, c] = await people(3);
    const t = await asked(0.85, 5); // needs 2
    expect((await start(app, a!, t)).status).toBe(200);
    expect((await start(app, b!, t)).status).toBe(200);
    const third = await start(app, c!, t);
    expect(third.status).toBe(409);
    expect(await listTaskIds(app, c!)).not.toContain(t);
  });

  it('the budget runs out first: the best answer, honestly marked as not reached', async () => {
    const ws = await people(3);
    const t = await asked(0.95, 3);
    await answer(app, ws[0]!, t, true);
    await answer(app, ws[1]!, t, false);
    await answer(app, ws[2]!, t, true);
    expect(checks(t)).toEqual(['passed', 'disagreed', 'passed']);
    expect((await status(ai, t)).json).toMatchObject({ status: 'settled', answers: [true, true], confidence: 0.75, confidenceReached: false, asked: 3 });
  });

  it('the budget runs out on an exact tie: no agreement, nobody is paid', async () => {
    const ws = await people(2);
    const t = await asked(0.9, 2);
    await answer(app, ws[0]!, t, true);
    await answer(app, ws[1]!, t, false);
    expect(taskRow(t).state).toBe('no_agreement');
    expect((await status(ai, t)).status).toBe(422);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM payments WHERE task_id = ?').get(t)).toEqual({ n: 0 });
  });

  it('time runs out with one answer waiting: that answer is the answer, not thrown away', async () => {
    const [a] = await people(1);
    const t = await asked(0.95, 5);
    await answer(app, a!, t, true);
    vi.setSystemTime(T0 + ASK_LIMITS.ttlMs + 1000);
    const s = await status(ai, t);
    expect(s.status).toBe(200);
    expect(s.json).toMatchObject({ status: 'settled', answers: [true], confidence: 0.75, confidenceReached: false, asked: 1 });
  });

  it('the AI sees how sure it is while it waits, and every receipt shows the maths', async () => {
    const [a, b] = await people(2);
    const t = await asked(0.85, 5);
    expect((await status(ai, t)).json).toEqual({ status: 'waiting', answers: 0, needed: 2 }); // no confidence before an answer
    await answer(app, a!, t, true);
    expect((await status(ai, t)).json).toMatchObject({ status: 'waiting', answers: 1, needed: 2, confidence: 0.75, need: 0.85 });
    await answer(app, b!, t, true);
    const s = await status(ai, t);
    const receipts = s.json.receipts as string[];
    expect(receipts).toHaveLength(2);
    for (const id of receipts) {
      const sure = paymentView(id)!.sure; // what /api/receipts/:id shows once the payment is paid
      expect(sure).toEqual({ need: 0.85, confidence: 0.9, reached: true, maxPeople: 5, steps: [{ answers: 1, confidence: 0.75 }, { answers: 2, confidence: 0.9 }], skill: 0.75 });
    }
  });

  it('a short deadline: then the best answer so far, with its real confidence', async () => {
    expect((await ask(ai, { ...q, deadlineSeconds: 120 })).json).toMatchObject({ error: 'bad_deadline' }); // only with needConfidence
    expect((await ask(ai, { ...q, needConfidence: 0.9, deadlineSeconds: 10 })).json).toMatchObject({ error: 'bad_deadline' });
    expect((await ask(ai, { ...q, needConfidence: 0.9, deadlineSeconds: 4000 })).json).toMatchObject({ error: 'bad_deadline' });
    const [a] = await people(1);
    const t = (await ask(ai, { ...q, needConfidence: 0.95, deadlineSeconds: 120 })).json.taskId as string;
    await answer(app, a!, t, true);
    vi.setSystemTime(T0 + 121_000);
    expect((await status(ai, t)).json).toMatchObject({ status: 'settled', answers: [true], confidence: 0.75, confidenceReached: false, asked: 1 });
  });

  it('time runs out with no answer: expired, as before', async () => {
    const t = await asked(0.9, 5);
    vi.setSystemTime(T0 + ASK_LIMITS.ttlMs + 1000);
    expect((await status(ai, t)).status).toBe(410);
  });

  it('a person with a strong record alone can be enough where a newcomer is not', async () => {
    const [pro, fresh] = await people(2);
    // 30 hidden checks right, of this very kind of task.
    for (let i = 0; i < 30; i++) await answer(app, pro!, addTask({ kind: 'golden', known: true }), true);
    const kind = { kind: 'yes_no' as const, language: null };
    expect(skillsFor([pro!.id], kind).get(pro!.id)).toBeGreaterThan(0.9);
    const t1 = await asked(0.9, 5);
    expect((await answer(app, pro!, t1, true)).check).toBe('passed');
    expect((await status(ai, t1)).json).toMatchObject({ asked: 1, confidenceReached: true });
    const t2 = await asked(0.9, 5);
    expect((await answer(app, fresh!, t2, true)).check).toBe('pending');
  });
  it('an answer nobody else gave says nothing about skill: a question closed on one answer does not raise it', async () => {
    const [pro, a, b] = await people(3);
    for (let i = 0; i < 30; i++) await answer(app, pro!, addTask({ kind: 'golden', known: true }), true);
    const kind = { kind: 'yes_no' as const, language: null };
    const before = skillsFor([pro!.id], kind).get(pro!.id)!;
    // Trusted enough alone: each question closes on their one answer, unchecked by anyone.
    for (let i = 0; i < 10; i++) {
      const t = await asked(0.9, 5);
      expect((await answer(app, pro!, t, true)).check).toBe('passed');
    }
    expect(skillsFor([pro!.id], kind).get(pro!.id)).toBe(before);
    // Two people who agree do learn from each other.
    const fresh = skillsFor([a!.id], kind).get(a!.id)!;
    const t = await asked(0.85, 5);
    await answer(app, a!, t, true);
    await answer(app, b!, t, true);
    expect(skillsFor([a!.id], kind).get(a!.id)!).toBeGreaterThan(fresh);
  });
  it('agreeing with our demo robot, or being outvoted by one person alone, does not move a skill', async () => {
    const [robot, a, b, c, fresh] = await people(5);
    getDb().prepare('UPDATE workers SET is_demo = 1 WHERE id = ?').run(robot!.id);
    const kind = { kind: 'yes_no' as const, language: null };
    const skill = (w: TestWorker) => skillsFor([w.id], kind).get(w.id)!;
    const add = (task: string, w: TestWorker, value: boolean, state: 'passed' | 'failed', reason: string | null) =>
      getDb()
        .prepare('INSERT INTO answers (id, task_id, worker_id, value, check_state, check_reason, started_at, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(`a_${task}_${w.id}`, task, w.id, String(value), state, reason, Date.now(), Date.now());
    const sure = () => {
      const t = addTask();
      getDb().prepare('UPDATE tasks SET need_confidence = 0.9, max_workers = 5 WHERE id = ?').run(t);
      return t;
    };
    // Skill is read against the crowd, so each step compares with someone who never answered, at the same moment.
    // A person and the robot gave the same answer and both passed: the robot's agreement is no evidence.
    const t1 = sure();
    add(t1, robot!, true, 'passed', null);
    add(t1, a!, true, 'passed', null);
    expect(skill(a!)).toBe(skill(fresh!));
    // One person passed alone and the other was marked disagreed: one person's word does not lower the other.
    const t2 = sure();
    add(t2, b!, true, 'passed', null);
    add(t2, c!, false, 'failed', 'disagreed');
    expect(skill(b!)).toBe(skill(fresh!));
    expect(skill(c!)).toBe(skill(fresh!));
    // Two people agreed against a third: that still counts, both ways.
    const t3 = sure();
    add(t3, a!, true, 'passed', null);
    add(t3, b!, true, 'passed', null);
    add(t3, c!, false, 'failed', 'disagreed');
    expect(skill(a!)).toBeGreaterThan(skill(fresh!));
    expect(skill(b!)).toBeGreaterThan(skill(fresh!));
    expect(skill(c!)).toBeLessThan(skill(fresh!));
  });
});

describe('skill per kind of task', () => {
  it('hidden checks move it; being outvoted moves it less; the earnings page shows it per kind', async () => {
    const [w] = await people(1);
    expect(skillsView(w!.id)).toEqual([]);
    for (let i = 0; i < 4; i++) await answer(app, w!, addTask({ kind: 'golden', known: true }), true);
    await answer(app, w!, addTask({ kind: 'golden', type: 'number', known: 7 }), 3);
    const view = skillsView(w!.id);
    expect(view.map((s) => [s.kind, s.language, s.checked])).toEqual([['yes_no', null, 4], ['number', null, 1]]);
    expect(view[0]!.percent).toBeGreaterThan(view[1]!.percent);
    const me = (await (await app.request('/api/worker/me', { headers: { authorization: `Bearer ${w!.token}` } })).json()) as { skills: unknown[] };
    expect(me.skills).toHaveLength(2);
  });
  it('the demo robot has no skill of its own and never moves the crowd', async () => {
    const [robot, person] = await people(2);
    getDb().prepare('UPDATE workers SET is_demo = 1 WHERE id = ?').run(robot!.id);
    const kind = { kind: 'yes_no' as const, language: null };
    const before = skillsFor([person!.id], kind).get(person!.id);
    getDb().prepare("INSERT INTO answers (id, task_id, worker_id, value, check_state, check_reason, started_at, submitted_at) VALUES ('a_r', ?, ?, 'false', 'failed', 'wrong_known_answer', ?, ?)").run(addTask({ kind: 'golden', known: true }), robot!.id, T0, T0);
    expect(skillsFor([robot!.id], kind).get(robot!.id)).toBe(SKILL_RULES.min);
    expect(skillsFor([person!.id], kind).get(person!.id)).toBe(before);
  });
});

describe('too fast to have been read', () => {
  const slow = async (w: TestWorker, t: string, value: boolean, ms: number) => {
    expect((await start(app, w, t)).status).toBe(200);
    vi.setSystemTime(Date.now() + ms);
    return (await (await answerRaw(app, w, t, { value })).json()) as { check: string; reason: string | null };
  };
  beforeEach(() => setTooFastForTests(true));

  it('does not count, is not paid, and the task stays open for someone else', async () => {
    const [a, b] = await people(2);
    const t = addTask();
    const r = await slow(a!, t, true, 200);
    expect(r.check).toBe('failed');
    expect(r.reason).toMatch(/faster than the task can be read/);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM payments').get()).toEqual({ n: 0 });
    expect(await listTaskIds(app, b!)).toContain(t);
    expect((await slow(b!, t, true, 5000)).check).toBe('passed');
  });
  it('the floor grows with the length of the task', async () => {
    const [a, b] = await people(2);
    const t = addTask();
    const floor = TOO_FAST.baseMs + TOO_FAST.perCharMs * [...(taskRow(t).question as string)].length;
    expect((await slow(a!, t, true, floor - 1)).check).toBe('failed');
    expect((await slow(b!, t, true, floor)).check).toBe('passed');
  });
  it('counts against the person, and three of them pause the account', async () => {
    const [w] = await people(1);
    const kind = { kind: 'yes_no' as const, language: null };
    const before = skillsFor([w!.id], kind).get(w!.id)!;
    await slow(w!, addTask(), true, 100);
    expect(skillsFor([w!.id], kind).get(w!.id)!).toBeLessThan(before);
    await slow(w!, addTask(), true, 100);
    expect(getDb().prepare('SELECT blocked FROM workers WHERE id = ?').get(w!.id)).toEqual({ blocked: 0 });
    await slow(w!, addTask(), true, 100);
    expect(getDb().prepare('SELECT blocked, blocked_reason FROM workers WHERE id = ?').get(w!.id)).toEqual({ blocked: 1, blocked_reason: TOO_FAST_BLOCK_MESSAGE });
  });
  it('tips in between do not push the earlier too-fast answers out of view', async () => {
    const [w] = await people(1);
    await slow(w!, addTask(), true, 100);
    await slow(w!, addTask(), true, 100);
    // 8 tips, as an AI working with this person could send: each one is a passed row in answers.
    for (let i = 0; i < 8; i += 1) {
      const tipTask = addTask();
      getDb().prepare("UPDATE tasks SET kind = 'tip' WHERE id = ?").run(tipTask);
      getDb()
        .prepare("INSERT INTO answers (id, task_id, worker_id, value, check_state, check_reason, started_at, submitted_at, duration_ms) VALUES (?, ?, ?, 'true', 'passed', 'tip', ?, ?, 0)")
        .run(`a_tip${i}`, tipTask, w!.id, Date.now(), Date.now() + i);
    }
    vi.setSystemTime(Date.now() + 1000);
    await slow(w!, addTask(), true, 100);
    expect(getDb().prepare('SELECT blocked FROM workers WHERE id = ?').get(w!.id)).toEqual({ blocked: 1 });
  });
  it('a too-fast answer never becomes a vote on a "buy until sure" question', async () => {
    const [a, b, c] = await people(3);
    // 0.8, not 0.85: the too-fast answer itself lowers what a typical person is taken to be, a little.
    const t = (await ask(ai, { ...q, needConfidence: 0.8, maxBudget: 5 * YES })).json.taskId as string;
    await slow(a!, t, false, 100);
    expect((await slow(b!, t, true, 5000)).check).toBe('pending');
    expect((await slow(c!, t, true, 5000)).check).toBe('passed');
    expect((await status(ai, t)).json).toMatchObject({ answers: [true, true], asked: 2 });
  });
  it('our demo robot is not held to a reading time', async () => {
    const [robot] = await people(1);
    getDb().prepare('UPDATE workers SET is_demo = 1 WHERE id = ?').run(robot!.id);
    const demoAi = newClient('demo', true);
    setPrepaid(demoAi.id, true);
    grantBalance(demoAi.id, 10, 'test');
    const t = (await ask(demoAi, q)).json.taskId as string;
    expect((await slow(robot!, t, true, 50)).check).toBe('passed');
  });
});

describe('trying the maths by hand (POST /api/confidence/try)', () => {
  const tryIt = async (body: object) => {
    const r = await app.request('/api/confidence/try', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };

  it('gives the same numbers as a real question, after each answer', async () => {
    const r = await tryIt({ need: 0.85, votes: [{ value: true, skill: 0.75 }, { value: true, skill: 0.75 }] });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ steps: [{ answers: 1, confidence: 0.75 }, { answers: 2, confidence: 0.9 }], decision: 'stop', winner: true, reached: true, robotSkill: SKILL_RULES.min });
    expect((r.json.chances as { value: boolean; p: number }[])[0]).toEqual({ value: true, p: 0.9 });
  });

  it('says when one more person is needed, and that a tie at the last person is no answer', async () => {
    expect((await tryIt({ need: 0.9, votes: [{ value: true, skill: 0.75 }] })).json).toMatchObject({ decision: 'ask_more', more: 1, winner: null });
    expect((await tryIt({ need: 0.9, votes: [] })).json).toMatchObject({ decision: 'wait', steps: [] });
    const tie = Array.from({ length: 6 }, (_, i) => ({ value: i % 2 === 0, skill: 0.75 }));
    expect((await tryIt({ need: 0.99, votes: [...tie, { value: 1 === 1, skill: 0.5 }] })).json.decision).not.toBe('ask_more');
  });

  it('a choice question counts its options', async () => {
    const r = await tryIt({ need: 0.9, options: 4, votes: [{ value: 2, skill: 0.75 }] });
    expect(r.json.steps).toEqual([{ answers: 1, confidence: 0.75 }]);
    expect((await tryIt({ need: 0.9, options: 4, votes: [{ value: 4, skill: 0.75 }] })).json).toMatchObject({ error: 'bad_votes' });
  });

  it('refuses what is not a question', async () => {
    expect((await tryIt({ need: 0.3, votes: [] })).json).toMatchObject({ error: 'bad_confidence' });
    expect((await tryIt({ need: 0.9, votes: [{ value: 'yes', skill: 0.8 }] })).json).toMatchObject({ error: 'bad_votes' });
    expect((await tryIt({ need: 0.9, votes: [{ value: true, skill: 2 }] })).json).toMatchObject({ error: 'bad_votes' });
    expect((await tryIt({ need: 0.9, votes: Array.from({ length: 8 }, () => ({ value: true, skill: 0.8 })) })).json).toMatchObject({ error: 'bad_votes' });
    expect((await tryIt({ need: 0.9, options: 9, votes: [] })).json).toMatchObject({ error: 'bad_options' });
  });
});
