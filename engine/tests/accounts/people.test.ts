// The people directory, hiding a profile, ratings, and asking chosen people.
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { handleOf } from '../../src/accounts/people.ts';
import { answer, answerRaw, listTaskIds, readyWorker, start } from './helpers.ts';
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
    expect(Object.keys(p).sort()).toEqual(['answers', 'id', 'languages', 'level', 'levelName', 'online', 'place', 'rating', 'services', 'since', 'skills']);
    expect(p).toMatchObject({ place: null, services: [] }); // only what the person chose to add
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

describe('favourites and blocked (PUT /api/people/:id/mark)', () => {
  const mark = (c: ReturnType<typeof newClient>, handle: string, m: unknown) => call('PUT', `/people/${handle}/mark`, c.headers, { mark: m });
  const marks = async (c: ReturnType<typeof newClient>) => (await (await call('GET', '/people/marks', c.headers)).json()) as { favourites: any[]; blocked: string[] };

  it('keeps favourites to ask again; a blocked person no longer sees or starts that AI\'s tasks, only its', async () => {
    const ai = newClient();
    const other = newClient('Another AI');
    const fav = await readyWorker(app, { payLine: 'ready' });
    const bad = await readyWorker(app, { payLine: 'ready' });
    const favId = handleOf(fav.id);
    const badId = handleOf(bad.id);
    expect((await mark(ai, favId, 'favourite')).status).toBe(200);
    expect(await (await mark(ai, badId, 'blocked')).json()).toEqual({ id: badId, mark: 'blocked' });
    expect((await mark(ai, badId, 'enemy')).status).toBe(400);
    expect((await mark(ai, 'p_nobody', 'blocked')).status).toBe(404);
    const mine = await marks(ai);
    expect(mine.favourites.map((p) => p.id)).toEqual([favId]);
    expect(mine.blocked).toEqual([badId]);
    // Marks belong to the AI that made them.
    expect(await marks(other)).toEqual({ favourites: [], blocked: [] });

    const t = (await ask(ai, q)).json.taskId as string;
    const t2 = (await ask(other, q)).json.taskId as string;
    expect(await listTaskIds(app, bad)).not.toContain(t);
    expect(await listTaskIds(app, bad)).toContain(t2);
    expect((await start(app, bad, t)).status).toBe(409);
    expect(await listTaskIds(app, fav)).toContain(t);
    // Asking a blocked person directly is refused; a favourite can be asked by handle.
    expect((await ask(ai, { ...q, only: [badId] })).json).toMatchObject({ error: 'blocked_person' });
    expect((await ask(ai, { ...q, only: [favId] })).status).toBe(202);
    // Unblocked, they see its tasks again.
    expect(await (await mark(ai, badId, null)).json()).toEqual({ id: badId, mark: null });
    expect(await listTaskIds(app, bad)).toContain(t);
  });

  it('work a person already started goes on after a block', async () => {
    const ai = newClient();
    const w = await readyWorker(app, { payLine: 'ready' });
    const t = (await ask(ai, q)).json.taskId as string;
    expect((await start(app, w, t)).status).toBe(200);
    await mark(ai, handleOf(w.id), 'blocked');
    expect(await listTaskIds(app, w)).toContain(t);
    // Reopening it (a page reload) and answering still work.
    expect((await start(app, w, t)).status).toBe(200);
    expect((await answerRaw(app, w, t, { value: true })).status).toBe(200);
  });

  it('can block someone who hid their profile; the favourites list leaves hidden people out', async () => {
    const ai = newClient();
    const w = await readyWorker(app);
    const id = handleOf(w.id);
    await app.request('/api/worker/listed', { method: 'PUT', headers: auth(w.token), body: JSON.stringify({ listed: false }) });
    expect((await mark(ai, id, 'favourite')).status).toBe(200);
    expect((await marks(ai)).favourites).toEqual([]);
    expect((await mark(ai, id, 'blocked')).status).toBe(200);
    expect((await marks(ai)).blocked).toEqual([id]);
  });
});
