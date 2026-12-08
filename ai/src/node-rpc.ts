// The AI's own Fiber node (its wallet), reached over the node's JSON-RPC.
//
// Only the five calls "ask a human" needs. They are the same calls our tested script
// spike/ai-test/t3_ask_human.mjs made against fnn v0.10.1:
//   parse_invoice   read an invoice before trusting anything the server said about it
//   send_payment    pay it, with a routing hint for the worker's private pay line
//   get_payment     wait for the result; a success carries the secret that opens the answer
//   list_channels   how much money is in the AI's pay line (the hard cap on spending)
//   node_info       is the wallet up
//
// The toolkit's own pay() cannot be used here: it has no routing hints, so it cannot reach a
// worker behind a private pay line (FIBER-GUIDE block 8). The spending limit is therefore checked
// by our code right before send_payment (see limit.ts).
import { channelInCoin } from './coin.ts';
import type { CoinId } from './wire.ts';
import { fromHexQuantity, norm0x, toHexQuantity } from './hex.ts';
import type { LastHop } from './wire.ts';

/** The node answered, and the answer was an error. */
export class NodeRpcError extends Error {
  readonly method: string;
  constructor(method: string, detail: string) {
    super(`${method}: ${detail}`);
    this.name = 'NodeRpcError';
    this.method = method;
  }
}

/** The node did not answer at all (down, wrong address, timed out). */
export class NodeUnreachableError extends Error {
  readonly method: string;
  constructor(method: string, detail: string) {
    super(`${method}: wallet did not answer (${detail})`);
    this.name = 'NodeUnreachableError';
    this.method = method;
  }
}

export interface ParsedInvoice {
  /** null when the invoice names no amount (never acceptable for a task). */
  amount: bigint | null;
  paymentHash: string;
  /** Fibt = testnet (practice money), Fibb = mainnet, Fibd = devnet. */
  currency: string;
  /** null when the invoice does not say; Fiber's default is then ckb_hash, not sha256. */
  hashAlgorithm: string | null;
  /** True when the invoice is for a token instead of CKB. */
  isToken: boolean;
  /** The invoice's token as molecule hex (lower case); null for CKB. */
  udtScriptHex: string | null;
}

export type PaymentStatus = 'Created' | 'Inflight' | 'Success' | 'Failed';

export interface PaymentInfo {
  status: PaymentStatus;
  /** Present after a success: the secret that opens the answer and proves the payment. */
  preimage: string | null;
  fee: bigint;
  failedError: string | null;
}

export interface PayLine {
  /** True when at least one pay line is open and usable. */
  ready: boolean;
  /** What the AI can still spend through its ready pay lines (shannons). */
  balance: bigint;
  channels: number;
}

export interface FiberNodeOptions {
  /** The node's RPC address, e.g. http://127.0.0.1:8447. Keep it on 127.0.0.1: this port can move money. */
  url: string;
  /** Only if the node's RPC is protected with a token. Never logged. */
  token?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

interface RawInvoice {
  currency?: unknown;
  amount?: unknown;
  data?: { payment_hash?: unknown; attrs?: unknown };
}
interface RawPayment {
  status?: unknown;
  payment_preimage?: unknown;
  fee?: unknown;
  failed_error?: unknown;
}
interface RawChannel {
  state?: { state_name?: unknown };
  local_balance?: unknown;
  funding_udt_type_script?: unknown;
  enabled?: unknown;
}

const PAYMENT_STATUSES: readonly string[] = ['Created', 'Inflight', 'Success', 'Failed'];
/** Native nodes say "ChannelReady", browser nodes say "CHANNEL_READY". */
const isReadyName = (name: unknown) => typeof name === 'string' && /^channel_?ready$/i.test(name);

export class FiberNode {
  readonly url: string;
  private readonly token: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private nextId = 1;

  constructor(opts: FiberNodeOptions) {
    this.url = opts.url.replace(/\/$/, '');
    this.token = opts.token;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  /** One JSON-RPC call. Fiber takes its parameters as one object in an array. */
  async call<T>(method: string, params?: object): Promise<T> {
    let body: { result?: T; error?: unknown };
    try {
      const res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params: params === undefined ? [] : [params] }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      body = (await res.json()) as { result?: T; error?: unknown };
    } catch (e) {
      throw new NodeUnreachableError(method, e instanceof Error ? e.message : String(e));
    }
    if (body.error !== undefined && body.error !== null) throw new NodeRpcError(method, JSON.stringify(body.error).slice(0, 400));
    return body.result as T;
  }

  /** Reads an invoice with the AI's own node, so the amount and hash come from the invoice itself. */
  async parseInvoice(invoice: string): Promise<ParsedInvoice> {
    const r = await this.call<{ invoice?: RawInvoice }>('parse_invoice', { invoice });
    const inv = r?.invoice;
    const hash = inv?.data?.payment_hash;
    if (!inv || typeof hash !== 'string' || typeof inv.currency !== 'string') throw new NodeRpcError('parse_invoice', 'unexpected answer shape');
    const attrs = Array.isArray(inv.data?.attrs) ? (inv.data.attrs as unknown[]) : [];
    // Attributes arrive as one-key objects: [{ "hash_algorithm": "sha256" }, { "expiry_time": "0xe10" }, ...]
    const attr = (name: string): unknown => {
      for (const a of attrs) {
        if (a !== null && typeof a === 'object' && name in a) return (a as Record<string, unknown>)[name];
      }
      return undefined;
    };
    const algorithm = attr('hash_algorithm');
    return {
      amount: inv.amount === null || inv.amount === undefined ? null : fromHexQuantity(inv.amount),
      paymentHash: norm0x(hash),
      currency: inv.currency,
      hashAlgorithm: typeof algorithm === 'string' ? algorithm : null,
      isToken: attr('udt_script') !== undefined,
      udtScriptHex: typeof attr('udt_script') === 'string' ? (attr('udt_script') as string).toLowerCase() : null,
    };
  }

  /**
   * Starts a payment. `lastHop` tells the node how to reach the worker's private pay line
   * (the invoice must have been made with allow_trampoline_routing: true, or Fiber refuses hints).
   * `maxFee` caps the routing fee in shannons.
   */
  async sendPayment(args: { invoice: string; lastHop: LastHop; maxFee: bigint }): Promise<PaymentInfo> {
    const r = await this.call<RawPayment>('send_payment', {
      invoice: args.invoice,
      hop_hints: [args.lastHop],
      max_fee_amount: toHexQuantity(args.maxFee),
    });
    return toPaymentInfo(r, 'send_payment');
  }

  /** The payment's state, or null when the node has no payment with this hash. */
  async getPayment(paymentHash: string): Promise<PaymentInfo | null> {
    try {
      return toPaymentInfo(await this.call<RawPayment>('get_payment', { payment_hash: paymentHash }), 'get_payment');
    } catch (e) {
      if (e instanceof NodeRpcError) return null;
      throw e;
    }
  }

  /** The money in the AI's pay lines in this coin. This is the hard cap: the spending limit only lives in our code. */
  async payLine(coin: CoinId = 'ckb'): Promise<PayLine> {
    const r = await this.call<{ channels?: RawChannel[] }>('list_channels', { include_closed: false });
    const ready = (r?.channels ?? []).filter((c) => isReadyName(c.state?.state_name) && c.enabled !== false && channelInCoin(c.funding_udt_type_script, coin));
    let balance = 0n;
    for (const c of ready) balance += fromHexQuantity(c.local_balance);
    return { ready: ready.length > 0, balance, channels: ready.length };
  }

  /** True when the wallet answers. */
  async isUp(): Promise<boolean> {
    try {
      await this.call('node_info');
      return true;
    } catch {
      return false;
    }
  }
}

function toPaymentInfo(r: RawPayment | null | undefined, method: string): PaymentInfo {
  if (!r || typeof r.status !== 'string' || !PAYMENT_STATUSES.includes(r.status)) throw new NodeRpcError(method, 'unexpected answer shape');
  return {
    status: r.status as PaymentStatus,
    preimage: typeof r.payment_preimage === 'string' ? norm0x(r.payment_preimage) : null,
    fee: typeof r.fee === 'string' ? fromHexQuantity(r.fee) : 0n,
    failedError: typeof r.failed_error === 'string' ? r.failed_error : null,
  };
}
