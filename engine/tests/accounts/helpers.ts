// Shared test tools. Everything goes through buildApp().request(...): no port, no real server.
// The wallet here signs exactly as contract.ts says a real wallet must, using node's own sha256
// (not the engine's helper), so the tests would catch the engine checking the wrong message.
import { ccc } from '@ckb-ccc/core';
import { secp256k1 } from '@noble/curves/secp256k1';
import { createHash, randomBytes } from 'node:crypto';
import { buildApp } from '../../src/app.ts';
import type { AnswerRes, AnswerType, AnswerValue, RegisterRes, TasksRes, WorkerView } from '../../src/contract.ts';
import { noteSync } from '../../src/accounts/presence.ts';
import { getDb } from '../../src/db.ts';

export type App = ReturnType<typeof buildApp>;

const SECP256K1_BLAKE160 = '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8';
const testnet = new ccc.ClientPublicTestnet();

export interface TestWallet {
  priv: Uint8Array;
  pubkey: string; // 66 hex, no 0x
  address: string;
  lockScript: { code_hash: string; hash_type: string; args: string };
}

export function makeWallet(): TestWallet {
  const priv = secp256k1.utils.randomPrivateKey();
  const lockScript = { code_hash: SECP256K1_BLAKE160, hash_type: 'type', args: `0x${randomBytes(20).toString('hex')}` };
  const address = ccc.Address.fromScript({ codeHash: lockScript.code_hash, hashType: 'type', args: lockScript.args }, testnet).toString();
  return { priv, pubkey: Buffer.from(secp256k1.getPublicKey(priv, true)).toString('hex'), address, lockScript };
}

/** 64-byte compact signature over sha256(utf8("blitz-login:" + nonce)). */
export function signLogin(priv: Uint8Array, nonce: string): string {
  const digest = createHash('sha256').update(`blitz-login:${nonce}`, 'utf8').digest();
  return secp256k1.sign(digest, priv, { prehash: false }).toCompactHex();
}

export const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
export const auth = (token: string) => ({ authorization: `Bearer ${token}` });

export async function challenge(app: App, pubkey: string): Promise<string> {
  const res = await app.request('/api/worker/challenge', json({ pubkey }));
  if (res.status !== 200) throw new Error(`challenge failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { nonce: string }).nonce;
}

export interface TestWorker {
  id: string;
  token: string;
  wallet: TestWallet;
  view: WorkerView;
  /** The Set-Cookie header from registering, if any. */
  setCookie: string | null;
}

/** The real login: challenge, sign, register. */
export async function registerWorker(app: App, opts: { wallet?: TestWallet; cookie?: string; judgeCode?: string; ref?: string } = {}): Promise<TestWorker> {
  const wallet = opts.wallet ?? makeWallet();
  const nonce = await challenge(app, wallet.pubkey);
  const res = await app.request(
    '/api/worker/register',
    json(
      { pubkey: wallet.pubkey, address: wallet.address, lockScript: wallet.lockScript, nonce, signature: signLogin(wallet.priv, nonce), judgeCode: opts.judgeCode, ref: opts.ref },
      opts.cookie ? { cookie: opts.cookie } : {},
    ),
  );
  if (res.status !== 200) throw new Error(`register failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as RegisterRes;
  return { id: body.worker.id, token: body.token, wallet, view: body.worker, setCookie: res.headers.get('set-cookie') };
}

/** A worker who may do tasks. The test task itself is covered in test-task.test.ts; here we set the result directly. */
export async function readyWorker(app: App, opts: { payLine?: string } = {}): Promise<TestWorker> {
  const w = await registerWorker(app);
  getDb().prepare("UPDATE workers SET test_state = 'passed', channel_state = ? WHERE id = ?").run(opts.payLine ?? 'none', w.id);
  // A ready pay line in these tests also means the page is open and the wallet connected, as in real use.
  if (opts.payLine === 'ready') goOnline(w);
  return w;
}

/** The worker's page synced just now and its wallet is connected to our server. */
export function goOnline(w: TestWorker): void {
  getDb().prepare('UPDATE workers SET hub_connected = 1 WHERE id = ?').run(w.id);
  noteSync(w.id);
}

let taskCounter = 0;
export interface NewTask {
  kind?: 'platform' | 'ai' | 'golden' | 'test';
  type?: AnswerType;
  options?: string[];
  workers?: number;
  known?: AnswerValue;
  price?: number;
  expiresAt?: number | null;
  createdAt?: number;
  aiGuess?: AnswerValue;
}

/** Inserts a task the way another part of the engine (or the seed) would. Returns its id. */
export function addTask(t: NewTask = {}): string {
  const db = getDb();
  taskCounter += 1;
  const id = `t_test${String(taskCounter).padStart(6, '0')}`;
  const kind = t.kind ?? 'platform';
  const type = t.type ?? 'yes_no';
  const options = type === 'choice' ? (t.options ?? ['A', 'B', 'C']) : null;
  db.prepare(
    `INSERT INTO tasks (id, kind, question, context, answer_type, options, price, workers_needed, ai_guess, state, created_at, expires_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'open', ?, ?)`,
  ).run(
    id,
    kind,
    `Question ${taskCounter}?`,
    type,
    options ? JSON.stringify(options) : null,
    t.price ?? 300_000_000,
    t.workers ?? 1,
    t.aiGuess === undefined ? null : JSON.stringify(t.aiGuess),
    t.createdAt ?? Date.now(),
    t.expiresAt ?? null,
  );
  if (t.known !== undefined) {
    db.prepare('INSERT INTO known_answers (task_id, answer, use) VALUES (?, ?, ?)').run(id, JSON.stringify(t.known), kind === 'test' ? 'test' : 'hidden');
  }
  return id;
}

export async function listTaskIds(app: App, w: TestWorker): Promise<string[]> {
  const res = await app.request('/api/worker/tasks', { headers: auth(w.token) });
  if (res.status !== 200) throw new Error(`tasks failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as TasksRes).tasks.map((t) => t.id);
}

export const start = (app: App, w: TestWorker, taskId: string) =>
  app.request(`/api/worker/tasks/${taskId}/start`, { method: 'POST', headers: auth(w.token) });

export const answerRaw = (app: App, w: TestWorker, taskId: string, body: unknown) =>
  app.request(`/api/worker/tasks/${taskId}/answer`, json(body, auth(w.token)));

/** Start and answer in one go; throws unless both worked. */
export async function answer(app: App, w: TestWorker, taskId: string, value: AnswerValue): Promise<AnswerRes> {
  const s = await start(app, w, taskId);
  if (s.status !== 200) throw new Error(`start failed: ${s.status} ${await s.text()}`);
  const res = await answerRaw(app, w, taskId, { value });
  if (res.status !== 200) throw new Error(`answer failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as AnswerRes;
}

export const row = <T>(sql: string, ...params: unknown[]) => getDb().prepare(sql).get(...params) as T;
export const rows = <T>(sql: string, ...params: unknown[]) => getDb().prepare(sql).all(...params) as T[];
