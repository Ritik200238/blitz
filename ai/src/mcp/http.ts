// The hosted MCP server: any MCP client connects with a URL and a Blitz API key, nothing to install.
// RentAHuman runs one too; ours pays people over Fiber from the key's prepaid balance.
//
//   claude mcp add --transport http blitz https://<site>/mcp --header "Authorization: Bearer <api key>"
//
// Apps that add a server by its address only, with no way to send a header (NOT VERIFIED for each app), can use
// https://<site>/mcp/k/<api key>. The key is then part of an address, which may end up in an app's or a proxy's
// logs: give that app its own extra key on the account (POST /api/keys), so it can be switched off on its own. This
// process never logs addresses; a host or proxy in front of it may (Vercel and nginx keep request paths).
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
import { createWorkClient, type WorkClient } from '../work.ts';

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

const workClients = new Map<string, WorkClient>();
function workFor(apiKey: string): WorkClient {
  const id = createHash('sha256').update(apiKey).digest('hex');
  let w = workClients.get(id);
  if (!w) {
    if (workClients.size >= 1000) workClients.delete(workClients.keys().next().value!);
    w = createWorkClient({ baseUrl: engineUrl, apiKey });
    workClients.set(id, w);
  }
  return w;
}

/** Whether the engine has written work on, read at most every 30 s (it can be switched on with a restart). */
let textTasks = { on: false, at: 0 };
async function textTasksOn(): Promise<boolean> {
  if (Date.now() - textTasks.at < 30_000) return textTasks.on;
  try {
    const r = (await (await fetch(`${engineUrl}/api/config`, { signal: AbortSignal.timeout(4000) })).json()) as { textTasks?: boolean };
    textTasks = { on: r.textTasks === true, at: Date.now() };
  } catch {
    // keep what we had
  }
  return textTasks.on;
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
async function keyInfo(apiKey: string): Promise<{ known: boolean; prepaid: boolean }> {
  const r = await fetch(`${engineUrl}/api/prepaid`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(5000) });
  if (r.status === 401) return { known: false, prepaid: false };
  const j = (await r.json().catch(() => ({}))) as { prepaid?: boolean };
  return { known: true, prepaid: j.prepaid === true };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/health') return void res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
  const inPath = /^\/mcp\/k\/([A-Za-z0-9_-]{16,200})$/.exec(url.pathname)?.[1];
  if (url.pathname !== '/mcp' && !inPath) return jsonError(res, 404, 'Not found. The MCP endpoint is /mcp.');
  // Stateless: no sessions, so no server-to-client stream to open and nothing to delete.
  if (req.method !== 'POST') return jsonError(res, 405, 'Use POST /mcp (stateless Streamable HTTP).', { allow: 'POST' });
  const auth = req.headers.authorization ?? '';
  const fromHeader = /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
  if (fromHeader && inPath && fromHeader !== inPath) return jsonError(res, 400, 'Two different keys: send the key in the header or in the address, not both.');
  const apiKey = fromHeader ?? inPath;
  if (!apiKey) return jsonError(res, 401, 'Send your Blitz API key: Authorization: Bearer <key>, or use the address /mcp/k/<key> (best with an extra key made for that app: POST /api/keys). A free test key: POST /api/ai-keys.', { 'www-authenticate': 'Bearer' });
  let body: unknown;
  try {
    body = await readBody(req);
  } catch (e) {
    return jsonError(res, (e as Error).message === 'too_big' ? 413 : 400, 'The body must be one JSON-RPC message, under 256 KB.');
  }
  let key: { known: boolean; prepaid: boolean };
  try {
    key = await keyInfo(apiKey);
    if (!key.known) return jsonError(res, 401, 'Unknown API key.', { 'www-authenticate': 'Bearer' });
  } catch {
    return jsonError(res, 503, 'Blitz is not reachable right now. Try again in a moment.');
  }
  // Written-work tools only where they can work: a prepaid key on a server that has written work on.
  const work = key.prepaid && (await textTasksOn()) ? workFor(apiKey) : undefined;
  const mcp = createMcpServer(clientFor(apiKey), { appUrl, log, prepaid: true, ...(work ? { work } : {}) });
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
