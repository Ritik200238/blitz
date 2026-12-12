// Shared test tools: a fake set of wallets (so no test ever talks to a real node), and row makers.
import { config } from '../../src/config.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { setRpcFetchForTests, type FetchFn } from '../../src/judge/hub-read.ts';
import { clearNodeCachesForTests } from '../../src/judge/nodes.ts';
import { adminFailures } from '../../src/session.ts';
import { sha256Hex } from '../../src/util.ts';

export const ADMIN_PASSWORD = 'test-admin-password-7Qx';
export const HUB_URL = 'http://hub.test:8427';
export const WATCH_URL = 'http://watch.test:8437';
export const AI_URL = 'http://ai.test:8447';
export const CHAIN_URL = 'http://chain.test/';

export const HUB_PUBKEY = '02' + 'a1'.repeat(32);
export const WATCH_PUBKEY = '03' + 'b2'.repeat(32);
export const AI_PUBKEY = '02' + 'c3'.repeat(32);
export const HUB_LOCK = { code_hash: '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8', hash_type: 'type', args: '0x' + '11'.repeat(20) };

export const adminHeaders = (password: string = ADMIN_PASSWORD) => ({ authorization: `Bearer ${password}`, 'content-type': 'application/json' });
export const judgeHeaders = (code: string) => ({ 'x-judge-code': code });

export interface FakeChannel {
  pubkey: string;
  state?: string;
  local?: number;
  remote?: number;
  outpoint?: string | null;
  failure?: string | null;
  isPublic?: boolean;
}
export interface FakeWallets {
  hubUp: boolean;
  watchUp: boolean;
  aiUp: boolean;
  chainUp: boolean;
  watchPubkey: string;
  channels: FakeChannel[];
  peers: string[];
  /** Shannons the fake chain reports for any lock script. */
  chainBalance: number;
  /** Of that, the plain-CKB part (a call with a cell filter). Defaults to all of it. */
  chainPlainBalance?: number;
  /** Every call that reached a fake wallet: which one, and which method. */
  calls: { to: string; method: string }[];
}

const hex = (n: number) => `0x${BigInt(n).toString(16)}`;
const ok = (result: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result }) });
const rpcError = (message: string) => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message } }) });

/** Installs fake wallets for the hub, the watch node, the demo AI node and the chain. Change the returned object to script them. */
export function installFakeWallets(): FakeWallets {
  const state: FakeWallets = {
    hubUp: true, watchUp: true, aiUp: true, chainUp: true,
    watchPubkey: WATCH_PUBKEY, channels: [], peers: [], chainBalance: 5000 * 100_000_000, calls: [],
  };
  const nodeInfo = (pubkey: string) => ({
    version: '0.10.1', commit_hash: 'test', pubkey, node_name: null, addresses: [],
    default_funding_lock_script: HUB_LOCK, channel_count: hex(state.channels.length), pending_channel_count: '0x0', peers_count: hex(state.peers.length),
  });
  const fake: FetchFn = async (url, init) => {
    const body = JSON.parse(init.body) as { method: string; params: unknown[] };
    const to = url === HUB_URL ? 'hub' : url === WATCH_URL ? 'watch' : url === AI_URL ? 'ai' : url === CHAIN_URL ? 'chain' : 'unknown';
    state.calls.push({ to, method: body.method });
    if (to === 'unknown') throw new Error(`test tried to reach a real address: ${url}`);
    if ((to === 'hub' && !state.hubUp) || (to === 'watch' && !state.watchUp) || (to === 'ai' && !state.aiUp) || (to === 'chain' && !state.chainUp)) {
      throw new Error('connect ECONNREFUSED');
    }
    if (to === 'chain') {
      const filtered = Boolean((body.params[0] as { filter?: unknown } | undefined)?.filter);
      return body.method === 'get_cells_capacity' ? ok({ capacity: hex(filtered ? (state.chainPlainBalance ?? state.chainBalance) : state.chainBalance), block_hash: '0x00', block_number: '0x1' }) : rpcError('Method not found');
    }
    if (body.method === 'node_info') return ok(nodeInfo(to === 'hub' ? HUB_PUBKEY : to === 'watch' ? state.watchPubkey : AI_PUBKEY));
    if (to === 'hub' && body.method === 'list_channels') {
      return ok({
        channels: state.channels.map((c, i) => ({
          channel_id: '0x' + String(i + 1).padStart(64, '0'),
          is_public: c.isPublic ?? false, is_acceptor: false,
          channel_outpoint: c.outpoint === undefined ? '0x' + String(i + 1).padStart(64, 'e') + '00000000' : c.outpoint,
          pubkey: c.pubkey,
          state: { state_name: c.state ?? 'ChannelReady' },
          local_balance: hex(c.local ?? 0), remote_balance: hex(c.remote ?? 0),
          offered_tlc_balance: '0x0', received_tlc_balance: '0x0',
          created_at: hex(1_765_000_000_000 + i), enabled: true, failure_detail: c.failure ?? null,
        })),
      });
    }
    if (to === 'hub' && body.method === 'list_peers') return ok({ peers: state.peers.map((pubkey) => ({ pubkey, address: '/ip4/127.0.0.1/tcp/1' })) });
    return rpcError('Method not found');
  };
  setRpcFetchForTests(fake);
  return state;
}

/** Fresh database, test settings, fake wallets. Call in beforeEach. */
export function freshWorld(): FakeWallets {
  resetDbForTests();
  adminFailures.clear();
  config.ADMIN_PASSWORD = ADMIN_PASSWORD;
  config.ENGINE_PROXY_SECRET = '';
  config.HUB_RPC_URL = HUB_URL;
  config.AI_RPC_URL = AI_URL;
  config.CKB_RPC_URL = CHAIN_URL;
  config.HUB_PUBKEY = '';
  config.WATCH_DOOR_URL = '';
  config.FUNDING_PRIVATE_KEY = '';
  config.MAX_NEW_WORKERS_PER_DAY = 40;
  config.START_COINS_CKB = 163;
  config.WORKER_CHANNEL_CKB = 250;
  process.env.WATCH_RPC_URL = WATCH_URL;
  delete process.env.HUB_READ_TOKEN;
  delete process.env.WATCH_READ_TOKEN;
  delete process.env.AI_READ_TOKEN;
  clearNodeCachesForTests();
  return installFakeWallets();
}

let counter = 0;
const next = () => ++counter;

export function addWorker(over: Partial<Record<string, unknown>> = {}): { id: string; pubkey: string } {
  const n = next();
  const pubkey = (over.pubkey as string) ?? '02' + n.toString(16).padStart(64, '0');
  const row = {
    id: `w_test${n}`, pubkey, address: 'ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqwgx292hnvmn68xf779vmzrshpmm6epn4c0cgwga',
    lock_script: '{}', device_id: `dev${n}`, ip_hash: null, session_hash: sha256Hex(`token${n}`),
    is_demo: 0, judge_code: null, test_state: 'passed', test_attempts: 1, coins_state: 'confirmed', coins_tx: null,
    coins_denied_reason: null, coins_sent_at: null, channel_state: 'ready', channel_id: null, channel_outpoint: null,
    channel_attempts: 0, channel_error: null, channel_opened_at: null, channel_ready_at: null, blocked: 0, blocked_reason: null,
    golden_seen: 0, golden_correct: 0, hub_connected: 1, created_at: Date.now(), last_seen_at: Date.now(),
    ...over,
  };
  const keys = Object.keys(row);
  getDb().prepare(`INSERT INTO workers (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row));
  return { id: row.id, pubkey };
}

export function addTaskRow(over: Partial<Record<string, unknown>> = {}, known?: { answer: unknown; use: 'test' | 'hidden' }): string {
  const n = next();
  const row = {
    id: `t_test${n}`, kind: 'platform', question: `Question ${n}?`, context: null, answer_type: 'yes_no', options: null,
    price: 300_000_000, workers_needed: 1, ai_client_id: null, ai_guess: null, max_price: null, judge_code: null,
    state: 'open', result: null, created_at: Date.now(), expires_at: null, settled_at: null,
    ...over,
  };
  const keys = Object.keys(row);
  getDb().prepare(`INSERT INTO tasks (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row));
  if (known) getDb().prepare('INSERT INTO known_answers (task_id, answer, use) VALUES (?, ?, ?)').run(row.id, JSON.stringify(known.answer), known.use);
  return row.id;
}

export function addAnswer(taskId: string, workerId: string, value: unknown, over: Partial<Record<string, unknown>> = {}): string {
  const n = next();
  const row = {
    id: `a_test${n}`, task_id: taskId, worker_id: workerId, value: JSON.stringify(value), check_state: 'passed', check_reason: null,
    started_at: Date.now() - 5000, submitted_at: Date.now(), duration_ms: 5000,
    ...over,
  };
  const keys = Object.keys(row);
  getDb().prepare(`INSERT INTO answers (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row));
  return row.id;
}

export function addPayment(answerId: string, workerId: string, taskId: string, over: Partial<Record<string, unknown>> = {}): string {
  const n = next();
  const row = {
    id: `p_test${n}`, answer_id: answerId, worker_id: workerId, task_id: taskId, payer: 'server', amount: 300_000_000, fee: 0,
    state: 'paid', invoice: 'fibt1SECRETINVOICEdoNotShow' + 'x'.repeat(40), payment_hash: '0x' + 'ab'.repeat(32),
    ciphertext: '0xCIPHERTEXTSECRET', iv: '0xIVSECRET', last_hop: null, preimage: '0x' + 'f00d'.repeat(16),
    pay_started_at: Date.now() - 400, pay_ms: 400, attempts: 1, error: null, created_at: Date.now() - 500, invoiced_at: Date.now() - 450, paid_at: Date.now(),
    ...over,
  };
  const keys = Object.keys(row);
  getDb().prepare(`INSERT INTO payments (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row));
  return row.id;
}

export function addEvent(type: string, ids: { workerId?: string; taskId?: string; paymentId?: string } = {}, data: unknown = null, at: number = Date.now()): number {
  const r = getDb()
    .prepare('INSERT INTO events (at, type, worker_id, task_id, payment_id, data) VALUES (?, ?, ?, ?, ?, ?)')
    .run(at, type, ids.workerId ?? null, ids.taskId ?? null, ids.paymentId ?? null, data == null ? null : JSON.stringify(data));
  return Number(r.lastInsertRowid);
}

export function addJudgeCode(code = 'TEST-CODE-AAAA-BBBB-CCCC', budget = 20_000_000_000, used = 0, label = 'Test judge'): string {
  getDb().prepare('INSERT INTO judge_codes (code, label, budget, used, created_at) VALUES (?, ?, ?, ?, ?)').run(code, label, budget, used, Date.now());
  return code;
}

/** Every row of every table, as text: used to prove a request changed nothing. */
export function databaseSnapshot(): string {
  const db = getDb();
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
  return JSON.stringify(tables.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
}
