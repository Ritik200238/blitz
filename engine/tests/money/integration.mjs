// Integration test of the "money" part on REAL testnet nodes (practice money).
//
//   cd engine && npx tsx tests/money/integration.mjs            everything (skips onboarding steps already done)
//   cd engine && npx tsx tests/money/integration.mjs --stop     stop the fake worker node this script started
//
// What it proves, through the engine's own code (routes, ticker, flows), not through copies of it:
//   1. starting coins: two workers pass "at the same moment" -> ONE transaction pays both; a third passes while
//      that transaction is still unconfirmed -> a second transaction spends the first one's change; all confirm
//   2. same browser twice -> the second wallet gets no coins
//   3. the hub opens the pay line, it becomes ready, and pay that was queued is released
//   4. 20 payments in a row, each: invoice from the worker's node (secret = AES key) -> checked -> paid by the hub
//      -> proof and unlock checked. Pay time of each one.
//   5. real-node versions of the refusals: wrong amount, wrong wallet, wrong hash, wrong lock type, swapped answer,
//      wallet not connected, an engine that died mid-payment, an invoice that ran out
//
// The worker here is a native Fiber node (ops/nodes/fakeworker, RPC 8457, P2P 8458) that this script creates.
// Its key is random, written once inside that git-ignored folder and never printed.
// The engine runs inside this process on PORT 8462 with its own database (data/money-dev.sqlite).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.env.PORT = '8462';
process.env.DB_PATH = './data/money-dev.sqlite';
process.env.TICKER = '0'; // started by hand below, so the script controls when

const here = path.dirname(fileURLToPath(import.meta.url));
const engineDir = path.resolve(here, '..', '..');
const opsDir = path.resolve(engineDir, '..', 'ops');
const fwDir = path.join(opsDir, 'nodes', 'fakeworker');
const FW_RPC = 'http://127.0.0.1:8457';
const FW_P2P_PORT = 8458;
const ENGINE = 'http://127.0.0.1:8462';
if (path.resolve(process.cwd()) !== engineDir) {
  console.error(`run this from ${engineDir} (the engine reads ./.env and ./data from there)`);
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const stamp = () => `[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s]`;
const say = (...a) => console.log(stamp(), ...a);
const head = (t) => console.log(`\n=== ${t} ===`);
const results = { checks: [] };
function check(name, ok, detail = '') {
  results.checks.push({ name, ok: Boolean(ok), detail });
  say(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return Boolean(ok);
}

// ------------------------------------------------------------------------------------------
// The fake worker node
// ------------------------------------------------------------------------------------------
const pidFile = path.join(fwDir, 'fnn.pid');
const fnnExe = path.join(opsDir, 'bin', process.platform === 'win32' ? 'fnn.exe' : 'fnn');

function procPath(pid) {
  if (process.platform !== 'win32') {
    try { return fs.readlinkSync(`/proc/${pid}/exe`); } catch { return null; }
  }
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).Path`], { encoding: 'utf8', windowsHide: true });
  return (r.stdout ?? '').trim() || null;
}
/** The PID we wrote down, but only if that process is still our fnn. */
function ownPid() {
  if (!fs.existsSync(pidFile)) return null;
  const pid = Number(JSON.parse(fs.readFileSync(pidFile, 'utf8')).pid);
  const exe = procPath(pid);
  return exe && path.resolve(exe).toLowerCase() === path.resolve(fnnExe).toLowerCase() ? pid : null;
}

if (process.argv.includes('--stop')) {
  const pid = ownPid();
  if (!pid) console.log('fake worker node: not running (nothing stopped)');
  else { process.kill(pid); fs.rmSync(pidFile, { force: true }); console.log(`fake worker node: stopped PID ${pid}`); }
  process.exit(0);
}

const rawRpc = async (url, method, params) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params === undefined ? [] : [params] }) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error).slice(0, 500)}`);
  return body.result;
};
const fw = (method, params) => rawRpc(FW_RPC, method, params);
const fwAnswers = async () => { try { await fw('node_info'); return true; } catch { return false; } };

const idFile = path.join(fwDir, 'identity.json');
const portBusy = (port) => new Promise((resolve) => {
  const s = net.connect({ port, host: '127.0.0.1' });
  const done = (v) => { s.destroy(); resolve(v); };
  s.setTimeout(1500, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false));
});

async function ensureFakeWorker() {
  const mine = ownPid();
  if (mine && (await fwAnswers())) {
    // Ours only if it is the process we started AND it still has the wallet id we wrote down.
    const known = fs.existsSync(idFile) ? JSON.parse(fs.readFileSync(idFile, 'utf8')).pubkey : null;
    const pubkey = (await fw('node_info')).pubkey;
    if (known && known !== pubkey) throw new Error('the node on 8457 is not the fake worker this script made. Not touching it.');
    say(`fake worker node already running (PID ${mine})`);
    return;
  }
  // Something on our ports that we did not start (another part's test node uses 8457/8458 too): never adopt it.
  for (const port of [8457, FW_P2P_PORT]) {
    if (await portBusy(port)) throw new Error(`port ${port} is used by a program this script did not start. Wait until it is gone, then run again.`);
  }
  if (!fs.existsSync(fnnExe)) throw new Error(`no fnn program at ${fnnExe}`);
  fs.mkdirSync(path.join(fwDir, 'ckb'), { recursive: true });

  // Same config style as the other nodes (ops/setup-nodes.mjs): the official v0.10.1 testnet file, only the ports changed.
  const configFile = path.join(fwDir, 'config.yml');
  if (!fs.existsSync(configFile)) {
    let yml = fs.readFileSync(path.join(opsDir, 'config', 'testnet-v0.10.1.yml'), 'utf8').replace(/\r\n/g, '\n');
    const swap = (from, to) => { if (!yml.includes(from)) throw new Error(`config template changed: ${from}`); yml = yml.replace(from, to); };
    swap('listening_addr: "/ip4/0.0.0.0/tcp/8228"', `listening_addr: "/ip4/127.0.0.1/tcp/${FW_P2P_PORT}"`);
    swap('listening_addr: "127.0.0.1:8227"', 'listening_addr: "127.0.0.1:8457"');
    fs.writeFileSync(configFile, '# Blitz fake worker node (integration tests of the money part). Official fnn v0.10.1 testnet config, ports changed.\n' + yml, { flag: 'wx' });
  }
  const keyFile = path.join(fwDir, 'ckb', 'key');
  if (!fs.existsSync(keyFile) && !fs.existsSync(path.join(fwDir, 'fiber'))) {
    const order = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
    let hex;
    do { hex = crypto.randomBytes(32).toString('hex'); } while (BigInt('0x' + hex) === 0n || BigInt('0x' + hex) >= order);
    fs.writeFileSync(keyFile, hex + '\n', { mode: 0o600, flag: 'wx' });
  }
  // The node encrypts its key with this password on first start. It lives only in this git-ignored folder.
  const passFile = path.join(fwDir, 'node-password');
  if (!fs.existsSync(passFile)) fs.writeFileSync(passFile, crypto.randomBytes(32).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' });
  const password = fs.readFileSync(passFile, 'utf8').trim();

  const out = fs.openSync(path.join(fwDir, 'node.log'), 'a');
  const child = spawn(fnnExe, ['-c', 'config.yml', '-d', '.'], { cwd: fwDir, env: { ...process.env, FIBER_SECRET_KEY_PASSWORD: password, RUST_LOG: 'info' }, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
  fs.closeSync(out);
  fs.writeFileSync(pidFile, JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString(), what: 'fnn fakeworker' }));
  say(`fake worker node started, PID ${child.pid}`);
  for (let i = 0; i < 120 && !(await fwAnswers()); i++) await sleep(1000);
  if (!(await fwAnswers())) throw new Error(`fake worker node does not answer; see ${path.join(fwDir, 'node.log')}`);
  if (ownPid() !== child.pid) throw new Error('the fake worker node stopped right after starting');
  const pubkey = (await fw('node_info')).pubkey;
  if (!fs.existsSync(idFile)) fs.writeFileSync(idFile, JSON.stringify({ pubkey }));
  else if (JSON.parse(fs.readFileSync(idFile, 'utf8')).pubkey !== pubkey) throw new Error('the node that answers on 8457 is not the fake worker (different wallet id)');
}

// ------------------------------------------------------------------------------------------
// Start
// ------------------------------------------------------------------------------------------
head('0. Nodes and engine');
await ensureFakeWorker();
const fwInfo = await fw('node_info');
const fwPubkey = fwInfo.pubkey.replace(/^0x/, '').toLowerCase();
say(`fake worker: fnn ${fwInfo.version}, wallet id ${fwPubkey.slice(0, 12)}…, auto-accept min ${Number(BigInt(fwInfo.open_channel_auto_accept_min_ckb_funding_amount)) / 1e8} CKB, adds ${Number(BigInt(fwInfo.auto_accept_channel_ckb_funding_amount)) / 1e8} CKB`);

const state = JSON.parse(fs.readFileSync(path.join(opsDir, 'nodes', 'state.json'), 'utf8'));
const hubP2p = state.nodes.hub.p2pAddr;

// Engine modules (the real ones). Imported only now, after the env vars above are set.
const { config } = await import('../../src/config.ts');
const { getDb } = await import('../../src/db.ts');
const { sha256Hex, newId, newToken, isChannelReady } = await import('../../src/util.ts');
const { getHub, makeHub } = await import('../../src/fiber/hub.ts');
const { makeRpc } = await import('../../src/fiber/rpc.ts');
const { getFunder } = await import('../../src/fiber/funding.ts');
const { lockAnswer, proofMatches, checkSwap } = await import('../../src/fiber/swap.ts');
const { verifyHubPeers } = await import('../../src/fiber/peers.ts');
const { startTicker, stopTicker } = await import('../../src/ticker.ts');
const { PAY } = await import('../../src/coin.ts');
const PRICE_BY_TYPE = PAY.prices;
const { serve } = await import('@hono/node-server');
const { ccc } = await import('@ckb-ccc/core');

if (config.PORT !== 8462 || !config.DB_PATH.includes('money-dev')) throw new Error('refusing to run: not on the test port and test database');
const db = getDb();
const hub = getHub();
const wallet = makeHub(makeRpc(FW_RPC)); // the fake worker's node, through the same typed client
const funder = getFunder();
const ckb = makeRpc(config.CKB_RPC_URL, { timeoutMs: 30_000 });
const hubInfo = await hub.nodeInfo();
const hubKey = hubInfo.pubkey.replace(/^0x/, '').toLowerCase();
say(`hub: fnn ${hubInfo.version}, wallet id ${hubKey.slice(0, 12)}…  | engine settings: ${config.START_COINS_CKB} CKB start coins, ${config.WORKER_CHANNEL_CKB} CKB pay line`);
const fundingWallet = await funder.wallet();
say(`funding wallet: …${fundingWallet.address.slice(-10)}  balance ${(fundingWallet.shannons / 1e8).toFixed(2)} CKB`);

// The HTTP app. The real one if every part's routes load; otherwise only the money routes, mounted the same way.
let app;
let appKind = 'full engine app (buildApp)';
try {
  app = (await import('../../src/app.ts')).buildApp();
} catch (e) {
  appKind = `money routes only (the full app did not load: ${String(e.message).slice(0, 120)})`;
  const { Hono } = await import('hono');
  const { HTTPException } = await import('hono/http-exception');
  const { moneyRoutes } = await import('../../src/routes/money.ts');
  app = new Hono().basePath('/api');
  app.route('/worker', moneyRoutes);
  app.onError((err, c) => (err instanceof HTTPException ? err.getResponse() : c.json({ error: 'server_error', message: String(err) }, 500)));
}
const server = serve({ fetch: app.fetch, port: config.PORT, hostname: '127.0.0.1' });
await sleep(300);
say(`engine listening on ${ENGINE}: ${appKind}`);

const api = async (route, token, body) => {
  const t = performance.now();
  const res = await fetch(`${ENGINE}/api/worker/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json(), ms: Math.round(performance.now() - t) };
};

// ---- what the "accounts" part would write ----
const lockOf = (s) => ({ code_hash: s.code_hash, hash_type: s.hash_type, args: s.args });
const addressOf = (s) => ccc.Address.fromScript(ccc.Script.from({ codeHash: s.code_hash, hashType: s.hash_type, args: s.args }), new ccc.ClientPublicTestnet({ url: config.CKB_RPC_URL })).toString();
function addWorker({ pubkey, lock, device, token }) {
  const id = newId('w');
  db.prepare(`INSERT INTO workers (id, pubkey, address, lock_script, device_id, session_hash, test_state, test_attempts, created_at)
              VALUES (?, ?, ?, ?, ?, ?, 'passed', 1, ?)`).run(id, pubkey, addressOf(lock), JSON.stringify(lockOf(lock)), device, sha256Hex(token ?? newToken()), Date.now());
  return id;
}
const workerRow = (id) => db.prepare('SELECT * FROM workers WHERE id = ?').get(id);
const VALUES = { yes_no: true, choice: 2, number: 42 };
function addPassedAnswer(workerId, type, { payer = 'server', state: st = 'awaiting_invoice', value = VALUES[type] } = {}) {
  const taskId = newId('t'), answerId = newId('a'), paymentId = newId('p');
  const at = Date.now();
  db.prepare(`INSERT INTO tasks (id, kind, question, answer_type, options, price, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'answered', ?)`)
    .run(taskId, payer === 'ai' ? 'ai' : 'platform', `integration test question (${type})`, type, type === 'choice' ? JSON.stringify(['a', 'b', 'c']) : null, PRICE_BY_TYPE[type], at);
  db.prepare(`INSERT INTO answers (id, task_id, worker_id, value, check_state, started_at, submitted_at, duration_ms) VALUES (?, ?, ?, ?, 'passed', ?, ?, 4000)`)
    .run(answerId, taskId, workerId, JSON.stringify(value), at - 4000, at);
  db.prepare(`INSERT INTO payments (id, answer_id, worker_id, task_id, payer, amount, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(paymentId, answerId, workerId, taskId, payer, PRICE_BY_TYPE[type], st, at);
  return paymentId;
}
const paymentRow = (id) => db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
const eventsOf = (paymentId, type) => db.prepare('SELECT * FROM events WHERE payment_id = ? AND type = ?').all(paymentId, type);

// ---- what the worker's wallet does ----
const hubChannelOnWallet = async () => (await wallet.listChannels({ pubkey: hubKey })).find((c) => isChannelReady(c.state.state_name));
async function makeOffer(request, { amount = request.amount, payload = request.payload, hashAlgorithm = 'sha256', expirySeconds = 3600, from = wallet } = {}) {
  const locked = lockAnswer(payload); // fresh 32-byte secret + AES-256-GCM, exactly what the browser wallet does
  const params = { amount, currency: 'Fibt', description: 'blitz task', payment_preimage: locked.preimage, allow_trampoline_routing: true, expirySeconds };
  if (hashAlgorithm) params.hash_algorithm = hashAlgorithm;
  const inv = await from.newInvoice(params);
  const ch = await hubChannelOnWallet();
  return {
    secret: locked.preimage, // stays in this function's caller; never sent to the engine
    req: {
      paymentId: request.paymentId, invoice: inv.invoice_address, paymentHash: inv.invoice.data.payment_hash, ciphertext: locked.ciphertext, iv: locked.iv,
      lastHop: { pubkey: `0x${hubKey}`, channel_outpoint: ch.channel_outpoint, fee_rate: ch.tlc_fee_proportional_millionths, tlc_expiry_delta: ch.tlc_expiry_delta },
    },
  };
}

// ------------------------------------------------------------------------------------------
// Worker rows (resumable: a second run reuses the worker whose pay line already exists)
// ------------------------------------------------------------------------------------------
const token = newToken();
let w1 = db.prepare('SELECT id FROM workers WHERE pubkey = ?').get(fwPubkey)?.id;
const fresh = !w1;
if (fresh) w1 = addWorker({ pubkey: fwPubkey, lock: fwInfo.default_funding_lock_script, device: `dev-${crypto.randomBytes(4).toString('hex')}`, token });
else db.prepare('UPDATE workers SET session_hash = ? WHERE id = ?').run(sha256Hex(token), w1);

let syncOn = true;
let hubConnectedFlag = true;
const syncLoop = (async () => { while (syncOn) { await api('sync', token, { hubConnected: hubConnectedFlag, payLine: null, settled: [] }).catch(() => null); await sleep(2000); } })();

try {
  // ----------------------------------------------------------------------------------------
  head('1. Starting coins: two workers at once, then a third while the first transaction is unconfirmed');
  // ----------------------------------------------------------------------------------------
  if (workerRow(w1).coins_state === 'confirmed') {
    say(`skipped: worker already has its coins (tx ${workerRow(w1).coins_tx})`);
  } else {
    // Workers 2, 3 and the "same browser" worker have no node. Their coins go to the hub's own address, so nothing is lost.
    const fakePub = () => '02' + crypto.randomBytes(32).toString('hex');
    const w2 = addWorker({ pubkey: fakePub(), lock: hubInfo.default_funding_lock_script, device: `dev-${crypto.randomBytes(4).toString('hex')}` });
    const wSameBrowser = addWorker({ pubkey: fakePub(), lock: hubInfo.default_funding_lock_script, device: workerRow(w1).device_id });
    const before = { fw: Number(BigInt((await ckb('get_cells_capacity', [{ script: fwInfo.default_funding_lock_script, script_type: 'lock' }]))?.capacity ?? '0x0')) / 1e8 };
    say(`worker 1 (fake worker node) on-chain before: ${before.fw} CKB. Workers 1 and 2 passed the test at the same moment; starting the ticker.`);
    const tStart = Date.now();
    startTicker();

    const seen = {};
    const watch = (label, id) => { const r = workerRow(id); const s = `${r.coins_state}${r.coins_denied_reason ? `:${r.coins_denied_reason}` : ''}`; if (seen[id] !== s) { seen[id] = s; say(`  ${label}: coins ${s}${r.coins_tx ? ` tx ${r.coins_tx}` : ''}`); } return r; };
    let w3 = null; let tx1StateWhenThirdSent = null; let tSent1 = null; let tSent2 = null;
    for (;;) {
      const a = watch('worker 1', w1), b = watch('worker 2', w2); watch('same-browser worker', wSameBrowser);
      if (!tSent1 && a.coins_state === 'sent' && b.coins_state === 'sent') {
        tSent1 = Date.now();
        // A third worker passes NOW, while transaction 1 has not confirmed.
        w3 = addWorker({ pubkey: fakePub(), lock: hubInfo.default_funding_lock_script, device: `dev-${crypto.randomBytes(4).toString('hex')}` });
        say('  worker 3 passed the test while transaction 1 is still unconfirmed');
      }
      if (w3) {
        const c = watch('worker 3', w3);
        if (!tSent2 && c.coins_state === 'sent') { tSent2 = Date.now(); tx1StateWhenThirdSent = (await funder.status(a.coins_tx)).state; say(`  at that moment the chain reports transaction 1 as: ${tx1StateWhenThirdSent}`); }
        if (a.coins_state === 'confirmed' && b.coins_state === 'confirmed' && c.coins_state === 'confirmed') break;
        if ([a, b, c].some((r) => r.coins_state === 'failed')) break;
      }
      if (Date.now() - tStart > 8 * 60_000) break;
      await sleep(400);
    }
    const a = workerRow(w1), b = workerRow(w2), c = w3 ? workerRow(w3) : null, d = workerRow(wSameBrowser);
    const ev = (id, type) => db.prepare('SELECT at FROM events WHERE worker_id = ? AND type = ? ORDER BY id DESC LIMIT 1').get(id, type)?.at;
    check('two workers at once are paid by ONE transaction', a.coins_tx && a.coins_tx === b.coins_tx, `tx ${a.coins_tx}`);
    check('worker 1 and 2: coins confirmed', a.coins_state === 'confirmed' && b.coins_state === 'confirmed', `sent after ${((tSent1 - tStart) / 1000).toFixed(1)} s, confirmed ${((ev(w1, 'coins.confirmed') - tSent1) / 1000).toFixed(0)} s after sending`);
    check('worker 3 was paid by a second transaction before the first confirmed', c && c.coins_tx && c.coins_tx !== a.coins_tx && tx1StateWhenThirdSent !== 'committed', `tx ${c?.coins_tx}, sent ${tSent2 ? ((tSent2 - tSent1) / 1000).toFixed(1) : '?'} s after tx 1, tx 1 was "${tx1StateWhenThirdSent}"`);
    check('worker 3: coins confirmed', c?.coins_state === 'confirmed', c ? `confirmed ${((ev(w3, 'coins.confirmed') - tSent2) / 1000).toFixed(0)} s after sending` : '');
    check('second wallet in the same browser gets no coins', d.coins_state === 'denied' && d.coins_denied_reason === 'device');

    // Look at the two transactions on-chain.
    const tx1 = (await ckb('get_transaction', [a.coins_tx])).transaction;
    const tx2 = c?.coins_tx ? (await ckb('get_transaction', [c.coins_tx])).transaction : null;
    const want = BigInt(Math.round(config.START_COINS_CKB * 1e8));
    const paid1 = tx1.outputs.filter((o) => BigInt(o.capacity) === want);
    check('transaction 1 has one 163 CKB output per worker', paid1.length === 2 && paid1.some((o) => o.lock.args === fwInfo.default_funding_lock_script.args) && paid1.some((o) => o.lock.args === hubInfo.default_funding_lock_script.args), `${tx1.outputs.length} outputs: ${tx1.outputs.map((o) => Number(BigInt(o.capacity)) / 1e8).join(', ')} CKB`);
    if (tx2) check('transaction 2 spends the change of transaction 1 (chained, no shared input)', tx2.inputs.some((i) => i.previous_output.tx_hash === a.coins_tx) && !tx2.inputs.some((i) => tx1.inputs.some((j) => j.previous_output.tx_hash === i.previous_output.tx_hash && j.previous_output.index === i.previous_output.index)), `tx 2 inputs: ${tx2.inputs.map((i) => `${i.previous_output.tx_hash.slice(0, 12)}…#${Number(i.previous_output.index)}`).join(', ')}`);
    const after = Number(BigInt((await ckb('get_cells_capacity', [{ script: fwInfo.default_funding_lock_script, script_type: 'lock' }]))?.capacity ?? '0x0')) / 1e8;
    check('worker 1 has its 163 CKB on-chain', after - before.fw === config.START_COINS_CKB, `${before.fw} -> ${after} CKB`);
    results.coins = { tx1: a.coins_tx, tx2: c?.coins_tx ?? null };
  }
  startTicker(); // no-op when it is already running

  // ----------------------------------------------------------------------------------------
  head('2. Pay line: the hub opens it, it becomes ready, queued pay is released');
  // ----------------------------------------------------------------------------------------
  const connectWalletToHub = async () => {
    await wallet.connectPeer({ address: hubP2p });
    for (let i = 0; i < 40; i++) {
      const [mine, theirs] = await Promise.all([wallet.listPeers(), hub.listPeers()]);
      if (mine.some((p) => p.pubkey.replace(/^0x/, '') === hubKey) && theirs.some((p) => p.pubkey.replace(/^0x/, '') === fwPubkey)) return true;
      await sleep(250);
    }
    return false;
  };
  check('fake worker wallet is connected to the hub (both peer lists)', await connectWalletToHub());

  let queuedPayment = null;
  if (workerRow(w1).channel_state === 'ready') {
    say(`skipped opening: pay line already ready (${workerRow(w1).channel_outpoint})`);
  } else {
    queuedPayment = addPassedAnswer(w1, 'yes_no', { state: 'awaiting_channel' });
    say('one passed answer is queued (awaiting_channel) while the pay line opens');
    const tOpen = Date.now();
    let lastEngine = '', lastHub = '', lastWallet = '';
    for (;;) {
      const r = workerRow(w1);
      const e = `${r.channel_state}${r.channel_error ? ` (${r.channel_error.slice(0, 120)})` : ''} attempts=${r.channel_attempts}`;
      if (e !== lastEngine) { lastEngine = e; say(`  engine: pay line ${e}`); }
      const h = (await hub.listChannels({ pubkey: fwPubkey })).map((c) => c.state.state_name).join(',') || 'none';
      if (h !== lastHub) { lastHub = h; say(`  hub sees: ${h}`); }
      const wv = (await wallet.listChannels({ pubkey: hubKey })).map((c) => c.state.state_name).join(',') || 'none';
      if (wv !== lastWallet) { lastWallet = wv; say(`  worker's wallet sees: ${wv}`); }
      if (r.channel_state === 'ready') break;
      if (Date.now() - tOpen > 10 * 60_000) break;
      await sleep(500);
    }
    const r = workerRow(w1);
    const opening = db.prepare("SELECT at, data FROM events WHERE worker_id = ? AND type = 'payline.opening' ORDER BY id DESC LIMIT 1").get(w1);
    check('pay line ready', r.channel_state === 'ready' && r.channel_id && r.channel_outpoint, r.channel_ready_at ? `ready ${((r.channel_ready_at - r.channel_opened_at) / 1000).toFixed(0)} s after open_channel, ${r.channel_attempts} open attempt(s), funding tx ${r.channel_outpoint?.slice(0, 66)}` : '');
    check('queued payment was released when the pay line became ready', paymentRow(queuedPayment).state === 'awaiting_invoice');
    results.payLine = { outpoint: r.channel_outpoint, readySeconds: r.channel_ready_at ? Math.round((r.channel_ready_at - r.channel_opened_at) / 1000) : null, attempts: r.channel_attempts, openingEvent: opening?.data };
  }
  const chHub0 = (await hub.listChannels({ pubkey: fwPubkey })).find((c) => isChannelReady(c.state.state_name));
  const chW0 = await hubChannelOnWallet();
  say(`pay line balances: hub side ${Number(BigInt(chHub0.local_balance)) / 1e8} CKB can be paid out, worker side ${Number(BigInt(chW0.local_balance)) / 1e8} CKB`);
  results.balancesBefore = { hubLocal: Number(BigInt(chHub0.local_balance)) / 1e8, workerLocal: Number(BigInt(chW0.local_balance)) / 1e8 };

  // ----------------------------------------------------------------------------------------
  head('3. 20 payments in a row');
  // ----------------------------------------------------------------------------------------
  const types = ['yes_no', 'choice', 'number'];
  const rows = [];
  const N = 20;
  for (let i = 0; i < N; i++) {
    const type = types[i % 3];
    const pid = i === 0 && queuedPayment ? queuedPayment : addPassedAnswer(w1, type);
    const sync = await api('sync', token, { hubConnected: true, payLine: null, settled: [] });
    const request = sync.body.invoiceRequests?.find((r) => r.paymentId === pid);
    if (!request) { rows.push({ i: i + 1, error: `no invoice request in sync (${sync.status})` }); continue; }
    const tInv = performance.now();
    const offer = await makeOffer(request);
    const invoiceMs = Math.round(performance.now() - tInv);
    const res = await api('invoices', token, offer.req);
    const p = paymentRow(pid);
    const view = res.body.payment;
    const proofOk = p.preimage ? proofMatches(p.preimage, p.payment_hash) : false;
    const swapProblem = p.preimage ? checkSwap({ preimage: p.preimage, paymentHash: p.payment_hash, iv: p.iv, ciphertext: p.ciphertext }, request.payload) : 'no_proof';
    rows.push({ i: i + 1, type, ckb: request.amount / 1e8, http: res.status, state: view?.state ?? res.body.error, payMs: view?.payMs ?? null, httpMs: res.ms, invoiceMs, feeShannons: view?.fee ?? null,
      proofOk, secretIsWalletsSecret: p.preimage === offer.secret, unlockOk: swapProblem === null, flags: eventsOf(pid, 'payment.flag').length, hash: p.payment_hash });
    const r = rows[rows.length - 1];
    say(`  #${String(r.i).padStart(2)} ${r.type.padEnd(6)} ${r.ckb} CKB -> ${r.state}  pay ${r.payMs} ms  (whole request ${r.httpMs} ms, wallet made the invoice in ${r.invoiceMs} ms)  fee ${r.feeShannons}  proof ${r.proofOk ? 'ok' : 'BAD'}  unlock ${r.unlockOk ? 'ok' : 'BAD'}`);
  }
  const paid = rows.filter((r) => r.state === 'paid');
  const payTimes = paid.map((r) => r.payMs).sort((x, y) => x - y);
  const httpTimes = paid.map((r) => r.httpMs).sort((x, y) => x - y);
  const med = (a) => (a.length ? a[Math.floor(a.length / 2)] : null);
  check(`${N} of ${N} paid`, paid.length === N, `${paid.length} paid`);
  check('every payment settled in under 1 s (pay start -> settled)', paid.length === N && payTimes.every((t) => t < 1000), `min ${payTimes[0]} / median ${med(payTimes)} / max ${payTimes[payTimes.length - 1]} ms`);
  check('every invoice request answered in under 1 s (what the page waits for)', paid.length === N && httpTimes.every((t) => t < 1000), `min ${httpTimes[0]} / median ${med(httpTimes)} / max ${httpTimes[httpTimes.length - 1]} ms`);
  check('every proof matches: sha256(secret) == payment hash, and it is the secret the wallet made', paid.every((r) => r.proofOk && r.secretIsWalletsSecret));
  check('every locked answer unlocks to exactly the checked answer, no fraud flags', paid.every((r) => r.unlockOk && r.flags === 0));
  results.payments = { payMs: paid.map((r) => r.payMs), httpMs: paid.map((r) => r.httpMs), fees: paid.map((r) => r.feeShannons), hashes: paid.map((r) => r.hash) };
  const chW1 = await hubChannelOnWallet();
  const earned = (Number(BigInt(chW1.local_balance)) - Number(BigInt(chW0.local_balance))) / 1e8;
  const expected = paid.reduce((s, r) => s + r.ckb, 0);
  check("the worker's wallet balance grew by exactly what was paid", Math.abs(earned - expected) < 1e-9, `+${earned} CKB, expected +${expected}`);

  // ----------------------------------------------------------------------------------------
  head('4. Refusals and recovery, against the real hub');
  // ----------------------------------------------------------------------------------------
  const requestFor = async (pid) => (await api('sync', token, { hubConnected: true, payLine: null, settled: [] })).body.invoiceRequests.find((r) => r.paymentId === pid);
  const expectRefusal = async (name, pid, offerReq, status, error) => {
    const res = await api('invoices', token, offerReq);
    const p = paymentRow(pid);
    check(name, res.status === status && res.body.error === error && p.state === 'awaiting_invoice' && p.attempts === 0, `HTTP ${res.status} ${res.body.error}; payment still ${p.state}`);
  };
  {
    const pid = addPassedAnswer(w1, 'yes_no');
    const request = await requestFor(pid);
    await expectRefusal('wrong amount is refused', pid, (await makeOffer(request, { amount: request.amount + 1 })).req, 422, 'invoice_amount');
    await expectRefusal('invoice from another wallet is refused', pid, (await makeOffer(request, { from: hub })).req, 422, 'invoice_payee');
    const good = await makeOffer(request);
    await expectRefusal('hash that does not match the invoice is refused', pid, { ...good.req, paymentHash: '0x' + crypto.randomBytes(32).toString('hex') }, 422, 'invoice_hash');
    await expectRefusal('invoice not locked with sha256 is refused', pid, (await makeOffer(request, { hashAlgorithm: null })).req, 422, 'invoice_algorithm');
    await expectRefusal('pay line hint for a different pay line is refused', pid, { ...good.req, lastHop: { ...good.req.lastHop, channel_outpoint: '0x' + crypto.randomBytes(36).toString('hex') } }, 422, 'bad_last_hop');
    const short = await makeOffer(request, { expirySeconds: 5 });
    await expectRefusal('invoice about to run out is refused', pid, short.req, 422, 'invoice_expired');

    // Swapped answer: the invoice is right, but the locked data is a different answer. It is paid, and flagged.
    const swapped = await makeOffer(request, { payload: { ...request.payload, value: !request.payload.value } });
    const res = await api('invoices', token, swapped.req);
    const flags = eventsOf(pid, 'payment.flag');
    check('a locked answer that differs from the checked answer is paid and flagged', res.body.payment?.state === 'paid' && flags.length === 1 && JSON.parse(flags[0].data).problem === 'wrong_answer', `state ${res.body.payment?.state}, flag ${flags[0]?.data}`);
    const secrets = db.prepare('SELECT preimage FROM payments WHERE preimage IS NOT NULL').all().map((r) => r.preimage.replace(/^0x/, ''));
    const eventText = db.prepare('SELECT data FROM events WHERE data IS NOT NULL').all().map((e) => e.data.toLowerCase()).join('\n');
    check('no event holds a payment secret', secrets.length > 0 && !secrets.some((s) => eventText.includes(s)), `${secrets.length} secrets checked against the events table`);
  }
  {
    // The worker's wallet is not connected to the hub.
    const pid = addPassedAnswer(w1, 'choice');
    const request = await requestFor(pid);
    await rawRpc(FW_RPC, 'disconnect_peer', { pubkey: hubKey });
    for (let i = 0; i < 40 && (await hub.listPeers()).some((p) => p.pubkey.replace(/^0x/, '') === fwPubkey); i++) await sleep(250);
    hubConnectedFlag = false;
    await expectRefusal('no payment is started while the wallet is not connected', pid, (await makeOffer(request)).req, 503, 'wallet_not_connected');
    // Can the hub find a private worker again by itself (connect_peer with only the wallet id)?
    let byPubkey;
    try { await hub.connectPeer({ pubkey: fwPubkey }); await sleep(1500); byPubkey = (await hub.listPeers()).some((p) => p.pubkey.replace(/^0x/, '') === fwPubkey) ? 'connected' : 'call accepted, but not connected'; }
    catch (e) { byPubkey = `refused: ${String(e.message).slice(0, 160)}`; }
    say(`  hub.connect_peer({pubkey}) for the offline worker -> ${byPubkey}`);
    results.connectByPubkey = byPubkey;
    const peerCheck = await verifyHubPeers();
    say(`  start-up peer check: ${peerCheck.channels} pay lines, ${peerCheck.connected} connected, reconnected ${peerCheck.reconnected.length}, offline ${peerCheck.offline.length}`);
    results.peerCheck = { channels: peerCheck.channels, connected: peerCheck.connected, reconnected: peerCheck.reconnected.length, offline: peerCheck.offline.length };
    check('wallet reconnects to the hub', await connectWalletToHub());
    hubConnectedFlag = true;
    await sleep(2000); // let the two nodes finish their hello before paying
    const res = await api('invoices', token, (await makeOffer(await requestFor(pid))).req);
    check('after reconnecting, the same payment is paid', res.body.payment?.state === 'paid', `pay ${res.body.payment?.payMs} ms`);
  }
  {
    // The engine "died" after writing 'paying' and before telling the hub. The ticker must find out and pay.
    const pid = addPassedAnswer(w1, 'number');
    const offer = await makeOffer(await requestFor(pid));
    db.prepare("UPDATE payments SET state = 'paying', invoice = ?, payment_hash = ?, ciphertext = ?, iv = ?, last_hop = ?, invoiced_at = ?, pay_started_at = ?, attempts = 1 WHERE id = ?")
      .run(offer.req.invoice, offer.req.paymentHash, offer.req.ciphertext, offer.req.iv, JSON.stringify(offer.req.lastHop), Date.now() - 7000, Date.now() - 6000, pid);
    for (let i = 0; i < 40 && paymentRow(pid).state === 'paying'; i++) await sleep(250);
    const p = paymentRow(pid);
    check('a payment left in "paying" by a dead engine is finished by the ticker', p.state === 'paid' && proofMatches(p.preimage, p.payment_hash) && eventsOf(pid, 'payment.resent').length === 1, `state ${p.state}`);
  }
  {
    // AI-paid: stored, not paid by us. Then it runs out and the wallet is asked again. Then the wallet's backstop.
    const pid = addPassedAnswer(w1, 'yes_no', { payer: 'ai' });
    const offer = await makeOffer(await requestFor(pid), { expirySeconds: 35 });
    const res = await api('invoices', token, offer.req);
    check('AI-paid invoice is stored and not paid by the hub', res.status === 200 && res.body.payment?.state === 'invoiced' && paymentRow(pid).last_hop !== null, `state ${res.body.payment?.state}`);
    say('  waiting for that invoice to run out (35 s + 10 s grace)…');
    const tWait = Date.now();
    while (paymentRow(pid).state === 'invoiced' && Date.now() - tWait < 70_000) await sleep(1000);
    check('an unpaid invoice past its expiry goes back to awaiting_invoice', paymentRow(pid).state === 'awaiting_invoice' && paymentRow(pid).invoice === null, `after ${((Date.now() - tWait) / 1000).toFixed(0)} s`);
    const again = await makeOffer(await requestFor(pid));
    await api('invoices', token, again.req);
    const s = await api('sync', token, { hubConnected: true, payLine: null, settled: [again.req.paymentHash] });
    check("the wallet's 'settled' report marks an AI-paid payment paid", paymentRow(pid).state === 'paid' && s.body.recentPayments.some((v) => v.id === pid && v.state === 'paid'));
  }
  const chHubEnd = (await hub.listChannels({ pubkey: fwPubkey })).find((c) => isChannelReady(c.state.state_name));
  results.balancesAfter = { hubLocal: Number(BigInt(chHubEnd.local_balance)) / 1e8, workerLocal: Number(BigInt((await hubChannelOnWallet()).local_balance)) / 1e8 };
  say(`pay line balances now: hub side ${results.balancesAfter.hubLocal} CKB left to pay out, worker side ${results.balancesAfter.workerLocal} CKB`);
} catch (e) {
  check('script ran to the end', false, String(e?.stack ?? e).slice(0, 600));
} finally {
  syncOn = false;
  await syncLoop;
  stopTicker();
  server.close();
}

head('Result');
const failed = results.checks.filter((c) => !c.ok);
console.log(`${results.checks.length - failed.length} of ${results.checks.length} checks passed`);
for (const f of failed) console.log(`  FAILED: ${f.name} ${f.detail}`);
console.log(JSON.stringify({ coins: results.coins, payLine: results.payLine, balancesBefore: results.balancesBefore, balancesAfter: results.balancesAfter, payMs: results.payments?.payMs, httpMs: results.payments?.httpMs, fees: results.payments?.fees, connectByPubkey: results.connectByPubkey, peerCheck: results.peerCheck }, null, 1));
console.log(`fake worker node PID: ${ownPid() ?? 'not running'} (stop it with: npx tsx tests/money/integration.mjs --stop)`);
process.exit(failed.length ? 1 : 0);
