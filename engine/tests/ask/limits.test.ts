// Guessing judge codes is slowed per address (only an address our own proxy vouches for counts), a valid code always passes, and no request body may be large.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { config } from '../../src/config.ts';
import { resetDbForTests } from '../../src/db.ts';
import { badCodesAll, badCodesByIp } from '../../src/routes/be-the-ai.ts';
import { CLIENT_IP_HEADER, PROXY_SECRET_HEADER } from '../../src/session.ts';
import { FailureLimiter } from '../../src/util.ts';
import { addJudgeCode } from './helpers.ts';

const app = buildApp();
const CODE = 'GOOD-CODE-AAAA-BBBB-CCCC';
const SECRET = 'test-proxy-secret-0123456789';
/** A call as our screens' proxy passes it on: the address it saw, proved with the shared secret. */
const viaProxy = (code: string, ip: string, secret = SECRET) =>
  app.request('/api/be-the-ai/status', {
    headers: { 'x-judge-code': code, [CLIENT_IP_HEADER]: ip, [PROXY_SECRET_HEADER]: secret },
  });
const direct = (code: string, headers: Record<string, string> = {}) =>
  app.request('/api/be-the-ai/status', { headers: { 'x-judge-code': code, ...headers } });

beforeEach(() => {
  resetDbForTests();
  badCodesByIp.clear();
  badCodesAll.clear();
  config.ENGINE_PROXY_SECRET = SECRET;
  config.DEMO_AI_URL = 'http://127.0.0.1:1'; // never reach a real demo AI from a test
  addJudgeCode(CODE, 1_000_000_000);
});
afterEach(() => {
  config.ENGINE_PROXY_SECRET = '';
});

describe('judge code guessing', () => {
  it('slows down one address after 30 wrong codes; a valid code still passes, and other addresses are not affected', async () => {
    for (let i = 0; i < 30; i++) expect((await viaProxy(`WRONG-${i}`, '198.51.100.7')).status).toBe(401);
    expect((await viaProxy('WRONG-X', '198.51.100.7')).status).toBe(429);
    expect((await viaProxy(CODE, '198.51.100.7')).status).toBe(200);
    expect((await viaProxy(CODE.toLowerCase(), '198.51.100.8')).status).toBe(200);
    expect((await viaProxy('WRONG-Y', '198.51.100.8')).status).toBe(401);
  });

  it('a caller cannot dodge the limit by writing a new X-Forwarded-For each time', async () => {
    for (let i = 0; i < 30; i++) await direct(`WRONG-${i}`, { 'x-forwarded-for': `10.0.0.${i}` });
    expect((await direct('WRONG-X', { 'x-forwarded-for': '10.0.0.200' })).status).toBe(429);
  });

  it('a caller cannot name its own address without the shared secret', async () => {
    for (let i = 0; i < 30; i++) await viaProxy(`WRONG-${i}`, `10.0.1.${i}`, 'guessed-secret');
    expect((await viaProxy('WRONG-X', '10.0.1.200', 'guessed-secret')).status).toBe(429);
    expect((await direct('WRONG-Y', { [CLIENT_IP_HEADER]: '10.0.1.201' })).status).toBe(429);
  });

  it('with no secret set, the named address is ignored', async () => {
    config.ENGINE_PROXY_SECRET = '';
    for (let i = 0; i < 30; i++) await viaProxy(`WRONG-${i}`, `10.0.2.${i}`, '');
    expect((await viaProxy('WRONG-X', '10.0.2.200', '')).status).toBe(429);
  });
});

describe('failure limiter size', () => {
  it('never keeps more addresses than its cap, and drops the oldest first', () => {
    const limiter = new FailureLimiter(3, 60_000, 100);
    for (let i = 0; i < 1000; i++) limiter.note(`ip-${i}`, 1_000 + i);
    expect(limiter.size).toBe(100);
    limiter.note('ip-999', 2_000);
    limiter.note('ip-999', 2_001);
    expect(limiter.blocked('ip-999', 2_002)).toBe(true);
  });

  it('forgets addresses whose failures are past the window', () => {
    const limiter = new FailureLimiter(3, 60_000, 2);
    limiter.note('a', 0);
    limiter.note('b', 0);
    limiter.note('c', 120_000); // over the cap: a and b have expired, so they go first
    expect(limiter.size).toBe(1);
    expect(limiter.blocked('a', 120_000)).toBe(false);
  });
});

describe('request size', () => {
  it('refuses any body over 16 KB with a plain message, before any route reads it', async () => {
    const res = await app.request('/api/worker/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer nobody' },
      body: JSON.stringify({ pad: 'x'.repeat(17 * 1024) }),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ retry: 'no', error: 'too_large', message: 'That request is too big.' });
  });

  it('the largest real request (a sync with 200 settled hashes) fits', async () => {
    const body = JSON.stringify({
      hubConnected: true,
      payLine: { state: 'CHANNEL_READY', local: 1e10, remote: 1e10, outpoint: '0x' + 'ab'.repeat(36) },
      settled: Array.from({ length: 200 }, () => '0x' + 'cd'.repeat(32)),
    });
    expect(body.length).toBeLessThan(16 * 1024);
    const res = await app.request('/api/worker/sync', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer nobody' }, body });
    expect(res.status).toBe(401); // got past the size check to the session check
  });
});
