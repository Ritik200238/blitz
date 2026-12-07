// Local pass-through to the public CKB testnet RPC, with the genesis block served from disk.
//
// Why: when a native Fiber node funds a channel it asks its CKB RPC for the genesis block
// (get_block_by_number "0x0", about 2.3 MB). fnn v0.10.1 gives every CKB RPC call 10 seconds
// (CKB_RPC_TIMEOUT in crates/fiber-lib/src/ckb/config.rs). From here the public endpoints take
// 25-30 s to send that block, so funding failed again and again ("error decoding response body",
// "error sending request") and a new pay line took minutes or never opened (measured 7 Dec 2026).
// The genesis block never changes, so serving it locally is safe. Every other call goes to the
// public endpoints unchanged, with the second endpoint used when the first one cannot be reached.
//
// Usage: node ckb-rpc-cache.mjs            (started by start-nodes.mjs)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { CKB_CACHE_PORT, CKB_UPSTREAMS, nodesDir } from './lib/paths.mjs';

const cacheFile = path.join(nodesDir, 'ckb-cache', 'testnet-genesis-block.json');
const UPSTREAM_TIMEOUT_MS = 30_000;
const GENESIS_FETCH_TIMEOUT_MS = 180_000;
const MAX_BODY_BYTES = 1_000_000;

const log = (text) => console.log(`${new Date().toISOString()} ${text}`);

/** The genesis block as the RPC returns it in `result`, or null until it is loaded. */
let genesis = null;

async function rpcResult(url, method, params, timeoutMs) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error)}`);
  return body.result;
}

async function loadGenesis() {
  if (fs.existsSync(cacheFile)) {
    genesis = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    log(`genesis block loaded from ${cacheFile}`);
    return;
  }
  for (let attempt = 1; !genesis; attempt++) {
    for (const url of CKB_UPSTREAMS) {
      try {
        const t0 = Date.now();
        const block = await rpcResult(url, 'get_block_by_number', ['0x0'], GENESIS_FETCH_TIMEOUT_MS);
        if (block?.header?.number !== '0x0') throw new Error('reply is not the genesis block');
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        fs.writeFileSync(cacheFile, JSON.stringify(block));
        genesis = block;
        log(`genesis block fetched from ${url} in ${((Date.now() - t0) / 1000).toFixed(1)} s and saved`);
        return;
      } catch (e) {
        log(`genesis fetch from ${url} failed (attempt ${attempt}): ${e.message}`);
      }
    }
    await new Promise((r) => setTimeout(r, 5_000));
  }
}

/** Answers a single call from the cache, or returns null when it has to go upstream. */
function fromCache(call) {
  if (!genesis || !call || typeof call !== 'object') return null;
  const [first, verbosity] = Array.isArray(call.params) ? call.params : [];
  // Only the default JSON form is cached; verbosity "0x0" (raw bytes) is passed through.
  if (verbosity != null && verbosity !== '0x2') return null;
  const isGenesis =
    (call.method === 'get_block_by_number' && first === '0x0') ||
    (call.method === 'get_block' && typeof first === 'string' && first.toLowerCase() === genesis.header.hash);
  return isGenesis ? { jsonrpc: '2.0', id: call.id ?? null, result: genesis } : null;
}

async function forward(text) {
  let lastError;
  for (const url of CKB_UPSTREAMS) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      // A reply from the endpoint, even an RPC error, is the answer; only an unreachable endpoint falls through.
      return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
    } catch (e) {
      lastError = e;
      log(`upstream ${url} unreachable: ${e.message}`);
    }
  }
  throw lastError;
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) { res.writeHead(413); return res.end(); }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = undefined; }

  if (parsed && !Array.isArray(parsed)) {
    const cached = fromCache(parsed);
    if (cached) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(cached));
    }
  }
  try {
    const up = await forward(text);
    res.writeHead(up.status, { 'content-type': 'application/json' });
    res.end(up.body);
  } catch (e) {
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed?.id ?? null, error: { code: -32000, message: `ckb-rpc-cache: no upstream reachable: ${e.message}` } }));
  }
});

// Listen first so nodes started right after us can connect; the genesis block loads in the background.
server.listen(CKB_CACHE_PORT, '127.0.0.1', () => log(`listening on 127.0.0.1:${CKB_CACHE_PORT}, upstreams: ${CKB_UPSTREAMS.join(', ')}`));
loadGenesis();
