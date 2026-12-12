// The Inside view: who may look, what it shows, what it must never show, and that it still answers
// when our server's wallet is down.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { config } from '../../src/config.ts';
import { safeDetail } from '../../src/judge/feed.ts';
import type { InsideFeedRes, InsidePayLinesRes, InsideSummaryRes, InsideWatcherRes } from '../../src/judge/judge-api.ts';
import { watchRpcUrl, watchUrlFromStateFile, DEFAULT_WATCH_RPC_URL } from '../../src/judge/nodes.ts';
import { plainState } from '../../src/judge/paylines.ts';
import { median, p95 } from '../../src/judge/summary.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AI_PUBKEY, HUB_PUBKEY, WATCH_PUBKEY, WATCH_URL, addAnswer, addEvent, addJudgeCode, addPayment, addTaskRow, addWorker, adminHeaders,
  freshWorld, judgeHeaders, type FakeWallets,
} from './helpers.ts';

let app: ReturnType<typeof buildApp>;
let wallets: FakeWallets;
let code: string;
beforeEach(() => {
  wallets = freshWorld();
  app = buildApp();
  code = addJudgeCode();
});

const INSIDE = ['/summary', '/feed', '/paylines', '/watcher'];
const asJudge = async <T>(path: string) => {
  const res = await app.request(`/api/inside${path}`, { headers: judgeHeaders(code) });
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
};

describe('inside: who may look', () => {
  for (const path of INSIDE) {
    it(`${path} refuses without a code, with a wrong code and with a wrong password`, async () => {
      const none = await app.request(`/api/inside${path}`);
      expect(none.status).toBe(401);
      expect(((await none.json()) as { error: string }).error).toBe('no_judge_code');

      const wrong = await app.request(`/api/inside${path}`, { headers: judgeHeaders('WRONG-CODE-0000-0000-0000') });
      expect(wrong.status).toBe(401);
      expect(((await wrong.json()) as { error: string }).error).toBe('bad_judge_code');

      expect((await app.request(`/api/inside${path}`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
      // A worker's or an AI's own token is not a judge code.
      expect((await app.request(`/api/inside${path}`, { headers: { authorization: `Bearer ${code}` } })).status).toBe(401);
    });

    it(`${path} opens with a judge code, and for an admin`, async () => {
      expect((await app.request(`/api/inside${path}`, { headers: judgeHeaders(code) })).status).toBe(200);
      expect((await app.request(`/api/inside${path}`, { headers: judgeHeaders(code.toLowerCase()) })).status).toBe(200);
      expect((await app.request(`/api/inside${path}`, { headers: adminHeaders() })).status).toBe(200);
    });
  }
});

describe('inside: summary numbers', () => {
  it('median and p95', () => {
    expect(median([])).toBeNull();
    expect(p95([])).toBeNull();
    expect(median([400])).toBe(400);
    expect(median([100, 300])).toBe(200);
    expect(median([100, 200, 900])).toBe(200);
    expect(p95([400])).toBe(400);
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(p95(hundred)).toBe(95);
    expect(p95(Array.from({ length: 20 }, (_, i) => (i + 1) * 10))).toBe(190);
    expect(p95([1, 2, 3])).toBe(3);
  });

  it('counts workers, answers, payments and pay time, all time and for the last 24 hours', async () => {
    const now = Date.now();
    const old = now - 3 * 86_400_000;
    const w1 = addWorker({ is_demo: 1 });
    const w2 = addWorker({ judge_code: code, last_seen_at: now - 60_000, channel_state: 'opening' });
    const w3 = addWorker({ created_at: old, last_seen_at: old, blocked: 1 });
    const t1 = addTaskRow();
    const t2 = addTaskRow({ kind: 'ai' });
    const tTest = addTaskRow({ kind: 'test', state: 'open' }, { answer: true, use: 'test' });
    const a1 = addAnswer(t1, w1.id, true);
    const a2 = addAnswer(t2, w1.id, true);
    const a3 = addAnswer(t1, w3.id, true, { submitted_at: old });
    addAnswer(tTest, w2.id, true); // a test question: not counted
    addAnswer(t2, w2.id, null, { value: null, check_state: 'started', submitted_at: null }); // only started
    addPayment(a1, w1.id, t1, { amount: 300_000_000, fee: 0, pay_ms: 200 });
    addPayment(a2, w1.id, t2, { amount: 500_000_000, fee: 500_000, pay_ms: 600, payer: 'ai' });
    addPayment(a3, w3.id, t1, { amount: 300_000_000, fee: 0, pay_ms: 1000, paid_at: old });
    const t3 = addTaskRow({ state: 'settled' });
    const a4 = addAnswer(t3, w2.id, false);
    addPayment(a4, w2.id, t3, { state: 'awaiting_channel', paid_at: null, pay_ms: null });
    const t4 = addTaskRow({ state: 'settled' });
    const a5 = addAnswer(t4, w2.id, false);
    addPayment(a5, w2.id, t4, { state: 'failed', paid_at: null, pay_ms: null });

    const s = await asJudge<InsideSummaryRes>('/summary');
    expect(s.paused).toBe(false);
    expect(s.workers).toEqual({ total: 3, demo: 1, judges: 1, onlineNow: 1, payLinesReady: 2, blocked: 1 });
    expect(s.tasks).toEqual({ open: 2, askedByAi: 1 });
    expect(s.payments).toEqual({ waiting: 1, failed: 1 });
    expect(s.allTime).toEqual({
      newWorkers: 3, tasksAnswered: 5, paymentsPaid: 3, totalPaid: 1_100_000_000, totalFees: 500_000, paidByServer: 2, paidByAi: 1, medianPayMs: 600, p95PayMs: 1000,
    });
    expect(s.last24h).toEqual({
      newWorkers: 2, tasksAnswered: 4, paymentsPaid: 2, totalPaid: 800_000_000, totalFees: 500_000, paidByServer: 1, paidByAi: 1, medianPayMs: 400, p95PayMs: 600,
    });
  });

  it('an empty database gives zeros and no pay time', async () => {
    const s = await asJudge<InsideSummaryRes>('/summary');
    expect(s.allTime).toMatchObject({ paymentsPaid: 0, totalPaid: 0, medianPayMs: null, p95PayMs: null });
    expect(s.workers.total).toBe(0);
  });
});

describe('inside: live feed', () => {
  it('shows events newest first, with a short wallet id, demo labels and explorer links', async () => {
    const tx = '0x' + '9c'.repeat(32);
    const demo = addWorker({ is_demo: 1, coins_tx: tx, channel_outpoint: '0x' + '7d'.repeat(32) + '00000000' });
    const t = addTaskRow({ answer_type: 'choice', options: '["a","b"]' });
    const a = addAnswer(t, demo.id, 1);
    const p = addPayment(a, demo.id, t, { amount: 400_000_000, fee: 0, pay_ms: 321 });
    const e1 = addEvent('worker.registered', { workerId: demo.id });
    const e2 = addEvent('coins.sent', { workerId: demo.id }, { amount: 16_300_000_000 });
    const e3 = addEvent('payline.ready', { workerId: demo.id });
    const e4 = addEvent('payment.paid', { workerId: demo.id, taskId: t, paymentId: p });

    const feed = await asJudge<InsideFeedRes>('/feed');
    expect(feed.items.map((i) => i.id)).toEqual([e4, e3, e2, e1]);
    expect(feed.lastId).toBe(e4);
    const [paid, ready, coins, registered] = feed.items;
    expect(paid).toMatchObject({ type: 'payment.paid', title: 'Paid', tone: 'money', payer: 'server', amount: 400_000_000, fee: 0, payMs: 321, answerType: 'choice', links: [] });
    expect(paid.worker).toEqual({ shortId: `${demo.pubkey.slice(0, 8)}…${demo.pubkey.slice(-4)}`, isDemo: true, isJudge: false });
    expect(ready.links).toEqual([{ kind: 'transaction', label: 'Pay line opened on the chain', url: `https://testnet.explorer.nervos.org/transaction/0x${'7d'.repeat(32)}` }]);
    expect(coins).toMatchObject({ title: 'Starting coins sent', amount: 16_300_000_000 });
    expect(coins.links).toEqual([{ kind: 'transaction', label: 'Starting coins on the chain', url: `https://testnet.explorer.nervos.org/transaction/${tx}` }]);
    expect(registered.links[0].url).toMatch(/^https:\/\/testnet\.explorer\.nervos\.org\/address\/ckt1/);
  });

  it('labels a payment by our demo AI as demo', async () => {
    const { getDb } = await import('../../src/db.ts');
    getDb().prepare("INSERT INTO ai_clients (id, name, api_key_hash, is_demo, created_at) VALUES ('ai_demo', 'Demo AI', 'hash1', 1, 1), ('ai_real', 'Real AI', 'hash2', 0, 1)").run();
    const w = addWorker();
    const tDemo = addTaskRow({ kind: 'ai', ai_client_id: 'ai_demo', ai_guess: 'true' });
    const tReal = addTaskRow({ kind: 'ai', ai_client_id: 'ai_real' });
    const p1 = addPayment(addAnswer(tDemo, w.id, true), w.id, tDemo, { payer: 'ai' });
    const p2 = addPayment(addAnswer(tReal, w.id, true), w.id, tReal, { payer: 'ai' });
    addEvent('payment.paid', { workerId: w.id, paymentId: p1 });
    addEvent('payment.paid', { workerId: w.id, paymentId: p2 });
    addEvent('ask.created', { taskId: tDemo });
    const feed = await asJudge<InsideFeedRes>('/feed');
    expect(feed.items.map((i) => [i.type, i.payer, i.aiIsDemo])).toEqual([['ask.created', 'ai', true], ['payment.paid', 'ai', false], ['payment.paid', 'ai', true]]);
  });

  it('only returns what is new after the given id, and respects the limit', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => addEvent('test.passed', {}, null, 1000 + i));
    const all = await asJudge<InsideFeedRes>('/feed');
    expect(all.items).toHaveLength(10);
    const newer = await asJudge<InsideFeedRes>(`/feed?after=${ids[6]}`);
    expect(newer.items.map((i) => i.id)).toEqual([ids[9], ids[8], ids[7]]);
    expect(newer.lastId).toBe(ids[9]);
    const none = await asJudge<InsideFeedRes>(`/feed?after=${ids[9]}`);
    expect(none).toEqual({ items: [], lastId: ids[9] });
    const limited = await asJudge<InsideFeedRes>('/feed?limit=3');
    expect(limited.items.map((i) => i.id)).toEqual([ids[9], ids[8], ids[7]]);
    // Rubbish in the query falls back to the defaults instead of failing.
    expect((await asJudge<InsideFeedRes>('/feed?after=abc&limit=-5')).items).toHaveLength(10);
    expect((await asJudge<InsideFeedRes>('/feed?limit=999999')).items).toHaveLength(10);
  });

  it('never lets out secrets, answers, task ids or hidden-check events', async () => {
    const w = addWorker();
    const golden = addTaskRow({ kind: 'golden', answer_type: 'number', question: 'GOLDENQUESTIONTEXT how many?' }, { answer: 918273645, use: 'hidden' });
    const a = addAnswer(golden, w.id, 918273645, { check_reason: 'CHECKREASONTEXT' });
    const p = addPayment(a, w.id, golden);
    const leaky = {
      reason: 'invoice fibt1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq expired',
      preimage: '0x' + 'f00d'.repeat(16), invoice: 'fibt1SECRETINVOICE', token: 'SESSIONTOKENSECRET', apiKey: 'APIKEYSECRET',
      answer: 918273645, value: 918273645, knownAnswer: 918273645, guess: 918273645, kind: 'golden', golden: true,
      nested: { secret: 'NESTEDSECRET' }, question: 'GOLDENQUESTIONTEXT',
    };
    // Every event about the hidden check is left out, whatever its type, found by the task (or its payment).
    addEvent('answer.passed', { workerId: w.id, taskId: golden }, leaky);
    addEvent('payment.paid', { workerId: w.id, paymentId: p }, leaky);
    addEvent('payment.created', { workerId: w.id, taskId: golden, paymentId: p }, leaky);
    // Events about one of our normal tasks show, without what they must not show.
    const own = addTaskRow({ kind: 'platform', answer_type: 'number', question: 'OWNQUESTIONTEXT how many?' });
    const a2 = addAnswer(own, w.id, 918273645, { check_reason: 'CHECKREASONTEXT' });
    const p2 = addPayment(a2, w.id, own);
    addEvent('answer.passed', { workerId: w.id, taskId: own }, leaky);
    addEvent('payment.paid', { workerId: w.id, taskId: own, paymentId: p2 }, leaky);
    addEvent('payment.failed', { workerId: w.id, taskId: own, paymentId: p2 }, leaky);
    const last = addEvent('some.new_type', { workerId: w.id, taskId: own }, leaky);

    const res = await app.request('/api/inside/feed', { headers: judgeHeaders(code) });
    const text = await res.text();
    for (const secret of [
      '918273645', 'f00d', 'fibt1', 'SECRET', 'GOLDENQUESTIONTEXT', 'CHECKREASONTEXT', 'golden', 'hidden', 'known',
      'OWNQUESTIONTEXT', golden, p, a, own, p2, a2, w.id, w.pubkey, 'preimage', 'ciphertext', 'session', 'lock_script', 'device', 'apiKey', 'nested',
    ]) {
      expect(text, `feed must not contain "${secret}"`).not.toContain(secret);
    }
    const feed = JSON.parse(text) as InsideFeedRes;
    expect(feed.items.map((i) => i.type)).toEqual(['some.new_type', 'payment.failed', 'payment.paid', 'answer.passed']);
    expect(feed.lastId).toBe(last);
    // The reason is kept for the failed payment, with the invoice cut out of it; answers and unknown types get none.
    expect(feed.items[1].detail).toBe('invoice […] expired');
    expect(feed.items[0].detail).toBeNull();
    expect(feed.items[3].detail).toBeNull();
    expect(feed.items[0].title).toBe('Some new type');
    // Only the fields in the contract, nothing passed through.
    for (const item of feed.items) {
      expect(Object.keys(item).sort()).toEqual(['aiIsDemo', 'amount', 'answerType', 'at', 'detail', 'fee', 'id', 'links', 'payMs', 'payer', 'title', 'tone', 'type', 'worker'].sort());
    }
  });

  it('safeDetail keeps plain reasons and removes code-like runs', () => {
    expect(safeDetail('This browser already got coins')).toBe('This browser already got coins');
    expect(safeDetail(`key 0x${'ab'.repeat(32)} leaked`)).toBe('key […] leaked');
    expect(safeDetail('x'.repeat(31))).toBe('x'.repeat(31));
    expect(safeDetail('a b '.repeat(100))?.length).toBe(140);
    expect(safeDetail('line one\nline two')).toBe('line one line two');
    expect(safeDetail(42)).toBeNull();
    expect(safeDetail({ reason: 'x' })).toBeNull();
    expect(safeDetail('   ')).toBeNull();
  });
});

describe('inside: pay lines', () => {
  it('reads them live from our server\'s wallet and says who is on the other side', async () => {
    const worker = addWorker();
    const demo = addWorker({ is_demo: 1 });
    const judge = addWorker({ judge_code: code });
    const stranger = '03' + 'd4'.repeat(32);
    const publicNode = '02' + 'b6'.repeat(32);
    const fundingTx = 'ab'.repeat(32);
    wallets.channels = [
      { pubkey: worker.pubkey, local: 150 * 1e8, remote: 100 * 1e8, outpoint: `0x${fundingTx}00000000` },
      { pubkey: `0x${demo.pubkey.toUpperCase()}`, local: 100 * 1e8, remote: 150 * 1e8 },
      { pubkey: judge.pubkey, local: 250 * 1e8, remote: 0, state: 'AwaitingChannelReady', outpoint: null },
      { pubkey: AI_PUBKEY, local: 0, remote: 500 * 1e8 },
      { pubkey: stranger, local: 10 * 1e8, remote: 10 * 1e8, state: 'ShuttingDown' },
      { pubkey: publicNode, local: 9 * 1e8, remote: 1 * 1e8, isPublic: true },
    ];
    wallets.peers = [worker.pubkey, AI_PUBKEY];

    const r = await asJudge<InsidePayLinesRes>('/paylines');
    expect(r.walletReachable).toBe(true);
    expect(r.message).toBeNull();
    expect(r.server).toMatchObject({ walletId: HUB_PUBKEY, shortId: `${HUB_PUBKEY.slice(0, 8)}…${HUB_PUBKEY.slice(-4)}`, version: '0.10.1', connectedWallets: 2 });
    expect(r.server!.links[0].url).toMatch(/\/address\/ckt1/);
    // The public channel is counted as a line, but its money is not ready to pay anyone here.
    expect(r.totals).toEqual({ payLines: 6, ready: 4, ours: 250 * 1e8, theirs: 750 * 1e8 });

    const by = (pubkey: string) => r.payLines.find((l) => l.shortPeerId === `${pubkey.slice(0, 8)}…${pubkey.slice(-4)}`)!;
    expect(by(worker.pubkey)).toMatchObject({ kind: 'worker', isDemo: false, isJudge: false, state: 'ready', rawState: 'ChannelReady', ours: 150 * 1e8, theirs: 100 * 1e8, connected: true, source: 'wallet' });
    expect(by(worker.pubkey).links).toEqual([{ kind: 'transaction', label: 'Opened on the chain', url: `https://testnet.explorer.nervos.org/transaction/0x${fundingTx}` }]);
    expect(by(demo.pubkey)).toMatchObject({ kind: 'worker', isDemo: true, connected: false });
    expect(by(judge.pubkey)).toMatchObject({ kind: 'worker', isJudge: true, state: 'opening', links: [] });
    expect(by(AI_PUBKEY)).toMatchObject({ kind: 'ai', isDemo: true, state: 'ready', theirs: 500 * 1e8, connected: true });
    expect(by(stranger)).toMatchObject({ kind: 'other', isDemo: false, state: 'closing' });
    // Our hub's public channel to a node we do not run (the route to the public network) is named as such.
    expect(by(publicNode)).toMatchObject({ kind: 'public', isDemo: false, state: 'ready' });
    // Ready pay lines come first.
    expect(r.payLines.slice(0, 4).every((l) => l.state === 'ready')).toBe(true);
    // No full wallet id of a worker in the answer.
    const text = JSON.stringify(r);
    for (const full of [worker.pubkey, demo.pubkey, judge.pubkey]) expect(text).not.toContain(full);
  });

  it('does not call an unknown wallet "AI" when the demo AI wallet cannot be asked', async () => {
    wallets.aiUp = false;
    wallets.channels = [{ pubkey: AI_PUBKEY, local: 0, remote: 5 }];
    const r = await asJudge<InsidePayLinesRes>('/paylines');
    expect(r.payLines[0]).toMatchObject({ kind: 'other', isDemo: false });
  });

  it('maps every Fiber state name to a plain word', () => {
    expect(plainState('ChannelReady', false)).toBe('ready');
    expect(plainState('CHANNEL_READY', false)).toBe('ready');
    for (const s of ['NegotiatingFunding', 'CollaboratingFundingTx', 'SigningCommitment', 'AwaitingTxSignatures', 'AwaitingChannelReady']) expect(plainState(s, false)).toBe('opening');
    expect(plainState('ShuttingDown', false)).toBe('closing');
    expect(plainState('Closed', false)).toBe('closed');
    expect(plainState('Stale', false)).toBe('unknown');
    expect(plainState(undefined, false)).toBe('unknown');
    expect(plainState('NegotiatingFunding', true)).toBe('failed');
  });
});

describe('inside: safety watcher', () => {
  it('says it is running and is a separate node from our server', async () => {
    const r = await asJudge<InsideWatcherRes>('/watcher');
    expect(r).toMatchObject({ reachable: true, version: '0.10.1', separateFromServer: true, doorConfigured: false, shortId: `${WATCH_PUBKEY.slice(0, 8)}…${WATCH_PUBKEY.slice(-4)}` });
    expect(r.whoRunsIt).toMatch(/We run the safety watcher ourselves/);
    expect(r.whoRunsIt).toMatch(/separate node/);
    expect(wallets.calls.filter((c) => c.to === 'watch').map((c) => c.method)).toEqual(['node_info']);
  });

  it('warns loudly if the watcher is the same node as our server', async () => {
    wallets.watchPubkey = HUB_PUBKEY;
    const r = await asJudge<InsideWatcherRes>('/watcher');
    expect(r.separateFromServer).toBe(false);
    expect(r.message).toMatch(/NOT separate/);
  });

  it('says so when the watcher does not answer', async () => {
    wallets.watchUp = false;
    const r = await asJudge<InsideWatcherRes>('/watcher');
    expect(r).toMatchObject({ reachable: false, shortId: null, version: null, separateFromServer: null });
    expect(r.message).toMatch(/did not answer/);
  });

  it('cannot compare when our server is down, unless its wallet id is in the settings', async () => {
    wallets.hubUp = false;
    expect((await asJudge<InsideWatcherRes>('/watcher')).separateFromServer).toBeNull();
    config.HUB_PUBKEY = HUB_PUBKEY;
    config.WATCH_DOOR_URL = 'ws://127.0.0.1:8439';
    expect(await asJudge<InsideWatcherRes>('/watcher')).toMatchObject({ reachable: true, separateFromServer: true, doorConfigured: true });
  });

  it('finds the watch node address: environment first, then the ops state file, then the fixed port', () => {
    expect(watchRpcUrl()).toBe(WATCH_URL);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blitz-state-'));
    try {
      const file = path.join(dir, 'state.json');
      expect(watchUrlFromStateFile(file)).toBeNull(); // no file
      fs.writeFileSync(file, '{ not json');
      expect(watchUrlFromStateFile(file)).toBeNull();
      fs.writeFileSync(file, JSON.stringify({ nodes: { watch: { rpcUrl: 'http://127.0.0.1:9937' } } }));
      expect(watchUrlFromStateFile(file)).toBe('http://127.0.0.1:9937');
      fs.writeFileSync(file, JSON.stringify({ watch: { rpcPort: 9938 } }));
      expect(watchUrlFromStateFile(file)).toBe('http://127.0.0.1:9938');
      fs.writeFileSync(file, JSON.stringify({ watch: { rpcUrl: 'javascript:alert(1)' } }));
      expect(watchUrlFromStateFile(file)).toBeNull();

      delete process.env.WATCH_RPC_URL;
      process.env.OPS_STATE_FILE = file;
      expect(watchRpcUrl()).toBe(DEFAULT_WATCH_RPC_URL);
      fs.writeFileSync(file, JSON.stringify({ watch: { rpcUrl: 'http://127.0.0.1:9939' } }));
      expect(watchRpcUrl()).toBe('http://127.0.0.1:9939');
    } finally {
      delete process.env.OPS_STATE_FILE;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('inside: when our server\'s wallet is down', () => {
  it('every route still answers, from the database, with a clear flag', async () => {
    wallets.hubUp = false;
    wallets.watchUp = false;
    wallets.aiUp = false;
    const funding = 'cd'.repeat(32);
    const w = addWorker({ channel_state: 'ready', channel_outpoint: `0x${funding}00000000`, channel_opened_at: 5000 });
    addWorker({ channel_state: 'opening', is_demo: 1 });
    addWorker({ channel_state: 'none' });
    const t = addTaskRow();
    const p = addPayment(addAnswer(t, w.id, true), w.id, t);
    addEvent('payment.paid', { workerId: w.id, paymentId: p });

    const lines = await asJudge<InsidePayLinesRes>('/paylines');
    expect(lines.walletReachable).toBe(false);
    expect(lines.message).toMatch(/Our server's wallet is not reachable/);
    expect(lines.server).toBeNull();
    expect(lines.totals).toEqual({ payLines: 2, ready: 1, ours: null, theirs: null });
    expect(lines.payLines).toHaveLength(2);
    expect(lines.payLines[0]).toMatchObject({ state: 'ready', kind: 'worker', ours: null, theirs: null, source: 'records', rawState: null, createdAt: 5000 });
    expect(lines.payLines[0].links[0].url).toBe(`https://testnet.explorer.nervos.org/transaction/0x${funding}`);
    expect(lines.payLines[1]).toMatchObject({ state: 'opening', isDemo: true, source: 'records' });

    const summary = await asJudge<InsideSummaryRes>('/summary');
    expect(summary.allTime.paymentsPaid).toBe(1);
    const feed = await asJudge<InsideFeedRes>('/feed');
    expect(feed.items).toHaveLength(1);
    const watcher = await asJudge<InsideWatcherRes>('/watcher');
    expect(watcher.reachable).toBe(false);
  });

  it('still shows our server\'s wallet id from the settings when the wallet is down', async () => {
    wallets.hubUp = false;
    config.HUB_PUBKEY = `0x${HUB_PUBKEY}`;
    const lines = await asJudge<InsidePayLinesRes>('/paylines');
    expect(lines.server).toMatchObject({ walletId: HUB_PUBKEY, version: null, connectedWallets: null, links: [] });
  });

  it('a wallet that answers with an error counts as down, not as "no pay lines"', async () => {
    const { setRpcFetchForTests } = await import('../../src/judge/hub-read.ts');
    setRpcFetchForTests(async () => ({ ok: true, status: 200, text: async () => '{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"Unauthorized"}}' }));
    addWorker({ channel_state: 'ready' });
    const lines = await asJudge<InsidePayLinesRes>('/paylines');
    expect(lines.walletReachable).toBe(false);
    expect(lines.payLines).toHaveLength(1);
  });
});
