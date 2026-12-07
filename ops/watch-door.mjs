// The safety watcher door.
// A worker's browser wallet must hand its pay line updates to our watch node (the watchtower),
// and it does that with JSON-RPC over WebSocket. The watch node's RPC port can do far more than
// that (open pay lines, send payments), so browsers must never reach it directly. This door
// listens on 127.0.0.1:8439, lets ONLY the watchtower methods through to the watch node, and
// refuses everything else.
//
// Logs go to stdout as one JSON line per call: method name, size, time, ok/failed.
// Parameter values and results are never logged: create_watch_channel carries a settlement key.
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { DOOR_PORT, rpcUrl } from './lib/paths.mjs';
import { WATCHTOWER_METHODS } from './lib/watchtower-methods.mjs';

const HOST = '127.0.0.1';
const TARGET = rpcUrl('watch');
// The biggest watchtower call in our spike browser test was about 1 KB. 1 MB leaves room for a
// pay line with many pending payments and still stops someone from flooding the watch node.
const MAX_BYTES = 1024 * 1024;

const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
/** Only ever log a name we know; an unknown "method" could be any text a caller chose to send. */
const safeName = (m) => (typeof m === 'string' && /^[a-z_]{1,64}$/.test(m) ? m : '(not a method name)');

/** Takes one JSON-RPC message (text), returns the answer (text). Never throws. */
async function relay(text, via, conn) {
  if (Buffer.byteLength(text) > MAX_BYTES) {
    log({ via, conn, refused: 'too big', bytes: Buffer.byteLength(text) });
    return JSON.stringify(rpcError(null, -32600, 'door: message too big'));
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    log({ via, conn, refused: 'not JSON', bytes: text.length });
    return JSON.stringify(rpcError(null, -32700, 'Parse error'));
  }
  const isBatch = Array.isArray(body);
  const calls = isBatch ? body : [body];
  if (!calls.length || calls.some((c) => !c || typeof c !== 'object')) {
    log({ via, conn, refused: 'not a JSON-RPC call' });
    return JSON.stringify(rpcError(null, -32600, 'Invalid Request'));
  }

  // One method that is not allowed refuses the whole message: nothing is forwarded.
  const blocked = calls.filter((c) => !WATCHTOWER_METHODS.has(c.method));
  if (blocked.length) {
    log({ via, conn, refused: 'method not allowed', methods: blocked.map((c) => safeName(c.method)) });
    const errors = calls.map((c) => rpcError(c.id, -32601, 'door: only safety watcher (watchtower) methods are allowed'));
    return JSON.stringify(isBatch ? errors : errors[0]);
  }

  const t0 = Date.now();
  let answerText;
  try {
    const upstream = await fetch(TARGET, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text, signal: AbortSignal.timeout(30_000) });
    answerText = await upstream.text();
  } catch {
    log({ via, conn, methods: calls.map((c) => c.method), ok: false, error: 'watch node unreachable', ms: Date.now() - t0 });
    const errors = calls.map((c) => rpcError(c.id, -32000, 'door: the safety watcher is not reachable right now'));
    return JSON.stringify(isBatch ? errors : errors[0]);
  }

  let answers = [];
  try {
    const parsed = JSON.parse(answerText);
    answers = Array.isArray(parsed) ? parsed : [parsed];
  } catch { /* forwarded as-is below; logged as failed */ }
  calls.forEach((c, i) => {
    const a = answers.find((x) => x?.id === c.id) ?? answers[i];
    // Error text from the node can repeat parameter values, so only its code is logged.
    log({ via, conn, method: c.method, bytes: text.length, ms: Date.now() - t0, ok: Boolean(a && !a.error), errorCode: a?.error?.code });
  });
  return answerText;
}

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'cross-origin-resource-policy': 'cross-origin', // the wallet page is cross-origin isolated (COEP)
};

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, service: 'safety watcher door' }));
  }
  if (req.method !== 'POST') { res.writeHead(405, cors); return res.end(); }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) { res.writeHead(413, cors); res.end(); req.destroy(); log({ via: 'http', refused: 'too big' }); return; }
    chunks.push(chunk);
  }
  const out = await relay(Buffer.concat(chunks).toString('utf8'), 'http', null);
  res.writeHead(200, { ...cors, 'content-type': 'application/json' });
  res.end(out);
});

const wss = new WebSocketServer({ server, maxPayload: MAX_BYTES });
let connections = 0;
wss.on('connection', (socket) => {
  const conn = ++connections;
  log({ via: 'ws', conn, event: 'connected' });
  // Answer in the order the calls arrived: the wallet's updates for one pay line must not overtake each other.
  let queue = Promise.resolve();
  socket.on('message', (data) => {
    queue = queue.then(async () => {
      const out = await relay(data.toString(), 'ws', conn);
      if (socket.readyState === socket.OPEN) socket.send(out);
    });
  });
  socket.on('close', (code) => log({ via: 'ws', conn, event: 'closed', code }));
  socket.on('error', () => log({ via: 'ws', conn, event: 'error' }));
});

server.on('error', (e) => { log({ event: 'cannot start', error: e.code ?? String(e.message) }); process.exit(1); });
server.listen(DOOR_PORT, HOST, () => log({ event: 'door listening', address: `${HOST}:${DOOR_PORT}`, forwardsTo: TARGET, methods: [...WATCHTOWER_METHODS] }));
