// The four HTTP calls an AI makes to the Blitz server. Nothing else in this package talks to it.
//
//   POST   /api/ask            -> 202 { taskId, price, workers }   (422 when our max price is below their price)
//   GET    /api/ask/:id        -> 202 waiting | 402 offers | 200 settled | 410 expired | 422 no_agreement
//   POST   /api/ask/:id/paid   -> 200 settled
//   DELETE /api/ask/:id        -> 200 cancelled
//
// Everything the server sends back is reduced to known words and whole numbers here. Free text from
// the network (error messages included) is dropped, so it can never end up in front of an AI model.
import { isCoinId } from './coin.ts';
import type { CoinId } from './wire.ts';
import { isSafeId } from './answers.ts';
import type { AskReq } from './wire.ts';

/** The server did not answer (down, wrong address, timed out). Worth trying again. */
export class ServerUnreachableError extends Error {
  constructor(detail: string) {
    super(`Blitz server did not answer (${detail})`);
    this.name = 'ServerUnreachableError';
  }
}

export type AskRefusal = 'price_too_low' | 'wrong_coin' | 'bad_request' | 'unauthorized' | 'paused' | 'too_many_open' | 'server_error';

export type AskReply =
  | { kind: 'asked'; taskId: string; price: number; workers: number; coin: CoinId }
  /** requiredPrice: what the server charges per worker, when it said so. */
  | { kind: 'refused'; reason: AskRefusal; requiredPrice: number | null };

export type StatusReply =
  | { kind: 'waiting'; answers: number; needed: number }
  /** Offers are passed on unchecked; the client checks each one before it pays. */
  | { kind: 'offers'; offers: unknown[]; total: number }
  | { kind: 'settled'; paid: number; receipts: string[] }
  | { kind: 'expired' }
  | { kind: 'no_agreement' }
  | { kind: 'not_found' }
  | { kind: 'unauthorized' }
  | { kind: 'server_error' };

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
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: BlitzApiOptions) {
    if (!opts.apiKey) throw new Error('apiKey is required');
    this.base = `${opts.baseUrl.replace(/\/+$/, '')}/api/ask`;
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  private async send(method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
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
      return { kind: 'asked', taskId: json.taskId, price, workers, coin };
    }
    const refused = (reason: AskRefusal): AskReply => ({ kind: 'refused', reason, requiredPrice: reason === 'price_too_low' ? count(json.price) : null });
    if (status === 422 && json.error === 'price_too_low') return refused('price_too_low');
    if (status === 422 && json.error === 'wrong_coin') return refused('wrong_coin');
    if (status === 401 || status === 403) return refused('unauthorized');
    if (status === 429) return refused('too_many_open');
    if (status === 503) return refused('paused');
    if (status >= 400 && status < 500) return refused('bad_request');
    return refused('server_error');
  }

  async status(taskId: string): Promise<StatusReply> {
    const { status, json } = await this.send('GET', `/${encodeURIComponent(taskId)}`);
    if (status === 202 && json.status === 'waiting') {
      const answers = count(json.answers);
      const needed = count(json.needed);
      return answers === null || needed === null ? { kind: 'server_error' } : { kind: 'waiting', answers, needed };
    }
    if (status === 402 && json.status === 'payment_required') {
      const total = count(json.total);
      return !Array.isArray(json.offers) || total === null ? { kind: 'server_error' } : { kind: 'offers', offers: json.offers as unknown[], total };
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

  /** Takes back a question nobody has started. True when the server confirmed it. */
  async cancel(taskId: string): Promise<boolean> {
    const { status } = await this.send('DELETE', `/${encodeURIComponent(taskId)}`);
    return status === 200;
  }
}

function toSettled(json: Record<string, unknown>): StatusReply {
  const paid = count(json.paid);
  const receipts = Array.isArray(json.receipts) ? json.receipts.filter(isSafeId) : [];
  return paid === null ? { kind: 'server_error' } : { kind: 'settled', paid, receipts };
}
