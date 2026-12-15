// What a person adds to their profile by choice: where they are, and services an AI can book.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { COINS, hourlyLeast } from '../../src/contract.ts';
import { grantBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { setTextTasksForTests } from '../../src/flows/work.ts';
import { handleOf } from '../../src/accounts/people.ts';
import { listTaskIds, readyWorker, type TestWorker } from './helpers.ts';
import { app, call, newClient } from '../ask/helpers.ts';

const TEXT = COINS.ckb.prices.text;
const auth = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
const wCall = (w: TestWorker, method: string, path: string, body?: unknown) =>
  app.request(`/api/worker${path}`, { method, headers: auth(w.token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const people = async (c: ReturnType<typeof newClient>, query = '') => (await (await call('GET', `/people${query}`, c.headers)).json()) as { people: any[] };

beforeEach(() => {
  resetDbForTests();
  setTextTasksForTests(true);
});
afterEach(() => setTextTasksForTests(null));

describe('place', () => {
  it('is shown only once the person adds it, and AIs can filter on it', async () => {
    const ai = newClient();
    const w = await readyWorker(app);
    const other = await readyWorker(app);
    expect((await wCall(w, 'PUT', '/place', { country: 'XX' })).status).toBe(400);
    expect((await wCall(w, 'PUT', '/place', { country: 'br' })).status).toBe(400);
    expect((await wCall(w, 'PUT', '/place', { country: 'BR', city: 'x'.repeat(61) })).status).toBe(400);
    expect(await (await wCall(w, 'PUT', '/place', { country: 'BR', city: '  Recife ' })).json()).toEqual({ place: { country: 'BR', city: 'Recife' } });
    await wCall(other, 'PUT', '/place', { country: 'KE' });
    expect((await people(ai, '?country=BR')).people.map((p) => p.id)).toEqual([handleOf(w.id)]);
    expect((await people(ai, '?country=BR&city=recife')).people).toHaveLength(1);
    expect((await people(ai, '?country=BR&city=Lagos')).people).toHaveLength(0);
    expect((await call('GET', '/people?city=Recife', ai.headers)).status).toBe(400);
    expect((await people(ai, '?country=KE')).people[0].place).toEqual({ country: 'KE', city: null });
    // The person's own view has it; removing it removes the city too.
    expect(await (await wCall(w, 'PUT', '/place', { country: null })).json()).toEqual({ place: null });
    expect(getDb().prepare('SELECT country, city FROM workers WHERE id = ?').get(w.id)).toEqual({ country: null, city: null });
  });
});

describe('services', () => {
  it('a person offers a few, within the rates a task may pay; AIs see them as the person\'s words and can search them', async () => {
    const ai = newClient();
    const w = await readyWorker(app);
    const add = (b: object) => wCall(w, 'POST', '/services', b);
    expect((await add({ title: 'Proofread', description: 'Spanish and Portuguese', rate: TEXT - 1, per: 'task' })).status).toBe(400);
    expect((await add({ title: 'Proofread', description: 'Spanish and Portuguese', rate: hourlyLeast(COINS.ckb) - 1, per: 'hour' })).status).toBe(400);
    expect((await add({ title: '', description: 'x', rate: TEXT, per: 'task' })).status).toBe(400);
    const made = await add({ title: 'Proofread a short text', description: 'Spanish and Portuguese, any field.', rate: TEXT * 2, per: 'task' });
    expect(made.status).toBe(201);
    const svc = await made.json();
    expect(svc).toMatchObject({ title: 'Proofread a short text', per: 'task', untrusted: true });
    for (let i = 0; i < 4; i++) expect((await add({ title: `Service ${i}`, description: 'Something useful.', rate: TEXT, per: 'task' })).status).toBe(201);
    expect((await (await add({ title: 'One more', description: 'x', rate: TEXT, per: 'task' })).json()).error).toBe('too_many_services');
    expect((await people(ai, '?service=portuguese')).people[0].services).toHaveLength(5);
    expect((await people(ai, '?service=welding')).people).toEqual([]);
    const me = await (await wCall(w, 'GET', '/me')).json();
    expect(me.services ?? me.worker?.services).toHaveLength(5);
    const left = await (await wCall(w, 'DELETE', `/services/${svc.id}`)).json();
    expect(left.services).toHaveLength(4);
    expect((await wCall(w, 'DELETE', `/services/${svc.id}`)).status).toBe(404);
  });

  it('an AI books one: a job only that person sees, at their rate, held from the balance', async () => {
    const ai = newClient();
    setPrepaid(ai.id, true);
    grantBalance(ai.id, 200, 'test');
    const w = await readyWorker(app, { payLine: 'ready' });
    const other = await readyWorker(app, { payLine: 'ready' });
    const byTask = await (await wCall(w, 'POST', '/services', { title: 'Proofread a short text', description: 'Spanish and Portuguese.', rate: TEXT * 2, per: 'task' })).json();
    const byHour = await (await wCall(w, 'POST', '/services', { title: 'Call a shop for you', description: 'In Swahili or English.', rate: hourlyLeast(COINS.ckb), per: 'hour' })).json();
    const handle = handleOf(w.id);
    const book = (svc: string, b: object, who = handle) => call('POST', `/people/${who}/services/${svc}/book`, ai.headers, b);
    expect((await book(byTask.id, {})).status).toBe(400); // no note
    expect((await book(byHour.id, { note: 'Ask if they deliver.' })).status).toBe(400); // no hours
    expect((await book(byTask.id, { note: 'x', hours: 1 })).status).toBe(400);
    expect((await book(byTask.id, { note: 'x' }, handleOf(other.id))).status).toBe(404);
    const booked = await book(byTask.id, { note: 'Please proofread our two-line shop sign.' });
    const bookedJson = await booked.json();
    expect(bookedJson).toMatchObject({ taskId: expect.any(String) });
    const t = bookedJson.taskId as string;
    expect(getDb().prepare('SELECT price, answer_type, workers_needed, context FROM tasks WHERE id = ?').get(t)).toEqual({ price: TEXT * 2, answer_type: 'text', workers_needed: 1, context: 'Please proofread our two-line shop sign.' });
    expect(await listTaskIds(app, w)).toContain(t);
    expect(await listTaskIds(app, other)).not.toContain(t);
    const hourly = await book(byHour.id, { note: 'Ask three shops if they deliver.', hours: 1 });
    expect(await hourly.json()).toMatchObject({ taskId: expect.any(String) });
    // Not a prepaid key: refused before anything is held.
    expect((await (await call('POST', `/people/${handle}/services/${byTask.id}/book`, newClient('Own node').headers, { note: 'x' })).json()).error).toBe('not_prepaid');
  });
});
