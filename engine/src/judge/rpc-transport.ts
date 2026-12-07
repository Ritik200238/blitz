// Sends one JSON-RPC call over HTTP and returns its result. Knows nothing about which methods are allowed:
// that is decided by the two callers, hub-read.ts (Fiber wallets) and chain-read.ts (the CKB chain), which
// each check their own short read-only list before calling this. Nothing else may import this file
// (engine/tests/judge/readonly.test.ts checks that).

export type FetchFn = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

/** The other side did not answer (down, slow, refused) or answered with an error. */
export class WalletUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WalletUnreachableError';
  }
}

const realFetch: FetchFn = (url, init) => fetch(url, init);
// Tests swap this for a fake wallet. Real code never touches it.
let defaultFetch: FetchFn = realFetch;
export function setRpcFetchForTests(fn: FetchFn | null): void {
  defaultFetch = fn ?? realFetch;
}

export interface TransportOptions {
  /** Give up after this long, so a hanging wallet cannot hang the page that asked. */
  timeoutMs?: number;
  /** Optional access token, sent as a Bearer token. */
  token?: string;
  fetchFn?: FetchFn;
}

let nextId = 1;

export async function sendJsonRpc<T>(url: string, method: string, params: readonly unknown[], options: TransportOptions = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 2500);
  let text: string;
  try {
    // Always one single call object, never a batch: one request can never carry a second method.
    const res = await (options.fetchFn ?? defaultFetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
      signal: controller.signal,
    });
    text = await res.text();
    if (!res.ok && !text.trim().startsWith('{')) throw new WalletUnreachableError(`answered HTTP ${res.status}`);
  } catch (err) {
    if (err instanceof WalletUnreachableError) throw err;
    // The raw error is not passed on: it can contain the address of a control port.
    throw new WalletUnreachableError(controller.signal.aborted ? 'did not answer in time' : 'is not reachable');
  } finally {
    clearTimeout(timer);
  }
  let body: { result?: T; error?: { code?: number; message?: string } };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    throw new WalletUnreachableError('gave an answer we could not read');
  }
  if (typeof body !== 'object' || body === null) throw new WalletUnreachableError('gave an answer we could not read');
  if (body.error) throw new WalletUnreachableError(`refused ${method}: ${String(body.error.message ?? 'error').slice(0, 120)}`);
  if (body.result === undefined) throw new WalletUnreachableError('gave an empty answer');
  return body.result;
}
