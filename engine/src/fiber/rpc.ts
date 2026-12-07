// Small JSON-RPC 2.0 client (Fiber nodes and the CKB chain node both speak it).
// Every failure becomes an RpcError that says WHICH call failed and HOW, because the two kinds
// need opposite handling when money is involved:
//   kind 'rpc'                -> the node answered "no". Nothing happened. Safe to treat as a failure.
//   kind 'timeout' | 'network' | 'http' | 'bad_response'
//                             -> we do not know whether the node got the call. Never assume it did not.

export type RpcErrorKind = 'rpc' | 'timeout' | 'network' | 'http' | 'bad_response';

export class RpcError extends Error {
  readonly kind: RpcErrorKind;
  readonly method: string;
  readonly code: number | null;
  readonly data: unknown;

  constructor(kind: RpcErrorKind, method: string, message: string, code: number | null = null, data: unknown = null) {
    super(`${method}: ${message}`);
    this.name = 'RpcError';
    this.kind = kind;
    this.method = method;
    this.code = code;
    this.data = data;
  }

  /** True when the node itself refused the call (so we know it did not take effect). */
  get answered(): boolean {
    return this.kind === 'rpc';
  }
}

export type RpcCall = <T = unknown>(method: string, params?: unknown[]) => Promise<T>;

export interface RpcOptions {
  /** Give up after this long. Default 15 s: an open_channel or a send on a busy node can take a few seconds. */
  timeoutMs?: number;
  /** Extra headers (the public CKB node wants a user agent). */
  headers?: Record<string, string>;
  /** Tests pass their own fetch. */
  fetchImpl?: typeof fetch;
}

const text = (v: unknown): string => {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
};

export function makeRpc(url: string, options: RpcOptions = {}): RpcCall {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const doFetch = options.fetchImpl ?? fetch;
  let nextId = 1;

  return async <T = unknown>(method: string, params: unknown[] = []): Promise<T> => {
    const id = nextId++;
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...options.headers },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const name = (e as { name?: string } | null)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new RpcError('timeout', method, `no answer after ${timeoutMs} ms`);
      const cause = (e as { cause?: { code?: string; message?: string } } | null)?.cause;
      throw new RpcError('network', method, `cannot reach the node (${cause?.code ?? cause?.message ?? (e as Error)?.message ?? 'unknown'})`);
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      if (!res.ok) throw new RpcError('http', method, `HTTP ${res.status}`);
      throw new RpcError('bad_response', method, 'the answer was not JSON');
    }
    if (body === null || typeof body !== 'object') throw new RpcError('bad_response', method, 'the answer was not a JSON-RPC object');

    const { error, result } = body as { error?: { code?: number; message?: unknown; data?: unknown }; result?: unknown };
    if (error) {
      // Fiber puts the useful part in `message`, sometimes with more in `data`.
      const detail = error.data == null ? '' : ` (${text(error.data)})`;
      throw new RpcError('rpc', method, `${text(error.message ?? 'error')}${detail}`, typeof error.code === 'number' ? error.code : null, error.data ?? null);
    }
    if (!res.ok) throw new RpcError('http', method, `HTTP ${res.status}`);
    return result as T;
  };
}
