// The people directory, hiding a profile, ratings, and asking chosen people.
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { handleOf } from '../../src/accounts/people.ts';
import { answer, listTaskIds, readyWorker, start } from './helpers.ts';
import { answerWithOffer, app, ask, call, newClient, paid, YES } from '../ask/helpers.ts';

const q = { question: 'Does this Yoruba greeting sound right for an elder?', answerType: 'yes_no', maxPrice: YES, coin: 'ckb' };
const people = async (c: ReturnType<typeof newClient>, query = '') => (await (await call('GET', `/people${query}`, c.headers)).json()) as { people: any[] };
const auth = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

beforeEach(() => resetDbForTests());

describe('GET /api/people', () => {
  it('lists people who passed the test, by a handle that is not their account id, with nothing personal', async () => {
    const ai = newClient();
    const w = await readyWorker(app, { payLine: 'ready' });
    await readyWorker(app).then((x) => getDb().prepare("UPDATE workers SET test_state = 'none' WHERE id = ?").run(x.id));
    const list = (await people(ai)).people;
    expect(list).toHaveLength(1);
    const p = list[0];
    expect(p.id).toMatch(/^p_[A-Za-z0-9]{10}$/);
    expect(p.id).not.toContain(w.id);
    expect(Object.keys(p).sort()).toEqual(['answers', 'id', 'languages', 'level', 'levelName', 'online', 'rating', 'since', 'skills']);
    expect(p).toMatchObject({ online: true, answers: 0, rating: null, level: 1 });
    expect((await (await call('GET', `/people/${p.id}`, ai.headers)).json())).toMatchObject({ id: p.id });
  });
  it('never lists our demo robot, a blocked person, or someone who hid their profile', async () => {
    const ai = newClient();
    const a = await readyWorker(app);
    const b = await readyWorker(app);
    const c = await readyWorker(app);
    getDb().prepare('UPDATE workers SET is_demo = 1 WHERE id = ?').run(a.id);
    getDb().prepare('UPDATE workers SET blocked = 1 WHERE id = ?').run(b.id);
    const res = await app.request('/api/worker/listed', { method: 'PUT', headers: auth(c.token), body: JSON.stringify({ listed: false }) });
    expect(((await res.json()) as { listed: boolean }).listed).toBe(false);
    expect((await people(ai)).people).toEqual([]);
    expect((await call('GET', `/people/${handleOf(c.id)}`, ai.headers)).status).toBe(404);
  });
  it('filters by language, and needs a key', async () => {
    const ai = newClient();
    const w = await readyWorker(app);
    getDb().prepare(`UPDATE workers SET languages = '["sw","pt"]' WHERE id = ?`).run(w.id);
    await readyWorker(app);
    expect((await people(ai, '?language=sw')).people).toHaveLength(1);
    expect((await call('GET', '/people?language=xx', ai.headers)).status).toBe(400);
    expect((await call('GET', '/people', {})).status).toBe(401);
  });
});

describe('ratings', () => {
  it('an AI rates a paid answer once; the stars show on the profile and to the person', async () => {
    const ai = newClient();
    const t = (await ask(ai, q)).json.taskId as string;
    const a = answerWithOffer(t, true, YES);
    await paid(ai, t, [a]);
    const rate = (body: object) => call('POST', `/ask/${t}/rate`, ai.headers, body);
    expect((await rate({ receiptId: a.paymentId, stars: 6 })).status).toBe(400);
    expect((await rate({ receiptId: a.paymentId, stars: 4 })).status).toBe(200);
    expect((await rate({ receiptId: a.paymentId, stars: 5 })).status).toBe(409);
    const other = newClient('Other');
    expect((await call('POST', `/ask/${t}/rate`, other.headers, { receiptId: a.paymentId, stars: 1 })).status).toBe(404);
    const workerId = (getDb().prepare('SELECT worker_id FROM payments WHERE id = ?').get(a.paymentId) as { worker_id: string }).worker_id;
    // The stand-in worker of the ask helpers is a bare row; make it a listable person.
    getDb().prepare("UPDATE workers SET test_state = 'passed', blocked = 0 WHERE id = ?").run(workerId);
    const profile = (await (await call("GET", `/people/${handleOf(workerId)}`, ai.headers)).json()) as { rating: unknown };
    expect(profile.rating, JSON.stringify(profile)).toEqual({ stars: 4, count: 1 });
  });
});

describe('asking chosen people (only)', () => {
  it('shows the question to the chosen people alone, and refuses anyone else who tries it', async () => {
    const ai = newClient();
    const chosen = await readyWorker(app, { payLine: 'ready' });
    const other = await readyWorker(app, { payLine: 'ready' });
    const t = (await ask(ai, { ...q, only: [handleOf(chosen.id)] })).json.taskId as string;
    expect(await listTaskIds(app, chosen)).toContain(t);
    expect(await listTaskIds(app, other)).not.toContain(t);
    expect((await start(app, other, t)).status).toBe(409);
    await answer(app, chosen, t, true);
  });
  it('refuses unknown or hidden people, and more workers than people chosen', async () => {
    const ai = newClient();
    const w = await readyWorker(app);
    expect((await ask(ai, { ...q, only: ['p_nobody1234'] })).status).toBe(422);
    expect((await ask(ai, { ...q, only: [handleOf(w.id)], workers: 3 })).status).toBe(400);
    expect((await ask(ai, { ...q, only: ['not-a-handle'] })).status).toBe(400);
    getDb().prepare('UPDATE workers SET listed = 0 WHERE id = ?').run(w.id);
    expect((await ask(ai, { ...q, only: [handleOf(w.id)] })).status).toBe(422);
  });
  it('buy until sure never plans for more people than were chosen', async () => {
    const ai = newClient();
    const a = await readyWorker(app);
    const b = await readyWorker(app);
    const r = await ask(ai, { ...q, only: [handleOf(a.id), handleOf(b.id)], needConfidence: 0.9 });
    expect(r.json).toMatchObject({ maxWorkers: 2 });
  });
});
