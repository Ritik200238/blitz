// Test tools for the ask part. They write the rows the other parts would write
// (docs/ARCHITECTURE.md): the accounts part's answers and payments, the money part's offers.
import { createHash, randomBytes } from 'node:crypto';
import { COINS, type LastHop } from '../../src/contract.ts';
import { getDb, now } from '../../src/db.ts';
import { createAiClient } from '../../src/flows/ask.ts';
import { buildApp } from '../../src/app.ts';
import { newId } from '../../src/util.ts';

/** Our prices per worker, from the contract (never hard-coded). */
export const YES = COINS.ckb.prices.yes_no;
export const CHOICE = COINS.ckb.prices.choice;
export const NUM = COINS.ckb.prices.number;
export const app = buildApp();

export const LAST_HOP: LastHop = {
  pubkey: '02b6d4e3ab86a2ca2fad6fae0ecb2e1e559e0b911939872a90abdda6d20302be71',
  channel_outpoint: '0xc9cc03fa36c7c4a5a69249b228a6a76ef2ea623f5b290d4042bdeac178706e3600000000',
  fee_rate: '0x3e8',
  tlc_expiry_delta: '0xdbba00',
};

export function newClient(name = 'Test AI', isDemo = false) {
  const { id, apiKey } = createAiClient(name, { isDemo });
  return { id, apiKey, headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' } };
}
export type Client = ReturnType<typeof newClient>;

export const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  app.request(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

export async function ask(client: Client, body: object): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await call('POST', '/ask', client.headers, body);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
export async function status(client: Client, taskId: string) {
  const res = await call('GET', `/ask/${taskId}`, client.headers);
  return { status: res.status, json: (await res.json()) as Record<string, any>, header: res.headers.get('www-authenticate') };
}
export async function paid(client: Client, taskId: string, proofs: { paymentHash: string; preimage: string }[]) {
  const res = await call('POST', `/ask/${taskId}/paid`, client.headers, { proofs });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

export function addWorker(): string {
  const id = newId('w');
  getDb()
    .prepare("INSERT INTO workers (id, pubkey, address, lock_script, device_id, session_hash, created_at) VALUES (?, ?, 'ckt1test', '{}', ?, ?, ?)")
    .run(id, '02' + randomBytes(32).toString('hex'), newId('d'), randomBytes(16).toString('hex'), now());
  return id;
}

/** The accounts part: one person's answer, in the given check state. */
export function addAnswer(taskId: string, value: unknown, checkState: 'started' | 'pending' | 'passed' | 'failed' = 'passed') {
  const id = newId('a');
  const workerId = addWorker();
  getDb()
    .prepare('INSERT INTO answers (id, task_id, worker_id, value, check_state, started_at, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, taskId, workerId, checkState === 'started' ? null : JSON.stringify(value), checkState, now(), checkState === 'started' ? null : now());
  return { answerId: id, workerId };
}

/** The accounts part: the payment row for a passed answer, waiting for the worker's invoice. */
export function addPayment(taskId: string, answer: { answerId: string; workerId: string }, amount: number, state = 'awaiting_invoice'): string {
  const id = newId('p');
  getDb()
    .prepare("INSERT INTO payments (id, answer_id, worker_id, task_id, payer, amount, state, created_at) VALUES (?, ?, ?, ?, 'ai', ?, ?, ?)")
    .run(id, answer.answerId, answer.workerId, taskId, amount, state, now());
  return id;
}

export interface Secret { preimage: string; paymentHash: string }
export function newSecret(): Secret {
  const secret = randomBytes(32);
  return { preimage: `0x${secret.toString('hex')}`, paymentHash: `0x${createHash('sha256').update(secret).digest('hex')}` };
}

/** The money part: the worker's invoice arrived, the offer is complete. */
export function addOffer(paymentId: string, fields: { invoice?: string; paymentHash: string; ciphertext?: string; iv?: string }): void {
  getDb()
    .prepare("UPDATE payments SET state = 'invoiced', invoice = ?, payment_hash = ?, ciphertext = ?, iv = ?, last_hop = ?, invoiced_at = ? WHERE id = ?")
    .run(fields.invoice ?? `fibt1${randomBytes(30).toString('hex')}`, fields.paymentHash, fields.ciphertext ?? '0x' + 'cd'.repeat(40), fields.iv ?? '0x' + 'ab'.repeat(12), JSON.stringify(LAST_HOP), now(), paymentId);
}

/** One passed answer with a complete offer. Returns the secret that proves its payment. */
export function answerWithOffer(taskId: string, value: unknown, amount: number): Secret & { paymentId: string } {
  const paymentId = addPayment(taskId, addAnswer(taskId, value), amount);
  const secret = newSecret();
  addOffer(paymentId, { paymentHash: secret.paymentHash });
  return { ...secret, paymentId };
}

export const setTaskState = (taskId: string, state: string) => getDb().prepare('UPDATE tasks SET state = ? WHERE id = ?').run(state, taskId);
export const taskRow = (taskId: string) => getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as Record<string, any>;
export const paymentRow = (id: string) => getDb().prepare('SELECT * FROM payments WHERE id = ?').get(id) as Record<string, any>;
export const events = (type: string) => getDb().prepare('SELECT * FROM events WHERE type = ?').all(type) as Record<string, any>[];
export function addJudgeCode(code: string, budget: number): void {
  getDb().prepare('INSERT INTO judge_codes (code, label, budget, used, created_at) VALUES (?, ?, ?, 0, ?)').run(code, 'test judge', budget, now());
}
export const judgeRow = (code: string) => getDb().prepare('SELECT * FROM judge_codes WHERE code = ?').get(code) as { budget: number; used: number };
