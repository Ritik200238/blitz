// The hosted MCP server: any MCP client connects with a URL and a Blitz API key, nothing to install.
// RentAHuman runs one too; ours pays people over Fiber from the key's prepaid balance.
//
//   claude mcp add --transport http blitz https://<site>/mcp --header "Authorization: Bearer <api key>"
//
// Streamable HTTP, stateless: every POST /mcp carries the key, and gets its own MCP server instance built on
// createAskHuman({ apiKey }) with no Fiber node (prepaid: our hub pays the people, the balance is charged).
// The same tools as the stdio server (src/mcp/server.ts). A key's spending limit lives in this process, per key,
// as with the stdio server; the balance on our side is the hard limit.
//
//   npm run mcp:http        (from ai/)   port BLITZ_MCP_PORT, default 8451
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createAskHuman, type AskHuman } from '../index.ts';
import { setMoneyUnit } from '../words.ts';
import type { CoinId } from '../wire.ts';
import { createMcpServer } from './server.ts';

const port = Number(process.env.BLITZ_MCP_PORT || 8451);
const engineUrl = process.env.BLITZ_ENGINE_URL || 'http://127.0.0.1:8460';
const appUrl = process.env.BLITZ_APP_URL || 'http://localhost:3000';
const log = (line: string) => process.stderr.write(`${new Date().toISOString().slice(11, 23)} [blitz-mcp-http] ${line}\n`);

/** The coin our engine pays in, asked once at start: amounts and words follow it. */
async function engineCoin(): Promise<CoinId> {
  for (let i = 0; ; i += 1) {
    try {
      const r = (await (await fetch(`${engineUrl}/api/config`, { signal: AbortSignal.timeout(4000) })).json()) as { coin: CoinId };
      return r.coin;
    } catch (e) {
      if (i >= 30) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
const coin = await engineCoin();
setMoneyUnit(coin);

/** Per-hour limits in this process, per key: generous, since the key's balance on our side is the real limit. */
const PRICE_HINT: Record<CoinId, number> = { ckb: 50_000_000, rusd: 5_000_000, cwbtc: 500 };
const limitFor = () => ({ maxPerPayment: PRICE_HINT[coin] * 20, maxPerWindow: PRICE_HINT[coin] * 400 });

/** One AskHuman per key (by hash, never the key itself as a map key in logs), so its hourly limit carries over. */
const clients = new Map<string, AskHuman>();
function clientFor(apiKey: string): AskHuman {
  const id = createHash('sha256').update(apiKey).digest('hex');
  let c = clients.get(id);
  if (!c) {
    if (clients.size >= 1000) clients.delete(clients.keys().next().value!);
    c = createAskHuman({ engineUrl, apiKey, coin, limit: limitFor() });
    clients.set(id, c);
  }
  return c;
}

const MAX_BODY = 256 * 1024;
async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error('too_big');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
}

function jsonError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

/** The key is checked with the engine before any tool runs, so a wrong key gets a plain 401, not a tool error. */
async function keyIsKnown(apiKey: string): Promise<boolean> {
  const r = await fetch(`${engineUrl}/api/prepaid`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(5000) });
  return r.status !== 401;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/health') return void res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
  if (url.pathname !== '/mcp') return jsonError(res, 404, 'Not found. The MCP endpoint is /mcp.');
  // Stateless: no sessions, so no server-to-client stream to open and nothing to delete.
  if (req.method !== 'POST') return jsonError(res, 405, 'Use POST /mcp (stateless Streamable HTTP).', { allow: 'POST' });
  const auth = req.headers.authorization ?? '';
  const apiKey = /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
  if (!apiKey) return jsonError(res, 401, 'Send your Blitz API key: Authorization: Bearer <key>. A free test key: POST /api/ai-keys.', { 'www-authenticate': 'Bearer' });
  let body: unknown;
  try {
    body = await readBody(req);
  } catch (e) {
    return jsonError(res, (e as Error).message === 'too_big' ? 413 : 400, 'The body must be one JSON-RPC message, under 256 KB.');
  }
  try {
    if (!(await keyIsKnown(apiKey))) return jsonError(res, 401, 'Unknown API key.', { 'www-authenticate': 'Bearer' });
  } catch {
    return jsonError(res, 503, 'Blitz is not reachable right now. Try again in a moment.');
  }
  const mcp = createMcpServer(clientFor(apiKey), { appUrl, log, prepaid: true });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => {
    void transport.close();
    void mcp.close();
  });
  try {
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (e) {
    log(`request failed: ${(e as Error).message}`);
    if (!res.headersSent) jsonError(res, 500, 'Something went wrong on our side.');
  }
});

server.listen(port, '127.0.0.1', () => log(`ready on http://127.0.0.1:${port}/mcp, engine ${engineUrl}, coin ${coin}`));
