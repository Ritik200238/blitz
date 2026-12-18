// The HTTP calls an AI makes to the Blitz server. Nothing else in this package talks to it.
//
//   POST   /api/ask            -> 202 { taskId, price, workers }   (422 when our max price is below their price)
//   GET    /api/ask/:id        -> 202 waiting | 402 offers | 200 settled | 410 expired | 422 no_agreement
//   POST   /api/ask/:id/paid   -> 200 settled
//   DELETE /api/ask/:id        -> 200 cancelled
//   GET    /api/ask/:id/photo/:paymentId -> the photo of one paid answer (image/jpeg)
//   GET    /api/prepaid        -> 200 balance (prepaid keys)
//   POST   /api/prepaid/topup  -> 201 an invoice to pay from any Fiber wallet
//
// Everything the server sends back is reduced to known words and whole numbers here. Free text from
// the network (error messages included) is dropped, so it can never end up in front of an AI model.
import { isCoinId } from './coin.ts';
import type { AnswerType, CoinId } from './wire.ts';
import { isSafeId } from './answers.ts';
import { PHOTO_MAX_BYTES, type AskReq } from './wire.ts';

/** The server did not answer (down, wrong address, timed out). Worth trying again. */
export class ServerUnreachableError extends Error {
  constructor(detail: string) {
    super(`Blitz server did not answer (${detail})`);
    this.name = 'ServerUnreachableError';
  }
}

export type AskRefusal = 'not_allowed' | 'signoff_needs_pool' | 'no_people' | 'budget_too_low' | 'price_too_low' | 'wrong_coin' | 'balance_low' | 'bad_request' | 'unauthorized' | 'paused' | 'too_many_open' | 'server_error';

export type AskReply =
  /** prepaid: our hub pays the workers from this key's balance; the answers come back in 'settled'. */
  /** maxWorkers: only for a "buy until sure" question, the most people it may take. fee: our fee per paid answer. */
  | { kind: 'asked'; taskId: string; price: number; workers: number; coin: CoinId; prepaid: boolean; estimate: Estimate | null; maxWorkers: number | null; fee: number }
  /** requiredPrice: what the server charges per worker, when it said so. */
  | { kind: 'refused'; reason: AskRefusal; requiredPrice: number | null };

/** "Buy until sure": how sure the server says the answer is (0-1), whether that reached what was asked, and from how many people. null: not such a question. */
export interface Sure {
  confidence: number | null;
  confidenceReached: boolean | null;
  asked: number | null;
}

/** What a question would cost (dryRun). Amounts in units of the pay coin. */
export interface Quote {
  coin: CoinId;
  price: number;
  fee: number;
  minWorkers: number;
  maxWorkers: number;
  minCost: number;
  maxCost: number;
  estimate: Estimate | null;
}

export type StatusReply =
  | { kind: 'waiting'; answers: number; needed: number; confidence?: number }
  /** Offers are passed on unchecked; the client checks each one before it pays. */
  | ({ kind: 'offers'; offers: unknown[]; total: number } & Sure)
  /** answers, photos, distances: only for a prepaid question (unchecked here; the client checks each one). */
  /** fee: the part of paid that was fees (0 when the server sends none, or a number that cannot be right). */
  | ({ kind: 'settled'; paid: number; fee: number; receipts: string[]; answers: unknown[] | null; photos: unknown[]; distances: unknown[] } & Sure)
  | { kind: 'expired' }
  | { kind: 'no_agreement' }
  | { kind: 'not_found' }
  | { kind: 'unauthorized' }
  | { kind: 'server_error' };

/** How fast a person is likely to answer. Numbers only. */
export interface Estimate {
  /** People online now who can take the question. */
  online: number;
  /** Our demo worker is online and answers questions nobody took for a while. */
  demoOnline: boolean;
  /** Usual time from asking to the first passed answer (our demo worker included), ms; null when too few answers. */
  usualMs: number | null;
  /** How many questions the usual time is based on, and how many of them a real person answered first. */
  sample: number;
  byPerson: number;
}

function toEstimate(raw: unknown): Estimate | null {
  if (raw === null || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  const online = count(e.peopleOnline);
  if (online === null) return null;
  return {
    online,
    demoOnline: e.demoOnline === true,
    usualMs: e.usualMs === null ? null : count(e.usualMs),
    sample: count(e.sample) ?? 0,
    byPerson: count(e.byPerson) ?? 0,
  };
}

export interface PrepaidView {
  /** false: the key pays with its own node; the balance is not used. */
  prepaid: boolean;
  coin: CoinId;
  balance: number;
  held: number;
  available: number;
}

export type PaidReply = 'settled' | 'partial' | 'rejected' | 'server_error';

export interface BlitzApiOptions {
  /** Where Blitz runs, without /api: e.g. http://127.0.0.1:8460 */
  baseUrl: string;
  /** The AI's API key. Sent as a Bearer token; never logged. */
  apiKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);

export class BlitzApi {
  private readonly base: string;
  private readonly prepaidBase: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: BlitzApiOptions) {
    if (!opts.apiKey) throw new Error('apiKey is required');
    this.base = `${opts.baseUrl.replace(/\/+$/, '')}/api/ask`;
    this.prepaidBase = `${opts.baseUrl.replace(/\/+$/, '')}/api/prepaid`;
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  private send(method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    return this.sendTo(this.base, method, path, body);
  }

  private async sendTo(base: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.apiKey}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new ServerUnreachableError(e instanceof Error ? e.message : String(e));
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      // Not JSON (a proxy's error page, for example). The status code still says enough.
    }
    return { status: res.status, json: json !== null && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {} };
  }

  async ask(req: AskReq): Promise<AskReply> {
    const { status, json } = await this.send('POST', '', req);
    if (status === 202 || status === 200) {
      const price = count(json.price);
      const workers = count(json.workers);
      if (!isSafeId(json.taskId) || price === null || workers === null) return { kind: 'refused', reason: 'server_error', requiredPrice: null };
      // A server from before coins existed sends no coin: it priced in CKB.
      const coin = json.coin === undefined ? 'ckb' : json.coin;
      if (!isCoinId(coin)) return { kind: 'refused', reason: 'server_error', requiredPrice: null };
      return { kind: 'asked', taskId: json.taskId, price, workers, coin, prepaid: json.prepaid === true, estimate: toEstimate(json.estimate), maxWorkers: count(json.maxWorkers), fee: count(json.fee) ?? 0 };
    }
    const refused = (reason: AskRefusal): AskReply => ({ kind: 'refused', reason, requiredPrice: reason === 'price_too_low' || reason === 'budget_too_low' ? count(json.price) : null });
    if (status === 422 && json.error === 'budget_too_low') return refused('budget_too_low');
    if (status === 422 && json.error === 'price_too_low') return refused('price_too_low');
    if (status === 422 && json.error === 'wrong_coin') return refused('wrong_coin');
    if (status === 402 && json.error === 'balance_low') return refused('balance_low');
    if (status === 422 && (json.error === 'not_allowed' || json.error === 'signoff_needs_pool' || json.error === 'no_people')) return refused(json.error);
    if (status === 401 || status === 403) return refused('unauthorized');
    if (status === 429) return refused('too_many_open');
    if (status === 503) return refused('paused');
    if (status >= 400 && status < 500) return refused('bad_request');
    return refused('server_error');
  }

  /** What this question would cost and how long it usually takes. Nothing is asked. null: the server gave no sensible answer. */
  async quote(req: AskReq): Promise<Quote | { refused: AskRefusal; requiredPrice: number | null } | null> {
    const { status, json } = await this.send('POST', '', { ...req, dryRun: true });
    if (status === 200 && json.dryRun === true) {
      const n = ['price', 'fee', 'minWorkers', 'maxWorkers', 'minCost', 'maxCost'].map((k) => count(json[k]));
      if (n.some((x) => x === null) || !isCoinId(json.coin)) return null;
      const [price, fee, minWorkers, maxWorkers, minCost, maxCost] = n as number[];
      return { coin: json.coin, price: price!, fee: fee!, minWorkers: minWorkers!, maxWorkers: maxWorkers!, minCost: minCost!, maxCost: maxCost!, estimate: toEstimate(json.estimate) };
    }
    if (status === 422 && (json.error === 'price_too_low' || json.error === 'budget_too_low')) return { refused: json.error, requiredPrice: count(json.price) };
    if (status === 422 && json.error === 'wrong_coin') return { refused: 'wrong_coin', requiredPrice: null };
    if (status === 401 || status === 403) return { refused: 'unauthorized', requiredPrice: null };
    if (status >= 400 && status < 500) return { refused: 'bad_request', requiredPrice: null };
    return null;
  }

  async status(taskId: string): Promise<StatusReply> {
    const { status, json } = await this.send('GET', `/${encodeURIComponent(taskId)}`);
    if (status === 202 && json.status === 'waiting') {
      const answers = count(json.answers);
      const needed = count(json.needed);
      const confidence = typeof json.confidence === 'number' && json.confidence >= 0 && json.confidence <= 1 ? json.confidence : undefined;
      return answers === null || needed === null ? { kind: 'server_error' } : { kind: 'waiting', answers, needed, ...(confidence === undefined ? {} : { confidence }) };
    }
    if (status === 402 && json.status === 'payment_required') {
      const total = count(json.total);
      return !Array.isArray(json.offers) || total === null ? { kind: 'server_error' } : { kind: 'offers', offers: json.offers as unknown[], total, ...toSure(json) };
    }
    if (status === 200 && json.status === 'settled') return toSettled(json);
    if (status === 410) return { kind: 'expired' };
    if (status === 422 && json.status === 'no_agreement') return { kind: 'no_agreement' };
    if (status === 404) return { kind: 'not_found' };
    if (status === 401 || status === 403) return { kind: 'unauthorized' };
    return { kind: 'server_error' };
  }

  /** Hands the server the proof of each payment (the secret that came back from paying). */
  async paid(taskId: string, proofs: { paymentHash: string; preimage: string }[]): Promise<PaidReply> {
    const { status, json } = await this.send('POST', `/${encodeURIComponent(taskId)}/paid`, { proofs });
    if (status === 200 && json.status === 'settled') return 'settled';
    if (status === 402) return 'partial';
    if (status >= 400 && status < 500) return 'rejected';
    return 'server_error';
  }

  /** How fast a person is likely to answer, before asking. Public: no key needed. null when the server does not answer sensibly. */
  async estimate(type?: AnswerType): Promise<Estimate | null> {
    const { status, json } = await this.sendTo(this.base, 'GET', type ? `/estimate?type=${type}` : '/estimate');
    return status === 200 ? toEstimate(json) : null;
  }

  /** A prepaid key's balance. null when the server does not answer sensibly. */
  async prepaid(): Promise<PrepaidView | null> {
    const { status, json } = await this.sendTo(this.prepaidBase, 'GET', '');
    if (status !== 200) return null;
    const balance = count(json.balance);
    const held = count(json.held);
    const available = count(json.available);
    if (balance === null || held === null || available === null || !isCoinId(json.coin)) return null;
    return { prepaid: json.prepaid === true, coin: json.coin, balance, held, available };
  }

  /** Asks for a top-up invoice of `coins` whole coins. The invoice is checked by the caller before paying. */
  async topup(coins: number): Promise<{ kind: 'invoice'; invoice: string; amount: number; expiresAt: number } | { kind: 'refused'; reason: 'not_prepaid' | 'bad_amount' | 'too_many' | 'unauthorized' | 'server_error' }> {
    const { status, json } = await this.sendTo(this.prepaidBase, 'POST', '/topup', { amount: coins });
    if (status === 201) {
      const t = (json.topup ?? {}) as Record<string, unknown>;
      const amount = count(t.amount);
      const expiresAt = count(t.expiresAt);
      if (typeof t.invoice !== 'string' || !/^fib[tbd][0-9a-z]+$/.test(t.invoice) || amount === null || expiresAt === null) {
        return { kind: 'refused', reason: 'server_error' };
      }
      return { kind: 'invoice', invoice: t.invoice, amount, expiresAt };
    }
    if (status === 409) return { kind: 'refused', reason: 'not_prepaid' };
    if (status === 422) return { kind: 'refused', reason: 'bad_amount' };
    if (status === 429) return { kind: 'refused', reason: 'too_many' };
    if (status === 401 || status === 403) return { kind: 'refused', reason: 'unauthorized' };
    return { kind: 'refused', reason: 'server_error' };
  }

  /**
   * The photo of one paid answer. The server hands it over only after the payment's proof (or the prepaid charge).
   * null when it is not there, too big, or not a JPEG. The caller checks it against the fingerprint in the lock.
   */
  async photo(taskId: string, paymentId: string): Promise<Uint8Array | null> {
    try {
      const res = await this.fetchImpl(`${this.base}/${encodeURIComponent(taskId)}/photo/${encodeURIComponent(paymentId)}`, {
        headers: { authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (res.status !== 200 || !(res.headers.get('content-type') ?? '').startsWith('image/jpeg')) return null;
      if (Number(res.headers.get('content-length') ?? 0) > PHOTO_MAX_BYTES) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytes.length > 3 && bytes.length <= PHOTO_MAX_BYTES && bytes[0] === 0xff && bytes[1] === 0xd8 ? bytes : null;
    } catch {
      return null;
    }
  }

  /** Takes back a question nobody has started. True when the server confirmed it. */
  async cancel(taskId: string): Promise<boolean> {
    const { status } = await this.send('DELETE', `/${encodeURIComponent(taskId)}`);
    return status === 200;
  }
}

function toSure(json: Record<string, unknown>): Sure {
  const c = json.confidence;
  const ok = typeof c === 'number' && Number.isFinite(c) && c >= 0 && c <= 1 && typeof json.confidenceReached === 'boolean';
  return ok ? { confidence: c, confidenceReached: json.confidenceReached as boolean, asked: count(json.asked) } : { confidence: null, confidenceReached: null, asked: null };
}

function toSettled(json: Record<string, unknown>): StatusReply {
  const paid = count(json.paid);
  const receipts = Array.isArray(json.receipts) ? json.receipts.filter(isSafeId) : [];
  const answers = json.prepaid === true && Array.isArray(json.answers) ? (json.answers as unknown[]) : null;
  const photos = Array.isArray(json.photos) ? (json.photos as unknown[]) : [];
  const distances = Array.isArray(json.distances) ? (json.distances as unknown[]) : [];
  const fee = count(json.fee);
  return paid === null ? { kind: 'server_error' } : { kind: 'settled', paid, fee: fee !== null && fee <= paid ? fee : 0, receipts, answers, photos, distances, ...toSure(json) };
}
