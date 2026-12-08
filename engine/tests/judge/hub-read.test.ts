// The read-only wallet client must refuse every method that can change something, before anything is sent.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CHAIN_READ_METHODS, chainCall } from '../../src/judge/chain-read.ts';
import { makeReadClient, NotReadOnlyError, READ_METHODS, WalletUnreachableError, hexToNumber, setRpcFetchForTests, type FetchFn, type ReadMethod } from '../../src/judge/hub-read.ts';

const answer = (result: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result }) });

function spyClient(result: unknown = { ok: 1 }) {
  const sent: { url: string; method: string; params: unknown; headers: Record<string, string> }[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const body = JSON.parse(init.body) as { method: string; params: unknown };
    sent.push({ url, method: body.method, params: body.params, headers: init.headers });
    return answer(result);
  };
  return { sent, fetchFn };
}

describe('hub-read: only read methods ever leave', () => {
  const moneyMovers = [
    'send_payment', 'open_channel', 'shutdown_channel', // the three named in the task
    'send_payment_with_router', 'accept_channel', 'abandon_channel', 'update_channel', 'new_invoice', 'cancel_invoice',
    'settle_invoice', 'connect_peer', 'disconnect_peer', 'add_tlc', 'remove_tlc', 'commitment_signed',
    'submit_commitment_transaction', 'create_watch_channel', 'remove_watch_channel', 'backup', 'send_btc', 'receive_btc',
  ];
  for (const method of moneyMovers) {
    it(`refuses ${method} and sends nothing`, async () => {
      const { sent, fetchFn } = spyClient();
      const client = makeReadClient('http://hub.test', { fetchFn });
      await expect(client.call(method as ReadMethod, [{}])).rejects.toBeInstanceOf(NotReadOnlyError);
      expect(sent).toHaveLength(0);
    });
  }

  it('refuses look-alikes: wrong case, spaces, empty, non-strings', async () => {
    const { sent, fetchFn } = spyClient();
    const client = makeReadClient('http://hub.test', { fetchFn });
    const tricks: unknown[] = ['NODE_INFO', ' node_info', 'node_info ', 'node_info\n', '', 'list_channels;send_payment', undefined, null, 42, ['node_info'], { toString: () => 'node_info' }, '__proto__', 'constructor'];
    for (const t of tricks) await expect(client.call(t as ReadMethod, [])).rejects.toBeInstanceOf(NotReadOnlyError);
    expect(sent).toHaveLength(0);
  });

  it('refuses params that are not a list (a batch cannot be smuggled in)', async () => {
    const { sent, fetchFn } = spyClient();
    const client = makeReadClient('http://hub.test', { fetchFn });
    await expect(client.call('node_info', { method: 'send_payment' } as unknown as unknown[])).rejects.toBeInstanceOf(NotReadOnlyError);
    expect(sent).toHaveLength(0);
  });

  it('the list cannot be added to at run time', () => {
    expect(Object.isFrozen(READ_METHODS)).toBe(true);
    expect(() => (READ_METHODS as unknown as string[]).push('send_payment')).toThrow();
    expect([...READ_METHODS]).toEqual(['node_info', 'list_channels', 'list_peers', 'graph_nodes', 'graph_channels']);
  });

  it('sends each allowed method as one single JSON-RPC call', async () => {
    const { sent, fetchFn } = spyClient({ channels: [], peers: [] });
    const client = makeReadClient('http://hub.test', { fetchFn });
    await client.nodeInfo();
    await client.listChannels();
    await client.listChannels(true);
    await client.listPeers();
    await client.call('graph_nodes', [{}]);
    await client.call('graph_channels', [{}]);
    expect(sent.map((s) => s.method)).toEqual(['node_info', 'list_channels', 'list_channels', 'list_peers', 'graph_nodes', 'graph_channels']);
    expect(sent[1].params).toEqual([{ include_closed: false }]);
    expect(sent[2].params).toEqual([{ include_closed: true }]);
    expect(sent[0].headers.authorization).toBeUndefined();
  });

  it('sends a read-only access token as Bearer when one is set', async () => {
    const { sent, fetchFn } = spyClient();
    await makeReadClient('http://hub.test', { fetchFn, token: 'tok123' }).nodeInfo();
    expect(sent[0].headers.authorization).toBe('Bearer tok123');
  });

  // Fiber's own list of which method needs which right. Every method that needs a "write" right must be refused,
  // and every method we allow must be a pure "read" there.
  const rulesFile = path.resolve(process.cwd(), '..', 'reference', 'repos', 'fiber', 'docs', 'biscuit-auth.md');
  it.skipIf(!fs.existsSync(rulesFile))("agrees with Fiber's own read/write rules (biscuit-auth.md)", async () => {
    const text = fs.readFileSync(rulesFile, 'utf8');
    const rules = new Map<string, string>();
    for (const m of text.matchAll(/rule\(\s*"([a-z_]+)"\s*,\s*r#"([\s\S]*?)"#/g)) rules.set(m[1], m[2]);
    expect(rules.size).toBeGreaterThan(30);
    for (const allowed of READ_METHODS) {
      const rule = rules.get(allowed);
      expect(rule, `${allowed} must be in Fiber's rule list`).toBeDefined();
      expect(rule).toMatch(/allow if read\(/);
      expect(rule).not.toMatch(/write\(/);
    }
    const { sent, fetchFn } = spyClient();
    const client = makeReadClient('http://hub.test', { fetchFn });
    let refused = 0;
    for (const [method, rule] of rules) {
      if (!/write\(/.test(rule) && !/right\(/.test(rule)) continue;
      await expect(client.call(method as ReadMethod, []), method).rejects.toBeInstanceOf(NotReadOnlyError);
      refused++;
    }
    expect(refused).toBeGreaterThan(20);
    expect(sent).toHaveLength(0);
  });

  // Every method in the Fiber API reference that is not on our list must be refused.
  const apiDir = path.resolve(process.cwd(), '..', 'reference', 'repos', 'fiber-docs', 'content', 'docs', 'api-reference');
  it.skipIf(!fs.existsSync(apiDir))('refuses every other method in the Fiber API reference', async () => {
    const methods = new Set<string>();
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.mdx')) for (const m of fs.readFileSync(full, 'utf8').matchAll(/^### Method `([a-z_]+)`/gm)) methods.add(m[1]);
      }
    };
    walk(apiDir);
    expect(methods.size).toBeGreaterThan(25);
    for (const allowed of READ_METHODS) expect(methods.has(allowed), `${allowed} is a real Fiber method`).toBe(true);
    const { sent, fetchFn } = spyClient();
    const client = makeReadClient('http://hub.test', { fetchFn });
    for (const method of methods) {
      if ((READ_METHODS as readonly string[]).includes(method)) continue;
      await expect(client.call(method as ReadMethod, []), method).rejects.toBeInstanceOf(NotReadOnlyError);
    }
    expect(sent).toHaveLength(0);
  });
});

describe('hub-read: a wallet that is down or broken', () => {
  it('turns a refused connection into WalletUnreachableError without leaking the address', async () => {
    const client = makeReadClient('http://127.0.0.1:8427', { fetchFn: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8427'); } });
    const err = await client.nodeInfo().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletUnreachableError);
    expect((err as Error).message).not.toContain('8427');
  });

  it('gives up on a wallet that hangs', async () => {
    const hanging: FetchFn = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const started = Date.now();
    const err = await makeReadClient('http://hub.test', { fetchFn: hanging, timeoutMs: 80 }).nodeInfo().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletUnreachableError);
    expect((err as Error).message).toContain('in time');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('treats an RPC error, bad JSON and an empty answer as unreachable', async () => {
    const reply = (text: string, okFlag = true, status = 200): FetchFn => async () => ({ ok: okFlag, status, text: async () => text });
    for (const fetchFn of [
      reply('{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"Unauthorized"}}'),
      reply('<html>502</html>', false, 502),
      reply('not json'),
      reply('{"jsonrpc":"2.0","id":1}'),
      reply('null'),
    ]) {
      await expect(makeReadClient('http://hub.test', { fetchFn }).nodeInfo()).rejects.toBeInstanceOf(WalletUnreachableError);
    }
  });

  it('reads hex amounts and treats rubbish as 0', () => {
    expect(hexToNumber('0x5f5e100')).toBe(100_000_000);
    expect(hexToNumber('0x0')).toBe(0);
    expect(hexToNumber('12')).toBe(0);
    expect(hexToNumber(undefined)).toBe(0);
    expect(hexToNumber('0xzz')).toBe(0);
  });
});

describe('chain-read: only the balance question', () => {
  it('allows the two balance reads and nothing else', async () => {
    const seen: string[] = [];
    setRpcFetchForTests(async (_url, init) => {
      seen.push((JSON.parse(init.body) as { method: string }).method);
      return answer({ capacity: '0x64' });
    });
    try {
      expect([...CHAIN_READ_METHODS]).toEqual(['get_cells_capacity', 'get_cells']);
      await chainCall('get_cells_capacity', [{}]);
      for (const m of ['send_transaction', 'test_tx_pool_accept', 'clear_tx_pool', 'remove_transaction', 'get_transaction', 'get_live_cell']) {
        await expect(chainCall(m as 'get_cells_capacity', [])).rejects.toBeInstanceOf(NotReadOnlyError);
      }
      expect(seen).toEqual(['get_cells_capacity']);
    } finally {
      setRpcFetchForTests(null);
      vi.restoreAllMocks();
    }
  });
});
