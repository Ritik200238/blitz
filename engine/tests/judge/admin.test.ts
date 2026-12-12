// The admin API: the password lock, tasks, the pause switch, flags and the budget numbers.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { config } from '../../src/config.ts';
import { COINS } from '../../src/contract.ts';
import { getDb } from '../../src/db.ts';
import { lockScriptOfPrivateKey, testnetAddressOf } from '../../src/judge/ckb-address.ts';
import type { AdminBudgetRes, AdminFlagsRes, AdminStatusRes, AdminTask, AdminTasksRes } from '../../src/judge/judge-api.ts';
import { checkTaskInput } from '../../src/judge/task-input.ts';
import { isPaused } from '../../src/session.ts';
import {
  ADMIN_PASSWORD, AI_PUBKEY, HUB_LOCK, addAnswer, addEvent, addJudgeCode, addPayment, addTaskRow, addWorker, adminHeaders,
  freshWorld, judgeHeaders, type FakeWallets,
} from './helpers.ts';

let app: ReturnType<typeof buildApp>;
let wallets: FakeWallets;
beforeEach(() => {
  wallets = freshWorld();
  app = buildApp();
});

const get = (path: string, headers: Record<string, string> = adminHeaders()) => app.request(`/api/admin${path}`, { headers });
const post = (path: string, body?: unknown, headers: Record<string, string> = adminHeaders()) =>
  app.request(`/api/admin${path}`, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });

const ROUTES: [string, string][] = [
  ['GET', '/status'], ['POST', '/pause'], ['POST', '/resume'],
  ['GET', '/tasks'], ['POST', '/tasks'], ['POST', '/tasks/t_x/cancel'],
  ['GET', '/judge-codes'], ['POST', '/judge-codes'], ['POST', '/judge-codes/ABCD/budget'], ['DELETE', '/judge-codes/ABCD'],
  ['GET', '/flags'], ['POST', '/workers/w_x/block'], ['POST', '/workers/w_x/unblock'], ['POST', '/workers/w_x/demo'],
  ['POST', '/payments/p_x/retry'],
  ['GET', '/budget'], ['GET', '/no-such-route'],
];

describe('admin: the password lock', () => {
  for (const [method, path] of ROUTES) {
    it(`${method} ${path}: no password and wrong passwords get 401`, async () => {
      const code = addJudgeCode();
      const attempts: Record<string, string>[] = [
        {},
        { authorization: 'Bearer wrong-password' },
        { authorization: `Bearer ${ADMIN_PASSWORD}x` },
        { authorization: `Bearer ${ADMIN_PASSWORD.slice(0, -1)}` },
        { authorization: 'Bearer ' },
        { authorization: ADMIN_PASSWORD }, // not a Bearer token
        { authorization: `Basic ${ADMIN_PASSWORD}` },
        judgeHeaders(code), // a judge is not an admin
        { ...judgeHeaders(code), authorization: `Bearer ${code}` },
      ];
      for (const headers of attempts) {
        const res = await app.request(`/api/admin${path}`, { method, headers });
        expect(res.status, JSON.stringify(headers)).toBe(401);
        expect(((await res.json()) as { error: string }).error).toBe('not_admin');
      }
    });
  }

  it('the right password gets in', async () => {
    const res = await get('/status');
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminStatusRes;
    expect(body).toEqual({ paused: false, workers: 0, openTasks: 0, flagged: 0, judgeCodes: 0, refundsStuck: 0 });
  });

  it('with no admin password set on the server, nobody gets in (not even with an empty one)', async () => {
    config.ADMIN_PASSWORD = '';
    const tries: Record<string, string>[] = [{}, { authorization: 'Bearer ' }, { authorization: 'Bearer' }, adminHeaders()];
    for (const headers of tries) {
      expect((await app.request('/api/admin/status', { headers })).status).toBe(401);
    }
  });

  it('too many wrong passwords from one address: that address waits, even with the right one; others do not', async () => {
    config.ENGINE_PROXY_SECRET = 'test-secret';
    const from = (ip: string, password: string) => ({ authorization: `Bearer ${password}`, 'x-blitz-client-ip': ip, 'x-blitz-proxy-secret': 'test-secret' });
    for (let i = 0; i < 10; i++) expect((await get('/status', from('198.51.100.1', 'guess'))).status).toBe(401);
    const locked = await get('/status', from('198.51.100.1', ADMIN_PASSWORD));
    expect(locked.status).toBe(429);
    expect(((await locked.json()) as { error: string }).error).toBe('slow_down');
    expect((await get('/status', from('198.51.100.2', ADMIN_PASSWORD))).status).toBe(200);
  });

  it('nothing changes when the lock refuses', async () => {
    await post('/pause', undefined, { authorization: 'Bearer nope' });
    await post('/tasks', { kind: 'platform', question: 'Is the sky blue?', answerType: 'yes_no' }, { authorization: 'Bearer nope', 'content-type': 'application/json' });
    expect(isPaused()).toBe(false);
    expect((getDb().prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n).toBe(0);
  });
});

describe('admin: adding tasks', () => {
  it('adds a normal task with our price for its answer type', async () => {
    for (const answerType of ['yes_no', 'number'] as const) {
      const res = await post('/tasks', { kind: 'platform', question: `  Is this a ${answerType}   question?  `, answerType });
      expect(res.status).toBe(201);
      const { task } = (await res.json()) as { task: AdminTask };
      expect(task.price).toBe(COINS.ckb.prices[answerType]);
      expect(task.question).toBe(`Is this a ${answerType} question?`);
      expect(task).toMatchObject({ kind: 'platform', state: 'open', workersNeeded: 1, knownAnswer: null, options: null, answers: 0, payments: 0 });
      const row = getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(task.id) as { kind: string; price: number; state: string };
      expect(row).toMatchObject({ kind: 'platform', price: COINS.ckb.prices[answerType], state: 'open' });
      expect(getDb().prepare('SELECT COUNT(*) AS n FROM known_answers WHERE task_id = ?').get(task.id)).toEqual({ n: 0 });
    }
  });

  it('adds a choice task, a majority task and a custom price', async () => {
    const res = await post('/tasks', { kind: 'platform', question: 'Which animal is this?', answerType: 'choice', options: [' Cat ', 'Dog', 'Bird'], workersNeeded: 3, price: 700_000_000 });
    expect(res.status).toBe(201);
    const { task } = (await res.json()) as { task: AdminTask };
    expect(task).toMatchObject({ options: ['Cat', 'Dog', 'Bird'], workersNeeded: 3, price: 700_000_000 });
    expect(JSON.parse((getDb().prepare('SELECT options FROM tasks WHERE id = ?').get(task.id) as { options: string }).options)).toEqual(['Cat', 'Dog', 'Bird']);
  });

  it('adds a hidden check and a test question together with the right answer', async () => {
    const hidden = (await (await post('/tasks', { kind: 'golden', question: 'Is fire cold?', answerType: 'yes_no', knownAnswer: false })).json()) as { task: AdminTask };
    const test = (await (await post('/tasks', { kind: 'test', question: 'Pick the fruit', answerType: 'choice', options: ['Car', 'Apple'], knownAnswer: 1 })).json()) as { task: AdminTask };
    const num = (await (await post('/tasks', { kind: 'golden', question: 'How many legs has a cat?', answerType: 'number', knownAnswer: 4 })).json()) as { task: AdminTask };
    expect(hidden.task).toMatchObject({ kind: 'golden', knownAnswer: false });
    expect(test.task).toMatchObject({ kind: 'test', knownAnswer: 1 });
    expect(num.task).toMatchObject({ kind: 'golden', knownAnswer: 4 });
    const rows = getDb().prepare('SELECT task_id, answer, use FROM known_answers ORDER BY rowid').all();
    expect(rows).toEqual([
      { task_id: hidden.task.id, answer: 'false', use: 'hidden' },
      { task_id: test.task.id, answer: '1', use: 'test' },
      { task_id: num.task.id, answer: '4', use: 'hidden' },
    ]);
  });

  const base = { kind: 'platform', question: 'Is the sky blue?', answerType: 'yes_no' };
  const badInputs: [string, unknown, string][] = [
    ['not an object', [1, 2], 'bad_body'],
    ['unknown field', { ...base, known_answer: true }, 'bad_known_answer'],
    ['missing kind', { question: 'Is the sky blue?', answerType: 'yes_no' }, 'bad_kind'],
    ['kind ai cannot be added by hand', { ...base, kind: 'ai' }, 'bad_kind'],
    ['missing question', { kind: 'platform', answerType: 'yes_no' }, 'bad_question'],
    ['question too short', { ...base, question: ' Hi ' }, 'bad_question'],
    ['question too long', { ...base, question: 'x'.repeat(301) }, 'bad_question'],
    ['question not text', { ...base, question: 42 }, 'bad_question'],
    ['context not text', { ...base, context: 7 }, 'bad_context'],
    ['context too long', { ...base, context: 'c'.repeat(1001) }, 'bad_context'],
    ['unknown answer type', { ...base, answerType: 'text' }, 'bad_answerType'],
    ['typed answers are never allowed', { ...base, answerType: 'string' }, 'bad_answerType'],
    ['choice without options', { ...base, answerType: 'choice' }, 'bad_options'],
    ['choice with 1 option', { ...base, answerType: 'choice', options: ['Only'] }, 'bad_options'],
    ['choice with 7 options', { ...base, answerType: 'choice', options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, 'bad_options'],
    ['choice with an empty option', { ...base, answerType: 'choice', options: ['a', '  '] }, 'bad_options'],
    ['choice with a repeated option', { ...base, answerType: 'choice', options: ['Cat', 'cat'] }, 'bad_options'],
    ['choice with a non-text option', { ...base, answerType: 'choice', options: ['a', 2] }, 'bad_options'],
    ['choice option too long', { ...base, answerType: 'choice', options: ['a', 'b'.repeat(81)] }, 'bad_options'],
    ['options on a yes/no task', { ...base, options: ['Yes', 'No'] }, 'bad_options'],
    ['price as text', { ...base, price: '300000000' }, 'bad_price'],
    ['price not whole', { ...base, price: 3.5 }, 'bad_price'],
    ['price zero', { ...base, price: 0 }, 'bad_price'],
    ['price negative', { ...base, price: -300_000_000 }, 'bad_price'],
    ['price typed in CKB by mistake', { ...base, price: 3 }, 'bad_price'],
    ['price far too high', { ...base, price: 51 * 100_000_000 }, 'bad_price'],
    ['2 workers', { ...base, workersNeeded: 2 }, 'bad_workersNeeded'],
    ['5 workers', { ...base, workersNeeded: 5 }, 'bad_workersNeeded'],
    ['majority on a hidden check', { ...base, kind: 'golden', knownAnswer: true, workersNeeded: 3 }, 'bad_workersNeeded'],
    ['known answer on a normal task', { ...base, knownAnswer: true }, 'bad_knownAnswer'],
    ['hidden check without an answer', { ...base, kind: 'golden' }, 'bad_knownAnswer'],
    ['test question without an answer', { ...base, kind: 'test' }, 'bad_knownAnswer'],
    ['yes/no answered with a number', { ...base, kind: 'golden', knownAnswer: 1 }, 'bad_knownAnswer'],
    ['yes/no answered with text', { ...base, kind: 'golden', knownAnswer: 'yes' }, 'bad_knownAnswer'],
    ['choice answer out of range', { ...base, kind: 'golden', answerType: 'choice', options: ['a', 'b'], knownAnswer: 2 }, 'bad_knownAnswer'],
    ['choice answer negative', { ...base, kind: 'golden', answerType: 'choice', options: ['a', 'b'], knownAnswer: -1 }, 'bad_knownAnswer'],
    ['choice answer not whole', { ...base, kind: 'golden', answerType: 'choice', options: ['a', 'b'], knownAnswer: 0.5 }, 'bad_knownAnswer'],
    ['choice answered with the option text', { ...base, kind: 'golden', answerType: 'choice', options: ['a', 'b'], knownAnswer: 'a' }, 'bad_knownAnswer'],
    ['choice answered with true', { ...base, kind: 'golden', answerType: 'choice', options: ['a', 'b'], knownAnswer: true }, 'bad_knownAnswer'],
    ['number answered with true', { ...base, kind: 'test', answerType: 'number', knownAnswer: true }, 'bad_knownAnswer'],
    ['number answered with text', { ...base, kind: 'test', answerType: 'number', knownAnswer: '4' }, 'bad_knownAnswer'],
  ];
  for (const [name, body, error] of badInputs) {
    it(`refuses: ${name}`, async () => {
      const res = await post('/tasks', body);
      expect([400, 422]).toContain(res.status);
      const json = (await res.json()) as { error: string; message: string };
      // "bad_json" is what a non-object body gets from the route itself.
      expect(error === 'bad_body' ? ['bad_body', 'bad_json'] : [error]).toContain(json.error);
      expect(json.message.length).toBeGreaterThan(5);
      expect(getDb().prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });
      expect(getDb().prepare('SELECT COUNT(*) AS n FROM known_answers').get()).toEqual({ n: 0 });
    });
  }

  it('refuses numbers that are not finite (they cannot even be sent as JSON, so checked directly)', () => {
    for (const knownAnswer of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(checkTaskInput({ kind: 'golden', question: 'How many?', answerType: 'number', knownAnswer })).toMatchObject({ ok: false, field: 'knownAnswer' });
    }
    expect(checkTaskInput({ kind: 'golden', question: 'How many?', answerType: 'number', knownAnswer: -2.5 })).toMatchObject({ ok: true });
  });

  it('refuses a body that is not JSON', async () => {
    const res = await app.request('/api/admin/tasks', { method: 'POST', headers: adminHeaders(), body: '{not json' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('bad_json');
  });

  it('refuses the same open question twice (double click)', async () => {
    expect((await post('/tasks', base)).status).toBe(201);
    const again = await post('/tasks', base);
    expect(again.status).toBe(409);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 1 });
  });
});

describe('admin: listing and cancelling tasks', () => {
  it('lists tasks with answer and payment counts, newest first', async () => {
    const worker = addWorker();
    const older = addTaskRow({ question: 'Older question?', created_at: 1000 });
    const newer = addTaskRow({ question: 'Newer question?', created_at: 2000, kind: 'golden' }, { answer: true, use: 'hidden' });
    const a1 = addAnswer(older, worker.id, true);
    addPayment(a1, worker.id, older);
    const worker2 = addWorker();
    const a2 = addAnswer(older, worker2.id, false);
    addPayment(a2, worker2.id, older, { state: 'awaiting_invoice', paid_at: null, pay_ms: null });
    addAnswer(newer, worker.id, null, { value: null, check_state: 'started', submitted_at: null }); // only started: not an answer yet

    const body = (await (await get('/tasks')).json()) as AdminTasksRes;
    expect(body.tasks.map((t) => t.id)).toEqual([newer, older]);
    expect(body.tasks[1]).toMatchObject({ answers: 2, payments: 2, paid: 1, knownAnswer: null });
    expect(body.tasks[0]).toMatchObject({ answers: 0, payments: 0, paid: 0, knownAnswer: true, kind: 'golden' });
    expect(body.open).toEqual({ platform: 1, ai: 0, golden: 1, test: 0 });

    const onlyHidden = (await (await get('/tasks?kind=golden')).json()) as AdminTasksRes;
    expect(onlyHidden.tasks.map((t) => t.id)).toEqual([newer]);
  });

  it('cancels an open task once', async () => {
    const id = addTaskRow();
    const res = await post(`/tasks/${id}/cancel`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { task: AdminTask }).task.state).toBe('cancelled');
    expect((getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(id) as { state: string }).state).toBe('cancelled');

    const again = await post(`/tasks/${id}/cancel`);
    expect(again.status).toBe(409);
    expect((await post('/tasks/t_missing/cancel')).status).toBe(404);
  });

  it('does not cancel a task that is already settled', async () => {
    const id = addTaskRow({ state: 'settled' });
    expect((await post(`/tasks/${id}/cancel`)).status).toBe(409);
    expect((getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(id) as { state: string }).state).toBe('settled');
  });
});

describe('admin: the pause switch', () => {
  it('pauses and resumes, and says so in status', async () => {
    expect(isPaused()).toBe(false);
    const paused = (await (await post('/pause')).json()) as AdminStatusRes;
    expect(paused.paused).toBe(true);
    expect(isPaused()).toBe(true);
    expect(getDb().prepare("SELECT value FROM settings WHERE key = 'paused'").get()).toEqual({ value: '1' });
    expect(((await (await get('/status')).json()) as AdminStatusRes).paused).toBe(true);

    await post('/pause'); // twice is fine and writes one event only
    const resumed = (await (await post('/resume')).json()) as AdminStatusRes;
    expect(resumed.paused).toBe(false);
    expect(isPaused()).toBe(false);
    const events = getDb().prepare("SELECT type FROM events WHERE type LIKE 'admin.%' ORDER BY id").all();
    expect(events).toEqual([{ type: 'admin.paused' }, { type: 'admin.resumed' }]);
  });
});

describe('admin: flags', () => {
  it('lists blocked workers and workers with a payment flag, with the reason', async () => {
    const fine = addWorker();
    const blocked = addWorker({ blocked: 1, blocked_reason: 'Under 75% on hidden checks', golden_seen: 8, golden_correct: 4 });
    const flagged = addWorker({ is_demo: 1 });
    addEvent('payment.flag', { workerId: flagged.id, paymentId: 'p_1' }, { reason: 'Paid twice for one answer' });
    addEvent('payment.paid', { workerId: fine.id });

    const body = (await (await get('/flags')).json()) as AdminFlagsRes;
    expect(body.workers.map((w) => w.id).sort()).toEqual([blocked.id, flagged.id].sort());
    const b = body.workers.find((w) => w.id === blocked.id)!;
    expect(b).toMatchObject({ blocked: true, blockedReason: 'Under 75% on hidden checks', hiddenChecks: { seen: 8, correct: 4, percent: 50 }, flags: [] });
    const f = body.workers.find((w) => w.id === flagged.id)!;
    expect(f).toMatchObject({ blocked: false, isDemo: true });
    expect(f.flags).toEqual([{ at: expect.any(Number), reason: 'Paid twice for one answer', paymentId: 'p_1' }]);
    expect(((await (await get('/status')).json()) as AdminStatusRes).flagged).toBe(2);
  });

  it('unblocks with a fresh start, so the next hidden check does not block again', async () => {
    const w = addWorker({ blocked: 1, blocked_reason: 'Under 75%', golden_seen: 8, golden_correct: 4 });
    const res = await post(`/workers/${w.id}/unblock`);
    expect(res.status).toBe(200);
    expect(getDb().prepare('SELECT blocked, blocked_reason, golden_seen, golden_correct FROM workers WHERE id = ?').get(w.id))
      .toEqual({ blocked: 0, blocked_reason: null, golden_seen: 0, golden_correct: 0 });
    expect((await post(`/workers/${w.id}/unblock`)).status).toBe(409);
    expect((await post('/workers/w_missing/unblock')).status).toBe(404);
  });

  it('can unblock and keep the counters, and block by hand with a reason', async () => {
    const w = addWorker({ blocked: 1, blocked_reason: 'x', golden_seen: 8, golden_correct: 4 });
    await post(`/workers/${w.id}/unblock`, { freshStart: false });
    expect(getDb().prepare('SELECT blocked, golden_seen, golden_correct FROM workers WHERE id = ?').get(w.id)).toEqual({ blocked: 0, golden_seen: 8, golden_correct: 4 });

    expect((await post(`/workers/${w.id}/block`, {})).status).toBe(422);
    const res = await post(`/workers/${w.id}/block`, { reason: '  Same person, many wallets ' });
    expect(res.status).toBe(200);
    expect(getDb().prepare('SELECT blocked, blocked_reason FROM workers WHERE id = ?').get(w.id)).toEqual({ blocked: 1, blocked_reason: 'Same person, many wallets' });
    expect((await post(`/workers/${w.id}/unblock`, { freshStart: 'yes' })).status).toBe(422);
  });
});

describe('admin: budget (read-only numbers)', () => {
  it('adds up the pay lines, the on-chain money and today\'s new workers', async () => {
    const now = Date.now();
    const w1 = addWorker({ coins_sent_at: now });
    const w2 = addWorker({ coins_sent_at: now - 30 * 3600_000 }); // more than a day ago
    addWorker({ coins_state: 'denied', coins_denied_reason: 'daily_cap' });
    addWorker({ coins_sent_at: now, judge_code: 'J' }); // a judge: has a budget of their own, not counted against the cap
    wallets.channels = [
      { pubkey: w1.pubkey, local: 150 * 1e8, remote: 100 * 1e8 },
      { pubkey: w2.pubkey, local: 200 * 1e8, remote: 115 * 1e8 },
      { pubkey: AI_PUBKEY, local: 0, remote: 500 * 1e8, state: 'AwaitingChannelReady' },
    ];
    wallets.chainBalance = 1000 * 1e8;
    const t = addTaskRow();
    const a = addAnswer(t, w1.id, true);
    addPayment(a, w1.id, t, { state: 'awaiting_invoice', paid_at: null, amount: 300_000_000 });
    addJudgeCode('AAAA-BBBB-CCCC-DDDD-EEEE', 200 * 1e8, 50 * 1e8);

    const res = await get('/budget');
    expect(res.status).toBe(200);
    const b = (await res.json()) as AdminBudgetRes;
    expect(b.walletReachable).toBe(true);
    expect(b.payLines).toEqual({ total: 3, ready: 2, opening: 1, ours: 350 * 1e8, theirs: 215 * 1e8 });
    expect(b.serverWallet.onChain).toBe(1000 * 1e8);
    expect(b.serverWallet.address).toBe(testnetAddressOf(HUB_LOCK));
    expect(b.serverWallet.address).toMatch(/^ckt1/);
    expect(b.serverWallet.links[0].url).toBe(`https://testnet.explorer.nervos.org/address/${b.serverWallet.address}`);
    expect(b.startCoinsWallet).toMatchObject({ configured: false, address: null, onChain: null, sameAsServerWallet: null });
    expect(b.newWorkersCovered).toBeNull(); // the starting-coins wallet is not set, so we do not guess
    expect(b.workers).toEqual({ fundedToday: 1, fundedLast24h: 2, maxPerDay: 40, leftToday: 39, deniedTodayByCap: 1 });
    expect(b.owed).toEqual({ payments: 1, amount: 300_000_000 });
    expect(b.judgeCodes).toEqual({ count: 1, reserved: 200 * 1e8, used: 50 * 1e8, left: 150 * 1e8 });
    // Only read methods reached the wallets.
    expect(new Set(wallets.calls.map((c) => c.method))).toEqual(new Set(['node_info', 'list_channels', 'get_cells_capacity']));
  });

  it('works out the starting-coins address from the key without ever returning the key', async () => {
    // A well-known public test key from the CKB developer docs (devnet account #1). Its address is public knowledge.
    const key = 'd00c06bfd800d27397002dca6fb0993d5ba6399b4238b2f29ee9deb97593d2bc';
    config.FUNDING_PRIVATE_KEY = `0x${key}`;
    expect(lockScriptOfPrivateKey(key)?.args).toBe('0xc8328aabcd9b9e8e64fbc566c4385c3bdeb219d7');
    wallets.chainBalance = 163 * 3 * 1e8 + 5;

    const res = await get('/budget');
    const text = await res.text();
    expect(text).not.toContain(key);
    const b = JSON.parse(text) as AdminBudgetRes;
    expect(b.startCoinsWallet.configured).toBe(true);
    expect(b.startCoinsWallet.address).toBe('ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqwgx292hnvmn68xf779vmzrshpmm6epn4c0cgwga');
    expect(b.startCoinsWallet.sameAsServerWallet).toBe(false);
    // 489 CKB: enough starting coins for 3 workers, but our server's wallet only covers 1 pay line of 250.
    expect(b.newWorkersCovered).toBe(1);
  });

  it('counts only plain CKB when it says how many more people we can afford', async () => {
    config.FUNDING_PRIVATE_KEY = '0xd00c06bfd800d27397002dca6fb0993d5ba6399b4238b2f29ee9deb97593d2bc'; // the public devnet test key above. secret-scan: allow
    // 10 000 CKB in total, but only 400 of it is plain: the rest sits inside token cells and cannot fund a pay line.
    wallets.chainBalance = 10_000 * 1e8;
    wallets.chainPlainBalance = 400 * 1e8;
    const b = (await (await get('/budget')).json()) as AdminBudgetRes;
    expect(b.serverWallet.onChain).toBe(10_000 * 1e8);
    expect(b.serverWallet.onChainPlain).toBe(400 * 1e8);
    // 400 plain CKB / 185 per pay line = 2 at most on our server's side; the total would have said 54.
    expect(b.newWorkersCovered).toBeLessThanOrEqual(2);
    expect(b.newWorkersCovered).toBeGreaterThanOrEqual(1);
  });

  it('still answers when our server\'s wallet and the chain are down', async () => {
    wallets.hubUp = false;
    wallets.chainUp = false;
    addWorker({ channel_state: 'ready' });
    addWorker({ channel_state: 'opening' });
    addWorker({ channel_state: 'none' });
    const res = await get('/budget');
    expect(res.status).toBe(200);
    const b = (await res.json()) as AdminBudgetRes;
    expect(b.walletReachable).toBe(false);
    expect(b.message).toMatch(/not reachable/);
    expect(b.payLines).toEqual({ total: 2, ready: 1, opening: 1, ours: null, theirs: null });
    expect(b.serverWallet).toEqual({ address: null, onChain: null, onChainPlain: null, onChainCoin: null, links: [] });
  });

  it('says "unknown", not 0, when only the chain is down', async () => {
    wallets.chainUp = false;
    const b = (await (await get('/budget')).json()) as AdminBudgetRes;
    expect(b.walletReachable).toBe(true);
    expect(b.serverWallet.address).toMatch(/^ckt1/);
    expect(b.serverWallet.onChain).toBeNull();
  });
});

describe('admin: demo worker and payment retry', () => {
  it('marks a worker as our demo worker: labelled demo, test passed, logged once, safe to repeat', async () => {
    const w = addWorker();
    for (let i = 0; i < 2; i++) {
      const res = await post(`/workers/${w.id}/demo`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ worker: { id: w.id, isDemo: true, testState: 'passed' } });
    }
    expect(getDb().prepare('SELECT is_demo, test_state FROM workers WHERE id = ?').get(w.id)).toEqual({ is_demo: 1, test_state: 'passed' });
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'worker.marked_demo' AND worker_id = ?").get(w.id)).toEqual({ n: 1 });
    expect((await post('/workers/w_nobody/demo')).status).toBe(404);
  });

  it('tries a failed payment of our server again; refuses anything else', async () => {
    const w = addWorker();
    const t = addTaskRow();
    const p = addPayment(addAnswer(t, w.id, true), w.id, t, { state: 'failed', attempts: 3 });
    const res = await post(`/payments/${p}/retry`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ payment: { id: p, state: 'awaiting_invoice', attempts: 0 } });
    expect((await post(`/payments/${p}/retry`)).status).toBe(409);
    expect((await post('/payments/p_nothing/retry')).status).toBe(404);
  });
});
