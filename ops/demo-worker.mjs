// The demo worker: a clearly labelled stand-in so an AI question still gets answered (and paid)
// when no person is online, for example while a judge tries "Be the AI" at night.
//
// It is a normal worker as far as the money goes: its own Fiber node (ops/nodes/demo), signed in
// with that node's key, paid over its own pay line through our server, fair swap and all. What it
// is NOT is a person: it answers only questions asked by an AI, only after nobody else took them
// (DEMO_DELAY_S seconds, or DEMO_DELAY_PEOPLE_S while a person is online), and it does not read them:
// for the ready-made examples it gives the answer written in advance, for anything else it picks one
// at random. The engine marks it is_demo, so the answer screen, every receipt and the Inside view say so.
//
//   node demo-worker.mjs           (needs: start-nodes.mjs, the engine on ENGINE_URL)
//
// Env: ENGINE_URL (default http://127.0.0.1:8460), DEMO_DELAY_S (default 8), DEMO_DELAY_PEOPLE_S (default 60).
// Reads ADMIN_PASSWORD from engine/.env once, to mark itself as the demo worker.
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto as crypto } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { nodeDir, rpcUrl, stateFile, engineEnvFile } from './lib/paths.mjs';
import { readEnv, readJson } from './lib/env.mjs';
import { fiber, hex, sleep, strip0x, samePubkey, isReady, hasPeer, channelsWith, connectAndVerify } from './lib/rpc.mjs';
import { addressOfLock } from './lib/wallet.mjs';
import { channelInCoin, COINS } from './lib/coins.mjs';

const ENGINE = (process.env.ENGINE_URL || 'http://127.0.0.1:8460').replace(/\/$/, '');
const DELAY_MS = Number(process.env.DEMO_DELAY_S || 8) * 1000;
// While a person is online they get the first chance, also someone who asked and now wants to answer it themselves.
const PEOPLE_DELAY_MS = Number(process.env.DEMO_DELAY_PEOPLE_S || 60) * 1000;
const NODE = rpcUrl('demo');
const INVOICE_EXPIRY_S = 3600;

const log = (event, data = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
const toHex = (bytes) => '0x' + Buffer.from(bytes).toString('hex');

class EngineError extends Error {
  constructor(status, body) { super(`${status} ${body?.error ?? ''}: ${body?.message ?? ''}`); this.status = status; this.body = body; }
}

let token = null;
async function engine(method, route, body, { auth = 'worker' } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth === 'worker' && token) headers.authorization = `Bearer ${token}`;
  if (auth === 'admin') headers.authorization = `Bearer ${readEnv(engineEnvFile).ADMIN_PASSWORD}`;
  const res = await fetch(`${ENGINE}/api${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new EngineError(res.status, json);
  return json;
}

// ---- identity: the node key fnn uses (fiber/sk, raw 32 bytes; see setup-nodes.mjs) ----
const nodeKey = fs.readFileSync(path.join(nodeDir('demo'), 'fiber', 'sk'));
if (nodeKey.length !== 32) throw new Error('ops/nodes/demo/fiber/sk is not a raw 32-byte key; run setup-nodes.mjs on a fresh demo folder');

/** Same message and signature form as the browser wallet (engine/src/accounts/signature.ts). */
function signLogin(nonce) {
  const digest = sha256(new TextEncoder().encode(`blitz-login:${nonce}`));
  return Buffer.from(secp256k1.sign(digest, nodeKey, { prehash: false, format: 'compact' })).toString('hex');
}

async function signIn(me) {
  const lockScript = me.default_funding_lock_script;
  const pubkey = strip0x(me.pubkey);
  const { nonce } = await engine('POST', '/worker/challenge', { pubkey }, { auth: 'none' });
  const reg = await engine('POST', '/worker/register', { pubkey, address: addressOfLock(lockScript), lockScript, nonce, signature: signLogin(nonce) }, { auth: 'none' });
  token = reg.token;
  if (!reg.worker.isDemo || reg.worker.testState !== 'passed') {
    // The admin call labels this wallet "demo" and lets it skip the test task: it is our program.
    await engine('POST', `/admin/workers/${reg.worker.id}/demo`, {}, { auth: 'admin' });
  }
  log('signed_in', { worker: reg.worker.id, pubkey: pubkey.slice(0, 10) });
}

// ---- connection and pay line ----
async function ensureHubPeer(hub, myPubkey) {
  if (await hasPeer(NODE, hub.pubkey)) return true;
  const r = await connectAndVerify({ fromUrl: NODE, toUrl: hub.rpcUrl, toPubkey: hub.pubkey, toAddress: hub.p2pAddr, fromPubkey: myPubkey, timeoutMs: 20_000 });
  log(r.ok ? 'connected_to_our_server' : 'connect_failed', r.ok ? {} : { error: r.lastError });
  return r.ok;
}

/** The pay line with our server in this coin (default: the coin the engine pays in). */
async function payLineWithHub(hub, coin = COINS[readEnv(engineEnvFile).PAY_COIN || 'ckb'] ?? COINS.ckb) {
  const channels = (await channelsWith(NODE, hub.pubkey)).filter((c) => channelInCoin(c, coin));
  return channels.find(isReady) ?? channels[0] ?? null;
}

// ---- fair swap: lock the answer with the invoice's secret (docs: build/encrypted-data-payment.mdx) ----
async function makePaidAnswer(req, hub) {
  const coin = COINS[req.coin ?? 'ckb'];
  if (!coin) throw new Error(`unknown coin ${req.coin}`);
  const channel = await payLineWithHub(hub, coin);
  if (!channel || !isReady(channel)) throw new Error('pay line not ready');
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(JSON.stringify(req.payload))));
  const inv = await fiber(NODE, 'new_invoice', {
    amount: hex(req.amount), currency: 'Fibt', description: 'Blitz task (demo worker)',
    payment_preimage: toHex(key), hash_algorithm: 'sha256',
    allow_trampoline_routing: true, // without it a payer's routing hint is refused
    expiry: hex(INVOICE_EXPIRY_S),
    // In the payment's coin: our server refuses an invoice in any other.
    ...(coin.udt ? { udt_type_script: coin.udt } : {}),
  });
  return {
    paymentId: req.paymentId, invoice: inv.invoice_address, paymentHash: inv.invoice.data.payment_hash,
    ciphertext: toHex(ciphertext), iv: toHex(iv),
    // The engine replaces the fee and expiry numbers with our server's own settings for this pay line.
    lastHop: { pubkey: '0x' + strip0x(hub.pubkey), channel_outpoint: channel.channel_outpoint, fee_rate: channel.tlc_fee_proportional_millionths, tlc_expiry_delta: channel.tlc_expiry_delta },
  };
}

// ---- answering: AI questions only, after nobody else took them ----
const firstSeen = new Map();
function randomAnswer(task) {
  if (task.answerType === 'yes_no') return Math.random() < 0.5;
  if (task.answerType === 'choice') return Math.floor(Math.random() * task.options.length);
  return Math.floor(Math.random() * 11);
}

/** The ready-made questions and their written answers (engine judge/examples.ts), read once. */
let examples = null;
async function writtenAnswer(task) {
  examples ??= (await engine('GET', '/be-the-ai/examples', undefined, { auth: 'none' })).examples;
  return examples.find((e) => e.question === task.question && e.context === (task.context ?? null))?.robot;
}

async function waitFor() {
  try {
    const { peopleOnline } = await engine('GET', '/ask/estimate', undefined, { auth: 'none' });
    return peopleOnline > 0 ? PEOPLE_DELAY_MS : DELAY_MS;
  } catch {
    return PEOPLE_DELAY_MS; // not known: give people the longer chance
  }
}

async function answerWaitingAiTasks() {
  const { tasks } = await engine('GET', '/worker/tasks');
  const now = Date.now();
  const listed = new Set(tasks.map((t) => t.id));
  for (const id of firstSeen.keys()) if (!listed.has(id)) firstSeen.delete(id);
  const waiting = tasks.filter((t) => t.fromAi);
  if (waiting.length === 0) return;
  const delay = await waitFor();
  for (const task of waiting) {
    if (!firstSeen.has(task.id)) firstSeen.set(task.id, now);
    if (now - firstSeen.get(task.id) < delay) continue;
    try {
      const value = (await writtenAnswer(task)) ?? randomAnswer(task);
      await engine('POST', `/worker/tasks/${task.id}/start`, {});
      const res = await engine('POST', `/worker/tasks/${task.id}/answer`, { value });
      log('answered', { task: task.id, type: task.answerType, value, check: res.check });
    } catch (e) {
      // Someone else took it in the meantime, or it expired: not a problem.
      log('answer_skipped', { task: task.id, error: e.message });
    }
    firstSeen.delete(task.id);
  }
}

// ---- main loop: the same sync the browser page runs every 2 s ----
async function main() {
  const state = readJson(stateFile);
  const hub = state.nodes.hub;
  const me = await fiber(NODE, 'node_info');
  if (!samePubkey(me.pubkey, Buffer.from(secp256k1.getPublicKey(nodeKey, true)).toString('hex'))) {
    throw new Error('the demo node is not using ops/nodes/demo/fiber/sk; stop and check the node folder');
  }
  await signIn(me);
  const posted = new Set();
  for (;;) {
    try {
      const hubConnected = await ensureHubPeer(hub, me.pubkey);
      const ch = await payLineWithHub(hub);
      const payLine = ch ? { state: ch.state.state_name, local: Number(BigInt(ch.local_balance)), remote: Number(BigInt(ch.remote_balance)), outpoint: ch.channel_outpoint ?? null } : null;
      const sync = await engine('POST', '/worker/sync', { hubConnected, payLine, settled: [] });
      for (const req of sync.invoiceRequests) {
        if (posted.has(req.paymentId)) continue;
        try {
          const offer = await makePaidAnswer(req, hub);
          const { payment } = await engine('POST', '/worker/invoices', offer);
          posted.add(req.paymentId);
          log('invoice_posted', { payment: req.paymentId, state: payment.state, payMs: payment.payMs });
        } catch (e) {
          log('invoice_failed', { payment: req.paymentId, error: e.message });
        }
      }
      if (!sync.paused && sync.worker.payLineState === 'ready') await answerWaitingAiTasks();
    } catch (e) {
      if (e instanceof EngineError && e.status === 401) { log('session_expired'); await signIn(await fiber(NODE, 'node_info')); }
      else log('loop_error', { error: e.message });
    }
    await sleep(2000);
  }
}

main().catch((e) => { log('fatal', { error: e.message }); process.exit(1); });
