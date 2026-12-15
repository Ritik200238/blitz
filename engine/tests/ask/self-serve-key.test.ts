// A free test key for an outside AI builder: made with no one from the team, small, and limited.
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../src/config.ts';
import { COINS, hourlyLeast, UNITS_PER_COIN } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { isPrepaid, prepaidBalance } from '../../src/flows/prepaid.ts';
import { app, call } from './helpers.ts';

const realConfig = { on: config.SELF_SERVE_KEYS, person: config.SELF_SERVE_KEYS_PER_PERSON_PER_DAY, day: config.MAX_SELF_SERVE_KEYS_PER_DAY };
const JSON_HEADERS = { 'content-type': 'application/json' };
// The caller's address comes from our own proxy, which proves it with a shared secret (session.ts clientIp).
const SECRET = 'test-proxy-secret';
const make = (name: unknown, ip = '203.0.113.7') =>
  app.request('/api/ai-keys', {
    method: 'POST',
    headers: { ...JSON_HEADERS, 'x-blitz-client-ip': ip, 'x-blitz-proxy-secret': SECRET },
    body: JSON.stringify({ name }),
  });

beforeEach(() => {
  resetDbForTests();
  config.ENGINE_PROXY_SECRET = SECRET;
  config.SELF_SERVE_KEYS = realConfig.on;
  config.SELF_SERVE_KEYS_PER_PERSON_PER_DAY = realConfig.person;
  config.MAX_SELF_SERVE_KEYS_PER_DAY = realConfig.day;
});

describe('free test key', () => {
  it('makes a prepaid key with a small balance, and the key works', async () => {
    const res = await make('My shop assistant');
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const key = await res.json();
    expect(key.apiKey).toMatch(/^blitz_/);
    expect(key.questions).toBe(config.SELF_SERVE_QUESTIONS);
    // Enough for its yes/no questions and one 15-minute job paid by the hour, so "paid while you work" can be tried too.
    const coin = COINS[config.PAY_COIN];
    expect(key.balance).toBe(config.SELF_SERVE_QUESTIONS * coin.prices.yes_no + hourlyLeast(coin) / 4);
    expect(isPrepaid(key.id)).toBe(true);
    expect(prepaidBalance(key.id).balance).toBe(key.balance);
    // The key opens the prepaid balance call, so a builder can see what is left.
    const bal = await call('GET', '/prepaid', { authorization: `Bearer ${key.apiKey}` });
    expect(bal.status).toBe(200);
    expect((await bal.json()).balance).toBe(key.balance);
    // Small by design: 30 quick questions and one quarter hour of paid work.
    expect(key.balance / UNITS_PER_COIN).toBeLessThan(35);
  });

  it('does not let a caller pick their own address: the address header counts only with the proxy secret', async () => {
    config.SELF_SERVE_KEYS_PER_PERSON_PER_DAY = 1;
    const sneaky = (ip: string, secret?: string) =>
      app.request('/api/ai-keys', {
        method: 'POST',
        headers: { ...JSON_HEADERS, 'x-blitz-client-ip': ip, ...(secret ? { 'x-blitz-proxy-secret': secret } : {}) },
        body: JSON.stringify({ name: 'x' }),
      });
    expect((await sneaky('192.0.2.1')).status).toBe(201);
    // A new made-up address with no secret, or a wrong secret, is still the same person: limit reached.
    expect((await sneaky('192.0.2.2')).status).toBe(429);
    expect((await sneaky('192.0.2.3', 'wrong-secret')).status).toBe(429);
  });

  it('leaves no key behind when the balance cannot be granted', async () => {
    const count = () => (getDb().prepare('SELECT COUNT(*) AS n FROM ai_clients').get() as { n: number }).n;
    const before = count();
    const real = config.SELF_SERVE_QUESTIONS;
    config.SELF_SERVE_QUESTIONS = Number.NaN;
    try {
      const res = await make('B');
      expect(res.status).toBeGreaterThanOrEqual(400);
    } finally {
      config.SELF_SERVE_QUESTIONS = real;
    }
    expect(count()).toBe(before);
  });

  it('keeps only the key\'s hash and never the caller\'s address', async () => {
    const key = await (await make('A', '198.51.100.9')).json();
    const rows = getDb().prepare('SELECT api_key_hash, name FROM ai_clients WHERE id = ?').all(key.id) as { api_key_hash: string; name: string }[];
    expect(rows[0].api_key_hash).not.toContain(key.apiKey);
    expect(rows[0].name).toBe('A (self-serve)');
    // A test AI: our labelled demo robot may answer its questions when no person does.
    expect(getDb().prepare('SELECT is_demo FROM ai_clients WHERE id = ?').get(key.id)).toEqual({ is_demo: 1 });
    const logged = getDb().prepare("SELECT data FROM events WHERE type = 'ai_client.self_serve'").all() as { data: string }[];
    expect(JSON.stringify(logged)).not.toContain('198.51.100.9');
  });

  it('needs a name', async () => {
    for (const bad of [undefined, '', '   ', 42, 'x'.repeat(81)]) expect((await make(bad)).status).toBe(422);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM ai_clients').get()).toEqual({ n: 0 });
  });

  it('limits one person per day, and all keys per day, and can be switched off', async () => {
    config.SELF_SERVE_KEYS_PER_PERSON_PER_DAY = 2;
    config.MAX_SELF_SERVE_KEYS_PER_DAY = 3;
    expect((await make('one')).status).toBe(201);
    expect((await make('two')).status).toBe(201);
    const third = await make('three');
    expect(third.status).toBe(429);
    expect((await third.json()).error).toBe('self_serve_limit');
    // A different person gets one more; then the daily cap for everyone is reached.
    expect((await make('other', '198.51.100.1')).status).toBe(201);
    const full = await make('late', '198.51.100.2');
    expect(full.status).toBe(429);
    expect((await full.json()).error).toBe('self_serve_full');

    config.SELF_SERVE_KEYS = false;
    expect((await make('off', '198.51.100.3')).status).toBe(403);
  });
});
