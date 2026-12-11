// Shared pieces for the money tests: a fake Fiber node (a fake JSON-RPC injected into the real typed
// client), a fake funding wallet, and writers for the rows the other parts of the engine would write.
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AnswerType, AnswerValue, InvoiceReq, InvoiceRequest, LockedAnswerPayload } from '../../src/contract.ts';
import { getDb } from '../../src/db.ts';
import type { CoinOutput, Funder, SentCoins, TxState, TxStatus } from '../../src/fiber/funding.ts';
import { FundingError } from '../../src/fiber/funding.ts';
import { makeHub, type FiberChannel, type FiberInvoice, type FiberPayment, type Hub } from '../../src/fiber/hub.ts';
import { RpcError, type RpcCall } from '../../src/fiber/rpc.ts';
import { lockAnswer } from '../../src/fiber/swap.ts';
import { moneyRoutes } from '../../src/routes/money.ts';
import type { WorkerRow } from '../../src/session.ts';
import { newId, sha256Hex, toHex } from '../../src/util.ts';

export const HUB_PUBKEY = '02' + 'aa'.repeat(32);
export const LOCK_HASH = '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8';
export const CKB = 100_000_000;

let serial = 0;
/** A different, well-formed wallet id each time. */
export const newPubkey = () => '03' + (++serial).toString(16).padStart(64, '0');
export const lockFor = (n: number) => ({ code_hash: LOCK_HASH, hash_type: 'type', args: '0x' + n.toString(16).padStart(40, '0') });

// ------------------------------------------------------------------------------------------
// Fake Fiber node
// ------------------------------------------------------------------------------------------

export interface PaymentScript {
  /** How the payment ends. 'never' stays Inflight. */
  end: 'Success' | 'Failed' | 'never';
  /** get_payment answers "Inflight" this many times before the end. */
  pollsBeforeEnd?: number;
  failedError?: string;
  fee?: number;
  /** Secret the hub reports. Default: the one the invoice was made with. `null` reports none. */
  preimage?: string | null;
  /** send_payment throws this instead of starting the payment. */
  sendError?: Error;
}

export class FakeFiber {
  pubkey = HUB_PUBKEY;
  peers = new Set<string>();
  channels = new Map<string, FiberChannel[]>();
  /** Errors for the next open_channel calls, first in first out. A missing entry means the call works. */
  openErrors: (string | null)[] = [];
  /** What open_channel does to the channel list when it works. 'nothing' models a hub that drops the channel. */
  onOpen: 'negotiating' | 'nothing' = 'negotiating';
  invoices = new Map<string, { parsed: FiberInvoice; preimage: string }>();
  scripts = new Map<string, PaymentScript>();
  payments = new Map<string, { pay: FiberPayment; left: number; script: PaymentScript; preimage: string }>();
  calls: { method: string; params: unknown }[] = [];
  /** Methods that fail as if the node could not be reached. */
  down = new Set<string>();
  defaultScript: PaymentScript = { end: 'Success', pollsBeforeEnd: 1, fee: 0 };

  count(method: string): number {
    return this.calls.filter((c) => c.method === method).length;
  }
  callsTo<T = Record<string, unknown>>(method: string): T[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.params as T);
  }

  setChannel(pubkey: string, stateName: string, extra: Partial<FiberChannel> = {}): FiberChannel {
    const ch: FiberChannel = {
      channel_id: '0x' + sha256Hex(`chan:${pubkey}`),
      is_public: false,
      is_acceptor: false,
      channel_outpoint: '0x' + sha256Hex(`fund:${pubkey}`) + '00000000',
      pubkey,
      state: { state_name: stateName },
      local_balance: toHex(150 * CKB),
      remote_balance: '0x0',
      offered_tlc_balance: '0x0',
      received_tlc_balance: '0x0',
      created_at: toHex(Date.now()),
      enabled: true,
      tlc_expiry_delta: '0xdbba00',
      tlc_fee_proportional_millionths: '0x3e8',
      ...extra,
    };
    this.channels.set(pubkey, [ch]);
    return ch;
  }

  /** Registers an invoice the way a worker's wallet would make it and returns the encoded string. */
  addInvoice(o: {
    amount: number | null;
    payee: string;
    preimage: string;
    paymentHash: string;
    algorithm?: string | null;
    currency?: string;
    createdAt?: number;
    expirySeconds?: number | null;
    trampoline?: boolean;
  }): string {
    const attrs: Record<string, unknown>[] = [{ description: 'blitz task' }];
    if (o.expirySeconds !== null) attrs.push({ expiry_time: toHex(o.expirySeconds ?? 3600) });
    if (o.trampoline !== false) attrs.push({ feature: ['TRAMPOLINE_ROUTING_OPTIONAL'] });
    attrs.push({ final_htlc_minimum_expiry_delta: '0x927c00' });
    if (o.algorithm !== null) attrs.push({ hash_algorithm: o.algorithm ?? 'sha256' });
    attrs.push({ payee_public_key: o.payee });
    const parsed: FiberInvoice = {
      currency: o.currency ?? 'Fibt',
      amount: o.amount === null ? null : toHex(o.amount),
      signature: '00',
      data: { timestamp: toHex(o.createdAt ?? Date.now()), payment_hash: o.paymentHash, attrs },
    };
    const encoded = `fibt1${newId('inv')}`;
    this.invoices.set(encoded, { parsed, preimage: o.preimage });
    return encoded;
  }

  readonly rpc: RpcCall = async <T = unknown>(method: string, params: unknown[] = []): Promise<T> => {
    const p = (params[0] ?? {}) as Record<string, unknown>;
    this.calls.push({ method, params: p });
    if (this.down.has(method)) throw new RpcError('network', method, 'cannot reach the node (ECONNREFUSED)');
    const out = this.answer(method, p);
    return out as T;
  };

  private answer(method: string, p: Record<string, unknown>): unknown {
    switch (method) {
      case 'node_info':
        return { version: '0.10.1', pubkey: this.pubkey, addresses: [], default_funding_lock_script: lockFor(1) };
      case 'list_peers':
        return { peers: [...this.peers].map((pubkey) => ({ pubkey, address: '/ip4/127.0.0.1/tcp/1' })) };
      case 'connect_peer':
        return null;
      case 'list_channels': {
        const all = p.pubkey ? (this.channels.get(String(p.pubkey)) ?? []) : [...this.channels.values()].flat();
        if (p.only_pending) return { channels: all.filter((c) => !/ready/i.test(c.state.state_name)) };
        return { channels: all.filter((c) => !c.failure_detail && (p.include_closed || !/^closed$/i.test(c.state.state_name))) };
      }
      case 'shutdown_channel':
        return null;
      case 'update_channel': {
        const u = p as { channel_id: string; tlc_fee_proportional_millionths?: string };
        for (const list of this.channels.values()) for (const ch of list) {
          if (ch.channel_id !== u.channel_id) continue;
          // As fnn v0.10.1 (channel.rs handle_update_command), seen live on our hub on 11 Dec 2026.
          if (!ch.is_public) throw new RpcError('rpc', method, 'Invalid state: Only public channel can be updated', -32000);
          if (u.tlc_fee_proportional_millionths !== undefined) ch.tlc_fee_proportional_millionths = u.tlc_fee_proportional_millionths;
        }
        return null;
      }
      case 'abandon_channel':
        for (const [peer, list] of this.channels) this.channels.set(peer, list.filter((c) => c.channel_id !== p.channel_id));
        return null;
      case 'open_channel': {
        const err = this.openErrors.shift();
        if (err) throw new RpcError('rpc', method, err, -32000);
        if (this.onOpen === 'negotiating') this.setChannel(String(p.pubkey), 'NegotiatingFunding', {
          channel_outpoint: null,
          ...(typeof p.tlc_fee_proportional_millionths === 'string' ? { tlc_fee_proportional_millionths: p.tlc_fee_proportional_millionths } : {}),
        });
        return { temporary_channel_id: '0x' + sha256Hex(`tmp:${p.pubkey}:${this.count('open_channel')}`) };
      }
      case 'parse_invoice': {
        const inv = this.invoices.get(String(p.invoice));
        if (!inv) throw new RpcError('rpc', method, 'Bech32 error: invalid character', -32000);
        return { invoice: inv.parsed };
      }
      case 'send_payment': {
        const inv = this.invoices.get(String(p.invoice));
        if (!inv) throw new RpcError('rpc', method, 'invalid invoice', -32000);
        const hash = inv.parsed.data.payment_hash;
        const script = this.scripts.get(hash) ?? this.defaultScript;
        if (script.sendError) throw script.sendError;
        if (this.payments.has(hash)) throw new RpcError('rpc', method, 'Payment session already exists', -32000);
        const pay: FiberPayment = { payment_hash: hash, status: 'Created', created_at: toHex(Date.now()), last_updated_at: toHex(Date.now()), fee: '0x0' };
        this.payments.set(hash, { pay, left: script.pollsBeforeEnd ?? 1, script, preimage: inv.preimage });
        return { ...pay };
      }
      case 'get_payment': {
        const s = this.payments.get(String(p.payment_hash));
        if (!s) throw new RpcError('rpc', method, `InvalidParameter: Payment session not found: Hash256(${p.payment_hash})`, -32000);
        if (s.left > 0 || s.script.end === 'never') {
          s.left--;
          s.pay.status = 'Inflight';
        } else if (s.script.end === 'Success') {
          s.pay.status = 'Success';
          s.pay.fee = toHex(s.script.fee ?? 0);
          s.pay.payment_preimage = s.script.preimage === undefined ? s.preimage : s.script.preimage;
          s.pay.last_updated_at = toHex(Date.now());
        } else {
          s.pay.status = 'Failed';
          s.pay.failed_error = s.script.failedError ?? 'no path found';
        }
        return { ...s.pay };
      }
      default:
        throw new RpcError('rpc', method, 'Method not found', -32601);
    }
  }

  hub(): Hub {
    return makeHub(this.rpc);
  }
}

// ------------------------------------------------------------------------------------------
// Fake funding wallet
// ------------------------------------------------------------------------------------------

export class FakeFunder implements Funder {
  hasKey = true;
  sends: { outputs: CoinOutput[]; txHash: string }[] = [];
  states = new Map<string, TxState>();
  known = new Set<string>();
  /** Thrown by the next sendCoins, once. */
  nextError: FundingError | null = null;
  /** Called with the hash before the "broadcast", like the real one. */
  seenBeforeBroadcast: string[] = [];
  statusDown = false;
  adopted: string[] = [];
  /** What the next rebroadcasts answer. 'accepted' puts the transaction back in the pool. */
  rebroadcastResult: 'accepted' | 'cannot_commit' | 'unclear' = 'accepted';
  rebroadcasts: string[] = [];

  available() {
    return this.hasKey;
  }
  async sendCoins(outputs: CoinOutput[], beforeBroadcast: (txHash: string, signedTx: string) => void): Promise<SentCoins> {
    const txHash = '0x' + sha256Hex(`tx:${this.sends.length}:${this.seenBeforeBroadcast.length}:${JSON.stringify(outputs)}`);
    const err = this.nextError;
    this.nextError = null;
    if (err && !err.maybeSent) throw err; // failed while building: no hash yet
    beforeBroadcast(txHash, `signed:${txHash}`);
    this.seenBeforeBroadcast.push(txHash);
    if (err) throw err; // broadcast gave no clear answer
    this.sends.push({ outputs, txHash });
    this.states.set(txHash, 'pending');
    this.known.add(txHash);
    return { txHash, feeShannons: 500, outputs: outputs.length };
  }
  async rebroadcast(signedTx: string) {
    const txHash = signedTx.replace(/^signed:/, '');
    this.rebroadcasts.push(txHash);
    if (this.rebroadcastResult === 'accepted') {
      this.states.set(txHash, 'pending');
      this.known.add(txHash);
    }
    return this.rebroadcastResult;
  }
  async status(txHash: string): Promise<TxStatus> {
    if (this.statusDown) throw new Error('chain node not reachable');
    return { state: this.states.get(txHash) ?? 'unknown', reason: this.states.get(txHash) === 'rejected' ? 'double spend' : null };
  }
  knows(txHash: string) {
    return this.known.has(txHash);
  }
  async adopt(txHash: string) {
    this.adopted.push(txHash);
    this.known.add(txHash);
    return true;
  }
  async wallet() {
    return { address: 'ckt1test', shannons: 1000 * CKB };
  }
  commit(txHash: string) {
    this.states.set(txHash, 'committed');
  }
}

// ------------------------------------------------------------------------------------------
// Rows the other parts write
// ------------------------------------------------------------------------------------------

export interface SeededWorker {
  id: string;
  pubkey: string;
  token: string;
}

export function addWorker(over: Partial<WorkerRow> = {}): SeededWorker {
  const n = ++serial;
  const id = over.id ?? `w_${n}`;
  const token = `token-${id}`;
  const row = {
    id,
    pubkey: over.pubkey ?? newPubkey(),
    address: `ckt1addr${n}`,
    lock_script: JSON.stringify(lockFor(n + 1000)),
    device_id: `device-${n}`,
    ip_hash: null,
    session_hash: sha256Hex(token),
    is_demo: 0,
    judge_code: null,
    test_state: 'passed',
    test_attempts: 1,
    coins_state: 'none',
    coins_tx: null,
    coins_denied_reason: null,
    coins_sent_at: null,
    channel_state: 'none',
    channel_id: null,
    channel_outpoint: null,
    channel_attempts: 0,
    channel_error: null,
    channel_opened_at: null,
    channel_ready_at: null,
    blocked: 0,
    blocked_reason: null,
    golden_seen: 0,
    golden_correct: 0,
    hub_connected: 0,
    created_at: Date.now() + n, // keeps creation order stable inside one millisecond
    last_seen_at: null,
    ...over,
  };
  const cols = Object.keys(row);
  getDb()
    .prepare(`INSERT INTO workers (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((c) => (row as Record<string, unknown>)[c]));
  return { id, pubkey: row.pubkey, token };
}

export const worker = (id: string) => getDb().prepare('SELECT * FROM workers WHERE id = ?').get(id) as WorkerRow;
export const setWorker = (id: string, set: Partial<WorkerRow>) => {
  const cols = Object.keys(set);
  getDb()
    .prepare(`UPDATE workers SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
    .run(...cols.map((c) => (set as Record<string, unknown>)[c]), id);
};

/** A worker who is fully set up: coins confirmed, pay line ready on the fake hub, page online. */
export function addReadyWorker(fiber: FakeFiber, over: Partial<WorkerRow> = {}): SeededWorker {
  const pubkey = over.pubkey ?? newPubkey();
  const ch = fiber.setChannel(pubkey, 'ChannelReady');
  fiber.peers.add(pubkey);
  return addWorker({
    pubkey,
    coins_state: 'confirmed',
    coins_tx: '0x' + '11'.repeat(32),
    channel_state: 'ready',
    channel_id: ch.channel_id,
    channel_outpoint: ch.channel_outpoint,
    channel_ready_at: Date.now(),
    hub_connected: 1,
    last_seen_at: Date.now(),
    ...over,
  });
}

export interface SeededPayment {
  paymentId: string;
  taskId: string;
  answerId: string;
  amount: number;
  payload: LockedAnswerPayload;
}

/** A passed answer with its payment row, as the "accounts" part writes them. */
export function addPayment(
  workerId: string,
  o: { type?: Exclude<AnswerType, 'text'>; value?: AnswerValue; payer?: 'server' | 'ai'; state?: string; amount?: number; createdAt?: number } = {},
): SeededPayment {
  const n = ++serial;
  const type = o.type ?? 'yes_no';
  const value = o.value ?? (type === 'yes_no' ? true : 2);
  const amount = o.amount ?? 3 * CKB;
  const taskId = `t_${n}`;
  const answerId = `a_${n}`;
  const paymentId = `p_${n}`;
  const at = o.createdAt ?? Date.now() + n;
  const db = getDb();
  db.prepare("INSERT INTO tasks (id, kind, question, answer_type, options, price, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'answered', ?)").run(
    taskId,
    o.payer === 'ai' ? 'ai' : 'platform',
    `question ${n}`,
    type,
    type === 'choice' ? JSON.stringify(['a', 'b', 'c']) : null,
    amount,
    at,
  );
  db.prepare("INSERT INTO answers (id, task_id, worker_id, value, check_state, started_at, submitted_at, duration_ms) VALUES (?, ?, ?, ?, 'passed', ?, ?, 5000)").run(
    answerId,
    taskId,
    workerId,
    JSON.stringify(value),
    at - 5000,
    at,
  );
  db.prepare('INSERT INTO payments (id, answer_id, worker_id, task_id, payer, amount, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    paymentId,
    answerId,
    workerId,
    taskId,
    o.payer ?? 'server',
    amount,
    o.state ?? 'awaiting_invoice',
    at,
  );
  return { paymentId, taskId, answerId, amount, payload: { taskId, answerId, type, value } };
}

export interface PaymentDbRow {
  id: string;
  state: string;
  payer: string;
  amount: number;
  fee: number | null;
  invoice: string | null;
  payment_hash: string | null;
  ciphertext: string | null;
  iv: string | null;
  last_hop: string | null;
  preimage: string | null;
  pay_started_at: number | null;
  pay_ms: number | null;
  attempts: number;
  error: string | null;
  invoiced_at: number | null;
  paid_at: number | null;
}
export const payment = (id: string) => getDb().prepare('SELECT * FROM payments WHERE id = ?').get(id) as PaymentDbRow;

export interface EventRow {
  id: number;
  type: string;
  worker_id: string | null;
  payment_id: string | null;
  data: string | null;
}
export const events = (type?: string): EventRow[] =>
  (type ? getDb().prepare('SELECT * FROM events WHERE type = ? ORDER BY id').all(type) : getDb().prepare('SELECT * FROM events ORDER BY id').all()) as EventRow[];

// ------------------------------------------------------------------------------------------
// What the worker's wallet does
// ------------------------------------------------------------------------------------------

/** Locks the answer and makes the invoice on the fake node, like the browser wallet. Overrides model a cheating or broken wallet. */
export function walletOffer(
  fiber: FakeFiber,
  w: SeededWorker,
  request: InvoiceRequest | SeededPayment,
  over: {
    amount?: number | null;
    payee?: string;
    algorithm?: string | null;
    currency?: string;
    expirySeconds?: number | null;
    createdAt?: number;
    trampoline?: boolean;
    lockedPayload?: unknown;
  } = {},
): { req: InvoiceReq; secret: string } {
  const locked = lockAnswer(over.lockedPayload ?? request.payload);
  const invoice = fiber.addInvoice({
    amount: over.amount === undefined ? request.amount : over.amount,
    payee: over.payee ?? w.pubkey,
    preimage: locked.preimage,
    paymentHash: locked.paymentHash,
    algorithm: over.algorithm,
    currency: over.currency,
    expirySeconds: over.expirySeconds,
    createdAt: over.createdAt,
    trampoline: over.trampoline,
  });
  const ch = fiber.channels.get(w.pubkey)?.[0];
  return {
    secret: locked.preimage,
    req: {
      paymentId: request.paymentId,
      invoice,
      paymentHash: locked.paymentHash,
      ciphertext: locked.ciphertext,
      iv: locked.iv,
      lastHop: {
        pubkey: `0x${fiber.pubkey}`,
        channel_outpoint: ch?.channel_outpoint ?? '0x' + '00'.repeat(36),
        fee_rate: '0x3e8',
        tlc_expiry_delta: '0xdbba00',
      },
    },
  };
}

// ------------------------------------------------------------------------------------------
// The HTTP app, mounted like app.ts mounts it
// ------------------------------------------------------------------------------------------

export function moneyApp() {
  const app = new Hono().basePath('/api');
  app.route('/worker', moneyRoutes);
  app.onError((err, c) => (err instanceof HTTPException ? err.getResponse() : c.json({ error: 'server_error', message: String(err) }, 500)));
  return app;
}

export async function post<T = Record<string, unknown>>(app: ReturnType<typeof moneyApp>, route: string, token: string | null, body: unknown): Promise<{ status: number; body: T }> {
  const res = await app.request(`/api/worker/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as T };
}
