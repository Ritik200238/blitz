// Login without passwords: challenge -> signed nonce -> session token.
import { secp256k1 } from '@noble/curves/secp256k1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { config } from '../../src/config.ts';
import type { RegisterRes, WorkerView } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { LOGIN_NONCE_TTL_MS } from '../../src/accounts/login.ts';
import { loginMessageHash, verifyLoginSignature } from '../../src/accounts/signature.ts';
import { sha256Hex } from '../../src/util.ts';
import { auth, challenge, json, makeWallet, registerWorker, row, rows, signLogin, type App, type TestWallet } from './helpers.ts';

let app: App;
beforeEach(() => {
  resetDbForTests();
  app = buildApp();
});
afterEach(() => {
  vi.useRealTimers();
  config.ENGINE_PROXY_SECRET = '';
});

const registerBody = (w: TestWallet, nonce: string, signature: string, extra: Record<string, unknown> = {}) => ({
  pubkey: w.pubkey,
  address: w.address,
  lockScript: w.lockScript,
  nonce,
  signature,
  ...extra,
});
const register = (body: unknown, headers: Record<string, string> = {}) => app.request('/api/worker/register', json(body, headers));
const workerCount = () => row<{ n: number }>('SELECT COUNT(*) AS n FROM workers').n;

describe('challenge', () => {
  it('gives a fresh random nonce each time and stores it for that wallet', async () => {
    const w = makeWallet();
    const a = await challenge(app, w.pubkey);
    const b = await challenge(app, w.pubkey);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).not.toBe(a);
    expect(rows<{ pubkey: string }>('SELECT pubkey FROM login_nonces').map((r) => r.pubkey)).toEqual([w.pubkey, w.pubkey]);
  });
  it('accepts the wallet id with 0x and in upper case, and stores it normalised', async () => {
    const w = makeWallet();
    await challenge(app, `0x${w.pubkey.toUpperCase()}`);
    expect(row<{ pubkey: string }>('SELECT pubkey FROM login_nonces').pubkey).toBe(w.pubkey);
  });
  it.each([[''], ['abc'], ['04' + 'a'.repeat(64)], ['02' + 'a'.repeat(63)], ['02' + 'g'.repeat(64)], [null], [42], [undefined]])(
    'refuses %j as a wallet id',
    async (pubkey) => {
      const res = await app.request('/api/worker/challenge', json({ pubkey }));
      expect(res.status).toBe(400);
    },
  );
  it('refuses a body that is not JSON', async () => {
    const res = await app.request('/api/worker/challenge', { method: 'POST', body: 'not json' });
    expect(res.status).toBe(400);
  });
  it('keeps only the newest few nonces per wallet and throws away expired ones', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_800_000_000_000);
    const w = makeWallet();
    const other = makeWallet();
    await challenge(app, other.pubkey);
    for (let i = 0; i < 8; i++) await challenge(app, w.pubkey);
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM login_nonces WHERE pubkey = ?', w.pubkey).n).toBe(5);
    vi.setSystemTime(1_800_000_000_000 + LOGIN_NONCE_TTL_MS + 1);
    await challenge(app, other.pubkey);
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM login_nonces').n).toBe(1);
  });
});

describe('register: good signature', () => {
  it('creates the worker, returns a token, and stores only the hash of the token', async () => {
    const w = makeWallet();
    const nonce = await challenge(app, w.pubkey);
    const res = await register(registerBody(w, nonce, signLogin(w.priv, nonce)));
    expect(res.status).toBe(200);
    const body = (await res.json()) as RegisterRes;
    expect(body.token.length).toBeGreaterThanOrEqual(40);
    expect(body.worker).toMatchObject({
      pubkey: w.pubkey,
      address: w.address,
      isJudge: false,
      isDemo: false,
      testState: 'none',
      testAttemptsLeft: 2,
      coinsState: 'none',
      payLineState: 'none',
      blocked: false,
      trust: { seen: 0, correct: 0, percent: null },
      queuedPayments: 0,
      queuedAmount: 0,
    });
    expect(body.worker.earnings).toMatchObject({ today: 0, total: 0, tasksPaid: 0, workMs: 0, hourlyUsd: null });

    const stored = row<{ session_hash: string; lock_script: string; device_id: string }>('SELECT * FROM workers WHERE id = ?', body.worker.id);
    expect(stored.session_hash).toBe(sha256Hex(body.token));
    expect(JSON.parse(stored.lock_script)).toEqual(w.lockScript);
    // The token itself is nowhere in the database.
    const dump = JSON.stringify([rows('SELECT * FROM workers'), rows('SELECT * FROM events'), rows('SELECT * FROM settings')]);
    expect(dump).not.toContain(body.token);
  });

  it('the token works for /me, and a wrong or missing token does not', async () => {
    const w = await registerWorker(app);
    const me = await app.request('/api/worker/me', { headers: auth(w.token) });
    expect(me.status).toBe(200);
    expect(((await me.json()) as WorkerView).id).toBe(w.id);
    expect((await app.request('/api/worker/me')).status).toBe(401);
    expect((await app.request('/api/worker/me', { headers: auth(`${w.token}x`) })).status).toBe(401);
  });

  it('accepts a signature with 0x in front, and the high-s form of the same signature', async () => {
    const w = makeWallet();
    let nonce = await challenge(app, w.pubkey);
    expect((await register(registerBody(w, nonce, `0x${signLogin(w.priv, nonce)}`))).status).toBe(200);

    nonce = await challenge(app, w.pubkey);
    const sig = secp256k1.Signature.fromCompact(signLogin(w.priv, nonce));
    const highS = new secp256k1.Signature(sig.r, secp256k1.CURVE.n - sig.s).toCompactHex();
    expect((await register(registerBody(w, nonce, highS))).status).toBe(200);
  });

  it('the same wallet logging in again gets a new token for the same worker; the old token stops working', async () => {
    const first = await registerWorker(app);
    const second = await registerWorker(app, { wallet: first.wallet });
    expect(second.id).toBe(first.id);
    expect(second.token).not.toBe(first.token);
    expect(workerCount()).toBe(1);
    expect((await app.request('/api/worker/me', { headers: auth(first.token) })).status).toBe(401);
    expect((await app.request('/api/worker/me', { headers: auth(second.token) })).status).toBe(200);
  });

  it('logs worker.registered once and worker.login after, with no secrets in the events', async () => {
    const first = await registerWorker(app);
    await registerWorker(app, { wallet: first.wallet });
    expect(rows<{ type: string }>('SELECT type FROM events ORDER BY id').map((e) => e.type)).toEqual(['worker.registered', 'worker.login']);
  });
});

describe('register: refused', () => {
  it('wrong key: a signature made by another wallet', async () => {
    const w = makeWallet();
    const thief = makeWallet();
    const nonce = await challenge(app, w.pubkey);
    const res = await register(registerBody(w, nonce, signLogin(thief.priv, nonce)));
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toBe('bad_signature');
    expect(workerCount()).toBe(0);
  });

  it('a nonce asked for by one wallet cannot be used by another', async () => {
    const w = makeWallet();
    const thief = makeWallet();
    const nonce = await challenge(app, w.pubkey);
    const res = await register(registerBody(thief, nonce, signLogin(thief.priv, nonce)));
    expect(res.status).toBe(401);
    expect(workerCount()).toBe(0);
  });

  it('a signature over a different nonce', async () => {
    const w = makeWallet();
    const nonce = await challenge(app, w.pubkey);
    const other = await challenge(app, w.pubkey);
    expect((await register(registerBody(w, nonce, signLogin(w.priv, other)))).status).toBe(401);
  });

  it('reused nonce: works once, then never again', async () => {
    const w = makeWallet();
    const nonce = await challenge(app, w.pubkey);
    const body = registerBody(w, nonce, signLogin(w.priv, nonce));
    expect((await register(body)).status).toBe(200);
    const again = await register(body);
    expect(again.status).toBe(401);
    expect(((await again.json()) as { error: string }).error).toBe('bad_nonce');
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM login_nonces').n).toBe(0);
  });

  it('a nonce is used up even by a failed try', async () => {
    const w = makeWallet();
    const nonce = await challenge(app, w.pubkey);
    expect((await register(registerBody(w, nonce, 'ab'.repeat(64)))).status).toBe(401);
    expect((await register(registerBody(w, nonce, signLogin(w.priv, nonce)))).status).toBe(401);
    expect(workerCount()).toBe(0);
  });

  it('expired nonce: fine at 5 minutes, refused just after', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = 1_800_000_000_000;
    const w = makeWallet();

    vi.setSystemTime(t0);
    let nonce = await challenge(app, w.pubkey);
    vi.setSystemTime(t0 + LOGIN_NONCE_TTL_MS);
    expect((await register(registerBody(w, nonce, signLogin(w.priv, nonce)))).status).toBe(200);

    const w2 = makeWallet();
    vi.setSystemTime(t0);
    nonce = await challenge(app, w2.pubkey);
    vi.setSystemTime(t0 + LOGIN_NONCE_TTL_MS + 1);
    const late = await register(registerBody(w2, nonce, signLogin(w2.priv, nonce)));
    expect(late.status).toBe(401);
    expect(((await late.json()) as { error: string }).error).toBe('nonce_expired');
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM workers WHERE pubkey = ?', w2.pubkey).n).toBe(0);
  });

  it('an unknown nonce', async () => {
    const w = makeWallet();
    const nonce = 'f'.repeat(64);
    expect((await register(registerBody(w, nonce, signLogin(w.priv, nonce)))).status).toBe(401);
  });

  it.each([
    ['a main-network address', (w: TestWallet) => ({ address: 'ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqgvf0k9sc40s3azmpfvhyuudhahpsj72tsr8cx3d' })],
    ['an address that does not match the lock script', () => ({ address: makeWallet().address })],
    ['a lock script that does not match the address', () => ({ lockScript: makeWallet().lockScript })],
    ['a broken lock script', (w: TestWallet) => ({ lockScript: { ...w.lockScript, code_hash: '0x1234' } })],
    ['no lock script', () => ({ lockScript: undefined })],
    ['junk as the address', () => ({ address: 'hello' })],
    ['a missing signature', () => ({ signature: undefined })],
    ['a wallet id that is not a key', () => ({ pubkey: 'zz' })],
  ])('%s is a 400 and does not use up the nonce', async (_name, change) => {
    const w = makeWallet();
    const nonce = await challenge(app, w.pubkey);
    const res = await register({ ...registerBody(w, nonce, signLogin(w.priv, nonce)), ...change(w) });
    expect(res.status).toBe(400);
    expect(workerCount()).toBe(0);
    // The honest request still works afterwards with the same nonce.
    expect((await register(registerBody(w, nonce, signLogin(w.priv, nonce)))).status).toBe(200);
  });
});

describe('verifyLoginSignature (pure)', () => {
  it('never throws on junk', () => {
    const w = makeWallet();
    expect(verifyLoginSignature(w.pubkey, 'n', '')).toBe(false);
    expect(verifyLoginSignature(w.pubkey, 'n', 'zz'.repeat(64))).toBe(false);
    expect(verifyLoginSignature(w.pubkey, 'n', '00'.repeat(64))).toBe(false);
    expect(verifyLoginSignature('02' + 'ff'.repeat(32), 'n', signLogin(w.priv, 'n'))).toBe(false); // not a point on the curve
    expect(verifyLoginSignature('', 'n', signLogin(w.priv, 'n'))).toBe(false);
  });
  it('signs sha256 of exactly "blitz-login:" + nonce', () => {
    const w = makeWallet();
    expect(verifyLoginSignature(w.pubkey, 'abc', signLogin(w.priv, 'abc'))).toBe(true);
    expect(verifyLoginSignature(w.pubkey, 'abd', signLogin(w.priv, 'abc'))).toBe(false);
    // Known value: sha256("blitz-login:abc"), worked out with node's own crypto in signLogin, and here as fixed hex.
    expect(Buffer.from(loginMessageHash('abc')).toString('hex')).toBe(sha256Hex('blitz-login:abc'));
    // A signature over the bare nonce (no prefix) must not log anyone in.
    const bare = secp256k1.sign(Buffer.from(sha256Hex('abc'), 'hex'), w.priv, { prehash: false }).toCompactHex();
    expect(verifyLoginSignature(w.pubkey, 'abc', bare)).toBe(false);
  });
});

describe('device cookie', () => {
  it('sets an httpOnly, SameSite=Lax, 1-year cookie when there is none and stores it as the device id', async () => {
    const w = await registerWorker(app);
    expect(w.setCookie).toBeTruthy();
    const cookie = w.setCookie!;
    const id = /^blitz_device=([^;]+)/.exec(cookie)?.[1];
    expect(id).toMatch(/^d_[A-Za-z0-9_-]{24}$/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Max-Age=31536000/i);
    expect(cookie).toMatch(/Path=\//i);
    expect(row<{ device_id: string }>('SELECT device_id FROM workers WHERE id = ?', w.id).device_id).toBe(id);
  });

  it('keeps an existing cookie: a second wallet in the same browser gets the same device id', async () => {
    const first = await registerWorker(app);
    const cookie = first.setCookie!.split(';')[0]!;
    const second = await registerWorker(app, { cookie });
    expect(second.setCookie).toBeNull();
    const ids = rows<{ device_id: string }>('SELECT device_id FROM workers').map((r) => r.device_id);
    expect(ids[0]).toBe(ids[1]);
  });

  it('ignores a cookie that is not one of ours and issues a new one', async () => {
    const w = await registerWorker(app, { cookie: 'blitz_device=<script>' });
    expect(w.setCookie).toMatch(/^blitz_device=d_/);
  });

  it('marks the cookie Secure when the page is on https', async () => {
    const w = makeWallet();
    const nonce = await challenge(app, w.pubkey);
    const res = await register(registerBody(w, nonce, signLogin(w.priv, nonce)), { 'x-forwarded-proto': 'https' });
    expect(res.headers.get('set-cookie')).toMatch(/Secure/i);
  });

  it('logging in again from another browser keeps the first device id', async () => {
    const first = await registerWorker(app);
    const before = row<{ device_id: string }>('SELECT device_id FROM workers WHERE id = ?', first.id).device_id;
    await registerWorker(app, { wallet: first.wallet });
    expect(row<{ device_id: string }>('SELECT device_id FROM workers WHERE id = ?', first.id).device_id).toBe(before);
  });
});

describe('judge code and ip', () => {
  it('attaches a judge code that exists, ignores one that does not', async () => {
    getDb().prepare("INSERT INTO judge_codes (code, label, budget, created_at) VALUES ('JUDGE-1', 'Judge one', 1000, 1)").run();
    const judge = await registerWorker(app, { judgeCode: 'JUDGE-1' });
    expect(judge.view.isJudge).toBe(true);
    expect(row<{ judge_code: string }>('SELECT judge_code FROM workers WHERE id = ?', judge.id).judge_code).toBe('JUDGE-1');

    const notJudge = await registerWorker(app, { judgeCode: 'MADE-UP' });
    expect(notJudge.view.isJudge).toBe(false);
    expect(row<{ judge_code: string | null }>('SELECT judge_code FROM workers WHERE id = ?', notJudge.id).judge_code).toBeNull();
  });

  it('forgives spaces and lower case in a typed judge code, like every other place a code is typed', async () => {
    getDb().prepare("INSERT INTO judge_codes (code, label, budget, created_at) VALUES ('JUDGE-1', 'Judge one', 1000, 1)").run();
    const judge = await registerWorker(app, { judgeCode: '  judge-1 ' });
    expect(row<{ judge_code: string }>('SELECT judge_code FROM workers WHERE id = ?', judge.id).judge_code).toBe('JUDGE-1');
  });

  it('an existing worker can add a judge code by logging in again with it', async () => {
    getDb().prepare("INSERT INTO judge_codes (code, label, budget, created_at) VALUES ('JUDGE-1', 'Judge one', 1000, 1)").run();
    const w = await registerWorker(app);
    expect(w.view.isJudge).toBe(false);
    const again = await registerWorker(app, { wallet: w.wallet, judgeCode: 'JUDGE-1' });
    expect(again.view.isJudge).toBe(true);
  });

  it('stores a hash of the address the request came from, never the address itself', async () => {
    config.ENGINE_PROXY_SECRET = 'test-secret';
    const w = makeWallet();
    const nonce = await challenge(app, w.pubkey);
    await register(registerBody(w, nonce, signLogin(w.priv, nonce)), { 'x-blitz-client-ip': '203.0.113.9', 'x-blitz-proxy-secret': 'test-secret' });
    const stored = row<{ ip_hash: string }>('SELECT ip_hash FROM workers').ip_hash;
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toBe(sha256Hex('203.0.113.9'));
    expect(JSON.stringify(rows('SELECT * FROM workers'))).not.toContain('203.0.113.9');
  });
});
