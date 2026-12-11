// Answer-speed estimate (flows/estimate.ts): people online now, and the usual time to a passed answer.
import { beforeEach, describe, expect, it } from 'vitest';
import { noteSync, resetPresenceForTests } from '../../src/accounts/presence.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { askEstimate } from '../../src/flows/estimate.ts';
import { clearPositionsForTests, setPosition } from '../../src/accounts/position.ts';
import { addWorker, ask, call, newClient, YES } from './helpers.ts';

const AT = Date.now();

function readyWorker(opts: { demo?: boolean; online?: boolean } = {}): string {
  const id = addWorker();
  getDb().prepare("UPDATE workers SET test_state = 'passed', channel_state = 'ready', is_demo = ? WHERE id = ?").run(opts.demo ? 1 : 0, id);
  if (opts.online !== false) noteSync(id, AT);
  return id;
}

/** An AI question asked `agoMs` before AT, answered (passed) `tookMs` later by `workerId`. */
function answered(workerId: string, tookMs: number, type = 'yes_no', agoMs = 60_000): void {
  const db = getDb();
  const client = db.prepare('SELECT id FROM ai_clients LIMIT 1').get() as { id: string } | undefined;
  const clientId = client?.id ?? newClient().id;
  const taskId = `t_${Math.random().toString(36).slice(2)}`;
  db.prepare(
    "INSERT INTO tasks (id, kind, question, answer_type, price, workers_needed, ai_client_id, state, created_at) VALUES (?, 'ai', 'q', ?, ?, 1, ?, 'settled', ?)",
  ).run(taskId, type, YES, clientId, AT - agoMs);
  db.prepare("INSERT INTO answers (id, task_id, worker_id, value, check_state, started_at, submitted_at) VALUES (?, ?, ?, 'true', 'passed', ?, ?)").run(
    `a_${Math.random().toString(36).slice(2)}`,
    taskId,
    workerId,
    AT - agoMs,
    AT - agoMs + tookMs,
  );
}

beforeEach(() => {
  resetDbForTests();
  resetPresenceForTests();
  clearPositionsForTests();
});

describe('answer-speed estimate', () => {
  it('counts only people who could take a question now; the demo worker apart', () => {
    readyWorker();
    readyWorker();
    readyWorker({ online: false });
    readyWorker({ demo: true });
    const blocked = readyWorker();
    getDb().prepare('UPDATE workers SET blocked = 1 WHERE id = ?').run(blocked);
    expect(askEstimate(null, AT)).toMatchObject({ peopleOnline: 2, demoOnline: true });
  });

  it('says nothing about speed until there are enough real answers', () => {
    const w = readyWorker();
    answered(w, 5_000);
    answered(w, 7_000);
    expect(askEstimate('yes_no', AT)).toMatchObject({ usualMs: null, sample: 2 });
    answered(w, 9_000);
    expect(askEstimate('yes_no', AT)).toMatchObject({ usualMs: 7_000, sample: 3 });
  });

  it('counts what an AI really waits (demo answers included, marked), per kind, last day only', () => {
    const w = readyWorker();
    const demo = readyWorker({ demo: true });
    for (const ms of [4_000, 6_000, 8_000]) answered(w, ms);
    // A slow question nobody took, answered by the demo worker: it must not be hidden from the usual time.
    answered(demo, 60_000);
    answered(w, 90_000, 'number');
    answered(w, 1_000, 'yes_no', 25 * 3_600_000);
    expect(askEstimate('yes_no', AT)).toMatchObject({ usualMs: 7_000, sample: 4, byPerson: 3 });
    expect(askEstimate(null, AT)).toMatchObject({ sample: 5, byPerson: 4 });
  });

  it('is public, and comes with every ask', async () => {
    readyWorker();
    const res = await call('GET', '/ask/estimate?type=choice', {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ answerType: 'choice', peopleOnline: 1, usualMs: null });
    expect((await call('GET', '/ask/estimate?type=essay', {})).status).toBe(400);
    const asked = await ask(newClient(), { question: 'Is this natural English?', answerType: 'yes_no', maxPrice: YES });
    expect(asked.json.estimate).toMatchObject({ answerType: 'yes_no', peopleOnline: 1 });
  });
});

describe('people online for one exact question', () => {
  const none = { language: null, photo: false, near: null, only: null, demoAi: true };
  it('counts only those who speak its language, may take photos, are near the place, or were chosen', () => {
    const swahili = readyWorker();
    getDb().prepare(`UPDATE workers SET languages = '["sw"]' WHERE id = ?`).run(swahili);
    const other = readyWorker();
    readyWorker({ demo: true });
    expect(askEstimate('yes_no', AT)).toMatchObject({ peopleOnline: 2, demoOnline: true });
    expect(askEstimate('yes_no', AT, none)).toMatchObject({ peopleOnline: 2, demoOnline: true });
    expect(askEstimate('yes_no', AT, { ...none, language: 'sw' })).toMatchObject({ peopleOnline: 1 });
    // Photo tasks need a track record (or a judge code): nobody here has one, and our robot cannot take a photo.
    expect(askEstimate('yes_no', AT, { ...none, photo: true })).toMatchObject({ peopleOnline: 0, demoOnline: false });
    getDb().prepare("UPDATE workers SET judge_code = 'j_1' WHERE id = ?").run(other);
    expect(askEstimate('yes_no', AT, { ...none, photo: true }).peopleOnline).toBe(1);
    // Near a place: only someone whose recent position is inside it.
    const place = { lat: -1.2921, lng: 36.8219, radiusM: 500 };
    expect(askEstimate('yes_no', AT, { ...none, near: place })).toMatchObject({ peopleOnline: 0, demoOnline: false });
    setPosition(swahili, { lat: -1.2925, lng: 36.822, accuracyM: 20 }, AT);
    expect(askEstimate('yes_no', AT, { ...none, near: place }).peopleOnline).toBe(1);
    // Chosen people only.
    expect(askEstimate('yes_no', AT, { ...none, only: [other] })).toMatchObject({ peopleOnline: 1, demoOnline: false });
    // Our robot answers only a free key's questions, and never written work.
    expect(askEstimate('yes_no', AT, { ...none, demoAi: false })).toMatchObject({ demoOnline: false });
    expect(askEstimate('text', AT, none)).toMatchObject({ demoOnline: false });
    expect(askEstimate('text', AT)).toMatchObject({ demoOnline: false });
  });
});
