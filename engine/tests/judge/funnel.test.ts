// Invite links and the sign-up funnel (judge/funnel.ts, POST /api/visit).
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { config } from '../../src/config.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { logEvent } from '../../src/events.ts';
import { insideFunnel } from '../../src/judge/funnel.ts';
import { visitsByAddress } from '../../src/routes/public.ts';
import { registerWorker } from '../accounts/helpers.ts';

const app = buildApp();
const visit = (body: unknown) => app.request('/api/visit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(() => {
  resetDbForTests();
  visitsByAddress.clear();
  config.ADMIN_PASSWORD = 'funnel-admin';
});

describe('invite links', () => {
  it('every worker gets an invite code; signing up by one records who invited', async () => {
    const a = await registerWorker(app);
    expect(a.view.inviteCode).toMatch(/^[0-9a-f]{10}$/);
    const b = await registerWorker(app, { ref: a.view.inviteCode });
    // A different browser (cookie) and address for b, so the invite counts; c and d use made-up codes.
    const c = await registerWorker(app, { ref: 'ffffffffff' }); // nobody's code
    const d = await registerWorker(app, { ref: "x' OR 1=1" });
    const by = (id: string) => (getDb().prepare('SELECT invited_by FROM workers WHERE id = ?').get(id) as { invited_by: string | null }).invited_by;
    expect([by(b.id), by(c.id), by(d.id)]).toEqual([a.id, null, null]);
    expect(b.view.inviteCode).not.toBe(a.view.inviteCode);
  });

  it('a second wallet from the same browser or address is not an invite', async () => {
    const a = await registerWorker(app);
    const again = await registerWorker(app, { ref: a.view.inviteCode, cookie: a.setCookie?.split(';')[0] });
    expect((getDb().prepare('SELECT invited_by FROM workers WHERE id = ?').get(again.id) as { invited_by: string | null }).invited_by).toBeNull();
  });

  it('one address cannot inflate the visit count', async () => {
    for (let i = 0; i < 30; i++) await visit({});
    expect((getDb().prepare("SELECT count FROM visits WHERE source = 'direct'").get() as { count: number }).count).toBe(20);
  });

  it('visits are counted per day and source, and nothing else is kept', async () => {
    const a = await registerWorker(app);
    expect((await visit({})).status).toBe(204);
    await visit({ ref: a.view.inviteCode });
    await visit({ ref: 'not a code' });
    const rows = getDb().prepare('SELECT source, count FROM visits ORDER BY source').all();
    expect(rows).toEqual([
      { source: 'direct', count: 2 },
      { source: 'invite', count: 1 },
    ]);
    const cols = (getDb().prepare('PRAGMA table_info(visits)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(['day', 'source', 'count']);
  });
});

describe('sign-up funnel', () => {
  it('counts each step once per person, with percent and the usual time between steps', async () => {
    const a = await registerWorker(app);
    const b = await registerWorker(app, { ref: a.view.inviteCode });
    const c = await registerWorker(app);
    getDb().prepare('UPDATE workers SET is_demo = 1 WHERE id = ?').run(c.id); // the demo worker is left out
    const db = getDb();
    const created = (id: string) => (db.prepare('SELECT created_at FROM workers WHERE id = ?').get(id) as { created_at: number }).created_at;
    const at = (type: string, id: string, ms: number) => {
      logEvent(type, { workerId: id });
      db.prepare('UPDATE events SET at = ? WHERE id = (SELECT MAX(id) FROM events)').run(created(id) + ms);
    };
    at('test.passed', a.id, 60_000);
    at('test.passed', a.id, 90_000); // a second time does not count again
    at('coins.confirmed', a.id, 100_000);
    at('payline.ready', a.id, 180_000);
    at('payment.paid', a.id, 200_000);
    at('test.passed', b.id, 120_000);
    await visit({});
    await visit({ ref: a.view.inviteCode });

    const f = insideFunnel(Date.now() + 1000, 7);
    expect(f.all.visits).toBe(2);
    expect(f.all.steps.map((s) => [s.key, s.people, s.percentOfStart, s.percentOfPrevious])).toEqual([
      ['visit', 2, null, null],
      ['wallet', 2, null, 100],
      ['test', 2, 100, 100],
      ['coins', 1, 50, 50],
      ['payline', 1, 50, 100],
      ['paid', 1, 50, 100],
    ]);
    expect(f.all.steps[2].medianMsFromPrevious).toBe(90_000); // 60 s and 120 s
    expect(f.all.steps[3].medianMsFromPrevious).toBe(40_000);
    expect(f.byInvite.steps[1].people).toBe(1);
    expect(f.byInvite.visits).toBe(1);
    expect(f.direct.steps.map((s) => s.people)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(f.topInviterCounts).toEqual([1]);
  });

  it('is behind the judge code or admin password', async () => {
    expect((await app.request('/api/inside/funnel')).status).toBe(401);
    const ok = await app.request('/api/inside/funnel?days=30', { headers: { authorization: 'Bearer funnel-admin' } });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { days: number }).days).toBe(30);
  });
});
