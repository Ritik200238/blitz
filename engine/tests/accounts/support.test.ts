// A problem sent to our team by an AI key or a person: stored for our team only, a few a day.
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDbForTests } from '../../src/db.ts';
import { config } from '../../src/config.ts';
import { readyWorker } from './helpers.ts';
import { app, call, newClient } from '../ask/helpers.ts';

beforeEach(() => {
  resetDbForTests();
  config.ADMIN_PASSWORD = 'test-admin-password';
});
const admin = () => ({ authorization: `Bearer ${config.ADMIN_PASSWORD}`, 'content-type': 'application/json' });

describe('support reports', () => {
  it('an AI and a person can each send one; our team sees and closes them', async () => {
    const ai = newClient();
    const r = await call('POST', '/support', ai.headers, { message: 'My webhook gets no job.checkin events.', taskId: 't_abc' });
    expect(r.status).toBe(201);
    const { id } = (await r.json()) as { id: string };
    expect((await call('POST', '/support', ai.headers, { message: '' })).status).toBe(400);
    expect((await call('POST', '/support', ai.headers, { message: 'x', who: 1 })).status).toBe(400);
    expect((await call('POST', '/support', {}, { message: 'x' })).status).toBe(401);
    const w = await readyWorker(app);
    const wr = await app.request('/api/worker/support', { method: 'POST', headers: { authorization: `Bearer ${w.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ message: 'The check-in button did nothing.' }) });
    expect(wr.status).toBe(201);
    const list = (await (await app.request('/api/admin/support', { headers: admin() })).json()) as { reports: any[] };
    expect(list.reports.map((x) => x.from).sort()).toEqual(['ai', 'person']);
    expect(list.reports.find((x) => x.id === id)).toMatchObject({ taskId: 't_abc', message: 'My webhook gets no job.checkin events.' });
    expect((await app.request(`/api/admin/support/${id}/close`, { method: 'POST', headers: admin() })).status).toBe(200);
    expect(((await (await app.request('/api/admin/support', { headers: admin() })).json()) as { reports: any[] }).reports).toHaveLength(1);
    expect((await app.request('/api/admin/support', { headers: ai.headers })).status).toBe(401);
  });
  it('a few a day each', async () => {
    const ai = newClient();
    for (let i = 0; i < 10; i++) expect((await call('POST', '/support', ai.headers, { message: `Problem ${i}` })).status).toBe(201);
    expect((await call('POST', '/support', ai.headers, { message: 'one more' })).status).toBe(429);
    expect((await call('POST', '/support', newClient('Other').headers, { message: 'mine' })).status).toBe(201);
  });
});
