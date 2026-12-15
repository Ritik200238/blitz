// An account's extra API keys: named, sharing the account and its balance, switched off on their own, and unable to
// change the account itself.
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDbForTests } from '../../src/db.ts';
import { grantBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { ask, call, newClient, YES } from '../ask/helpers.ts';

beforeEach(() => resetDbForTests());
const q = { question: 'Is this menu written in natural Japanese?', answerType: 'yes_no', maxPrice: YES, coin: 'ckb' };

describe('extra keys', () => {
  it('ask on the same account and balance, and stop working once switched off', async () => {
    const main = newClient('Acme agents');
    setPrepaid(main.id, true);
    grantBalance(main.id, 50, 'test');
    const made = await call('POST', '/keys', main.headers, { name: 'Claude Desktop' });
    expect(made.status).toBe(201);
    const k = (await made.json()) as { id: string; apiKey: string; name: string };
    expect(k.apiKey).toMatch(/^blitz_/);
    const app = { headers: { authorization: `Bearer ${k.apiKey}`, 'content-type': 'application/json' } };

    const asked = await ask(app as never, q);
    expect(asked.status).toBeLessThan(300);
    const mine = (await (await call('GET', '/ask', main.headers)).json()) as { questions: { taskId: string }[] };
    expect(mine.questions.map((x) => x.taskId)).toContain(asked.json.taskId);
    const a = (await (await call('GET', '/prepaid', main.headers)).json()) as { held: number };
    const b = (await (await call('GET', '/prepaid', app.headers)).json()) as { held: number };
    expect(b.held).toBe(a.held);
    expect(a.held).toBeGreaterThan(0);

    const list = (await (await call('GET', '/keys', app.headers)).json()) as { keys: { id: string; lastUsedAt: number | null }[]; thisKey: string; main: { name: string } };
    expect(list).toMatchObject({ thisKey: k.id, main: { name: 'Acme agents' } });
    expect(list.keys[0].lastUsedAt).not.toBeNull();
    expect(JSON.stringify(list)).not.toContain(k.apiKey);

    // The account itself is the main key's to change.
    for (const [m, p, body] of [
      ['POST', '/keys', { name: 'another' }],
      ['DELETE', `/keys/${k.id}`, undefined],
      ['PUT', '/limits', { perTask: null, perDay: null }],
      ['PUT', '/webhook', { url: 'https://example.com/hook' }],
      ['POST', '/webhooks', { url: 'https://example.com/hook2' }],
    ] as const) {
      const r = await call(m, p, app.headers, body);
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(((await r.json()) as { error: string }).error).toBe('main_key_only');
    }

    expect((await call('DELETE', `/keys/${k.id}`, main.headers)).status).toBe(200);
    expect((await call('GET', '/prepaid', app.headers)).status).toBe(401);
    expect((await call('DELETE', `/keys/${k.id}`, main.headers)).status).toBe(404);
    expect((await call('GET', '/prepaid', main.headers)).status).toBe(200);
  });

  it('another account cannot switch off your key; at most 10 live; names checked', async () => {
    const main = newClient('A');
    const other = newClient('B');
    const k = (await (await call('POST', '/keys', main.headers, { name: 'one' })).json()) as { id: string };
    expect((await call('DELETE', `/keys/${k.id}`, other.headers)).status).toBe(404);
    expect((await call('POST', '/keys', main.headers, { name: '' })).status).toBe(400);
    expect((await call('POST', '/keys', main.headers, { name: 'x', scope: 'all' })).status).toBe(400);
    for (let i = 0; i < 9; i++) expect((await call('POST', '/keys', main.headers, { name: `k${i}` })).status).toBe(201);
    expect((await call('POST', '/keys', main.headers, { name: 'eleventh' })).status).toBe(409);
    await call('DELETE', `/keys/${k.id}`, main.headers);
    expect((await call('POST', '/keys', main.headers, { name: 'after one is off' })).status).toBe(201);
  });
});
