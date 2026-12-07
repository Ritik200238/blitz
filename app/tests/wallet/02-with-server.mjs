// Wallet tests against our real server wallet (the hub) on practice money.
// Needs: dev server on :3011, the hub running (ops/nodes/state.json), internet (chain + faucet).
// Run:   node tests/wallet/02-with-server.mjs [payments=5] [--routed] [--no-reload]
//
//  A. start with the safety watcher set; connect to our server and verify from both sides, within 5 s
//  B. coins: one faucet claim for the wallet's address (once, marker file), wait until they arrive
//  C. our server opens the pay line (same call as spike/.../21-t2-hub-opens-channel.mjs, up to 5 tries);
//     the wallet joins by itself; wait until ready on both sides
//  D. N times: makePaidAnswer -> our server pays -> the revealed secret unlocks the answer -> takeSettled reports it
//  E. after a page refresh: reconnects, pay line ready again, one more payment works
//  F. (--routed) the demo AI pays through our server using the routing hint from makePaidAnswer
//
// Resumable: uses a kept browser profile (the funded test wallet). Steps already done are skipped.
import fs from 'node:fs';
import path from 'node:path';
import { BASE, CKB, check, faucetOnce, hex, onchainCkb, openBrowser, pubEq, readNodesState, rec, repoRoot, rpc, sha256Hex, sleep, summary, unlock, useLog, waitState, walletCall, walletDebug, walletState, watchConsole } from './lib.mjs';

useLog('02-with-server');
const args = process.argv.slice(2);
const PAYMENTS = Number(args.find((a) => /^\d+$/.test(a)) ?? 5);
const ROUTED = args.includes('--routed');
const RELOAD = !args.includes('--no-reload');
const OPEN_CKB = 250;
const PRICES = [3, 4, 5, 3, 4].map((c) => c * CKB); // the app's real prices (contract.ts PRICE_BY_TYPE)

const nodes = readNodesState();
if (!nodes?.nodes?.hub?.answering) {
  rec('skipped', { reason: 'ops/nodes/state.json not found or the hub is not answering: NOT VERIFIED' });
  process.exit(2);
}
const HUB = nodes.nodes.hub;
const hub = (method, params) => rpc(HUB.rpcUrl, method, params);
const doorUrl = nodes.watchDoor?.url ?? null;
const doorUp = doorUrl
  ? await new Promise((resolve) => {
      const ws = new WebSocket(doorUrl);
      const t = setTimeout(() => resolve(false), 4000);
      ws.onopen = () => { clearTimeout(t); ws.close(); resolve(true); };
      ws.onerror = () => { clearTimeout(t); resolve(false); };
    })
  : false;
const config = { hubPubkey: HUB.pubkey, hubWsAddr: nodes.hubWsAddr, watchDoorUrl: doorUp ? doorUrl : null };
const pageUrl = `${BASE}/dev/wallet?manual=1&hub=${config.hubPubkey}&ws=${encodeURIComponent(config.hubWsAddr)}${config.watchDoorUrl ? `&wt=${encodeURIComponent(config.watchDoorUrl)}` : ''}`;
const doorLog = path.join(repoRoot, 'ops', 'nodes', 'watch-door.log');
const doorLines = () => (fs.existsSync(doorLog) ? fs.readFileSync(doorLog, 'utf8').trim().split('\n') : []);
const doorSeenAtStart = doorLines().length;
rec('begin', { hub: HUB.pubkey, hubWsAddr: config.hubWsAddr, safetyWatcherDoor: doorUrl, doorUp, payments: PAYMENTS });

const consoleLines = [];
const context = await openBrowser('server');
let ok = false;

/** Starts the wallet in the page and times: start -> running -> our server in the peer list. */
const startAndTime = (page) =>
  page.evaluate(
    (cfg) =>
      new Promise((resolve) => {
        const w = window.__blitzWallet;
        const t0 = performance.now();
        const out = { runningMs: null, connectedMs: null, error: null };
        const finish = () => { unsub(); clearTimeout(timer); resolve(out); };
        const look = (s) => {
          if (s.status === 'running' && out.runningMs === null) out.runningMs = Math.round(performance.now() - t0);
          if (s.hubConnected && out.connectedMs === null) { out.connectedMs = Math.round(performance.now() - t0); finish(); }
          if (['error', 'unsupported', 'second_tab'].includes(s.status)) { out.error = `${s.status}: ${s.error}`; finish(); }
        };
        const unsub = w.subscribe(look);
        const timer = setTimeout(finish, 120_000);
        w.start(cfg).catch(() => undefined);
      }),
    config,
  );

const hubChannels = async (pubkey) => (await hub('list_channels', [{ pubkey }])).channels;
const hubReady = async (pubkey) => (await hubChannels(pubkey)).find((c) => /^channel_?ready$/i.test(c.state.state_name)) ?? null;

async function payOnce(page, i, me, label) {
  const payload = { taskId: `task-${Date.now()}-${i}`, answerId: `answer-${i}`, type: 'number', value: Math.round(Math.random() * 1e6) / 100 };
  const req = { paymentId: `pay-${Date.now()}-${i}`, amount: PRICES[(i - 1) % PRICES.length], payload };
  const before = await walletState(page);
  const tMake = Date.now();
  const offer = await walletCall(page, 'makePaidAnswer', req);
  const makeMs = Date.now() - tMake;
  if (offer?.__error) {
    check(`${label}${i} makePaidAnswer`, false, { error: offer.__error, code: offer.code });
    return null;
  }
  let lockedWithoutKey = false;
  try { unlock(offer.ciphertext, offer.iv, '0x' + '11'.repeat(32)); } catch { lockedWithoutKey = true; }

  const tPay = Date.now();
  let payment = null; let error = null;
  try {
    payment = await hub('send_payment', [{ invoice: offer.invoice }]);
    while (!['Success', 'Failed'].includes(payment.status) && Date.now() - tPay < 60_000) {
      await sleep(40);
      payment = await hub('get_payment', [{ payment_hash: offer.paymentHash }]);
    }
  } catch (e) { error = String(e.message).slice(0, 500); }
  const payMs = Date.now() - tPay;
  if (payment?.status === 'Success' && !payment.payment_preimage) payment = await hub('get_payment', [{ payment_hash: offer.paymentHash }]);

  let unlocked = null; let secretMatchesHash = null;
  if (payment?.payment_preimage) {
    secretMatchesHash = sha256Hex(payment.payment_preimage) === offer.paymentHash.toLowerCase();
    try { unlocked = unlock(offer.ciphertext, offer.iv, payment.payment_preimage); } catch (e) { unlocked = `UNLOCK FAILED: ${e.message}`; }
  }
  // takeSettled is the wallet's own "I saw it settle" report.
  const tTake = Date.now(); const seen = [];
  while (Date.now() - tTake < 8000) {
    const got = await walletCall(page, 'takeSettled');
    if (Array.isArray(got)) seen.push(...got);
    if (seen.some((h) => h.toLowerCase() === offer.paymentHash.toLowerCase())) break;
    await sleep(150);
  }
  const takeSettledMs = Date.now() - tTake;
  const after = await waitState(page, `(s) => s.payLine.local >= ${before.payLine.local + req.amount}`, 8000).catch(() => walletState(page));
  const row = {
    i, amountCkb: req.amount / CKB, status: payment?.status ?? null, error: error ?? payment?.failed_error ?? null,
    makeInvoiceMs: makeMs, paySeconds: payMs / 1000, feeShannons: payment?.fee ? Number(BigInt(payment.fee)) : null,
    lockedWithoutKey, secretMatchesHash, unlockedEqualsPayload: unlocked === JSON.stringify(payload),
    takeSettledReported: seen.some((h) => h.toLowerCase() === offer.paymentHash.toLowerCase()), takeSettledMs,
    walletBalanceBeforeCkb: before.payLine.local / CKB, walletBalanceAfterCkb: after.payLine.local / CKB,
    lastHop: offer.lastHop, paymentHash: offer.paymentHash,
  };
  check(`${label}${i} paid, unlocked, reported`, row.status === 'Success' && row.lockedWithoutKey && row.secretMatchesHash === true && row.unlockedEqualsPayload && row.takeSettledReported && after.payLine.local === before.payLine.local + req.amount, row);
  return { offer, row, me };
}

try {
  const page = context.pages()[0] ?? (await context.newPage());
  watchConsole(page, consoleLines);
  await page.goto(pageUrl, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__blitzWallet && window.__blitzWalletConfig), null, { timeout: 60_000 });
  check('A0 page is cross-origin isolated', await page.evaluate(() => window.crossOriginIsolated === true));

  // ---- A. start + connect ----
  const timing = await startAndTime(page);
  const s0 = await walletState(page);
  const me = s0.info;
  const dbg0 = await walletDebug(page);
  check('A1 wallet starts with our server configured', s0.status === 'running' && Boolean(me), { status: s0.status, error: s0.error ?? timing.error, startMs: s0.startMs, timings: dbg0?.timings, pubkey: me?.pubkey, address: me?.address, fresh: me?.fresh });
  if (!me) throw new Error('wallet did not start');
  check('A2 safety watcher settings accepted by the wallet', doorUp ? dbg0.config.watcherConfigured === true : false, { doorUp, watcherConfigured: dbg0.config.watcherConfigured, note: doorUp ? undefined : 'door not reachable: NOT VERIFIED' });
  const connectMs = timing.connectedMs === null ? null : timing.connectedMs - timing.runningMs;
  check('A3 connected to our server within 5 s of the wallet running', connectMs !== null && connectMs <= 5000, { ...timing, connectAfterRunningMs: connectMs });
  let hubSees = false;
  for (let n = 0; n < 20 && !hubSees; n++) { hubSees = (await hub('list_peers')).peers.some((p) => pubEq(p.pubkey, me.pubkey)); if (!hubSees) await sleep(250); }
  check('A4 our server also sees the wallet (checked from its side)', hubSees);
  check('A5 only one connect call was needed', (await walletDebug(page)).connectAttempts.length === 1, { tries: (await walletDebug(page)).connectAttempts.length });

  // ---- B + C. coins and pay line ----
  await sleep(2500); // first pay line check, and let the hello messages finish before our server opens a pay line
  let line = (await walletState(page)).payLine;
  rec('C.payLineAtStart', { payLine: line, hubSide: (await hubChannels(me.pubkey)).map((c) => [c.state.state_name, Number(BigInt(c.local_balance)) / CKB, Number(BigInt(c.remote_balance)) / CKB]) });
  const tOpen = Date.now();
  if (line.state === 'none' || line.state === 'closed') {
    let coins = await onchainCkb(nodes.ckbRpcUrl, me.lockScript);
    if (coins < 163) {
      const claim = await faucetOnce(me.address);
      rec('B.faucet', { address: me.address, claim });
      const tf = Date.now();
      while (Date.now() - tf < 15 * 60_000 && coins < 163) { await sleep(4000); coins = await onchainCkb(nodes.ckbRpcUrl, me.lockScript); }
      check('B1 coins arrived at the wallet address', coins >= 163, { ckb: coins, waitedS: Math.round((Date.now() - tf) / 1000) });
      if (coins < 163) throw new Error('no coins');
    } else {
      rec('B.alreadyFunded', { ckb: coins });
    }
    let opened = null;
    for (let attempt = 1; attempt <= 5 && !opened; attempt++) {
      try {
        opened = await hub('open_channel', [{ pubkey: me.pubkey, funding_amount: hex(BigInt(OPEN_CKB) * BigInt(CKB)), public: false }]);
        rec('C.hubOpenChannel', { attempt, fundingCkb: OPEN_CKB, result: opened });
      } catch (e) {
        rec('C.hubOpenChannelError', { attempt, error: String(e.message).slice(0, 400) });
        await sleep(2000);
      }
    }
    check('C1 our server asked to open the pay line', Boolean(opened));
    if (!opened) throw new Error('open_channel failed 5 times');
  }
  if (line.state !== 'ready') {
    let last = '';
    while (Date.now() - tOpen < 20 * 60_000) {
      line = (await walletState(page)).payLine;
      const hubSide = (await hubChannels(me.pubkey)).map((c) => c.state.state_name).join(',');
      const now = `${line.state}|${hubSide}`;
      if (now !== last) { last = now; rec('C.progress', { atS: Math.round((Date.now() - tOpen) / 100) / 10, wallet: line.state, hubSide }); }
      if (line.state === 'ready' && (await hubReady(me.pubkey))) break;
      await sleep(500);
    }
    const dbg = await walletDebug(page);
    check('C2 pay line ready on both sides', line.state === 'ready' && Boolean(await hubReady(me.pubkey)), { readyAfterS: Math.round((Date.now() - tOpen) / 1000), payLine: line });
    check('C3 the wallet joined by itself (no fallback needed)', dbg.acceptFallbacks.length === 0, { acceptFallbacks: dbg.acceptFallbacks });
  } else {
    rec('C.alreadyReady', { payLine: line });
  }
  line = (await walletState(page)).payLine;
  const hubLine = await hubReady(me.pubkey);
  check('C4 wallet and our server agree on the pay line', Boolean(hubLine) && hubLine.channel_outpoint === line.outpoint && Number(BigInt(hubLine.local_balance)) === line.remote && Number(BigInt(hubLine.remote_balance)) === line.local,
    { wallet: line, hubSide: hubLine ? { outpoint: hubLine.channel_outpoint, localCkb: Number(BigInt(hubLine.local_balance)) / CKB, remoteCkb: Number(BigInt(hubLine.remote_balance)) / CKB, fee: hubLine.tlc_fee_proportional_millionths, expiryDelta: hubLine.tlc_expiry_delta } : null });
  if (doorUp) {
    await sleep(1500);
    const calls = doorLines().slice(doorSeenAtStart).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((o) => o?.method);
    const byMethod = calls.reduce((acc, c) => ({ ...acc, [`${c.method}:${c.ok ? 'ok' : 'failed'}`]: (acc[`${c.method}:${c.ok ? 'ok' : 'failed'}`] ?? 0) + 1 }), {});
    rec('A.safetyWatcherCalls', { sinceThisRunStarted: byMethod });
  }

  // ---- D. payments ----
  const rows = [];
  let lastOffer = null;
  for (let i = 1; i <= PAYMENTS; i++) {
    const r = await payOnce(page, i, me, 'D');
    if (!r) break;
    rows.push(r.row); lastOffer = r.offer;
    if (r.row.status !== 'Success') break;
  }
  rec('D.summary', { paid: rows.filter((r) => r.status === 'Success').length, of: PAYMENTS, paySeconds: rows.map((r) => r.paySeconds), makeInvoiceMs: rows.map((r) => r.makeInvoiceMs), takeSettledMs: rows.map((r) => r.takeSettledMs), feeShannons: rows.map((r) => r.feeShannons) });
  if (lastOffer && hubLine) {
    check('D6 the routing hint names the pay line as our server sees it', lastOffer.lastHop.channel_outpoint === hubLine.channel_outpoint && pubEq(lastOffer.lastHop.pubkey, HUB.pubkey) && lastOffer.lastHop.fee_rate === hubLine.tlc_fee_proportional_millionths,
      { lastHop: lastOffer.lastHop, hubFee: hubLine.tlc_fee_proportional_millionths, hubExpiryDelta: hubLine.tlc_expiry_delta });
  }
  if (doorUp) {
    await sleep(1500);
    const calls = doorLines().slice(doorSeenAtStart).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((o) => o?.method);
    const byMethod = calls.reduce((acc, c) => ({ ...acc, [`${c.method}:${c.ok ? 'ok' : 'failed'}`]: (acc[`${c.method}:${c.ok ? 'ok' : 'failed'}`] ?? 0) + 1 }), {});
    check('D7 the safety watcher received the wallet\'s updates', calls.some((c) => c.ok) && !calls.some((c) => !c.ok), { calls: byMethod });
  }
  const dbgD = await walletDebug(page);
  check('D8 calls into the node never overlapped', dbgD.nodeCalls.maxRunning === 1, { nodeCalls: dbgD.nodeCalls, queue: dbgD.queue });

  // ---- F. routed: demo AI -> our server -> wallet ----
  if (ROUTED) {
    const AI = nodes.nodes.ai;
    const aiLine = AI ? (await rpc(AI.rpcUrl, 'list_channels', [{ pubkey: HUB.pubkey }]).catch(() => ({ channels: [] }))).channels.find((c) => /^channel_?ready$/i.test(c.state.state_name)) : null;
    if (!aiLine) {
      rec('F.skipped', { reason: 'the demo AI has no ready pay line with our server: routed payment NOT VERIFIED' });
    } else {
      const payload = { taskId: `task-routed-${Date.now()}`, answerId: 'answer-routed', type: 'yes_no', value: true };
      const offer = await walletCall(page, 'makePaidAnswer', { paymentId: `pay-routed-${Date.now()}`, amount: 3 * CKB, payload });
      const t0 = Date.now(); let payment = null; let error = null;
      try {
        // Same call as spike/browser-test/driver/24-t4-routed-pay.mjs.
        payment = await rpc(AI.rpcUrl, 'send_payment', [{ invoice: offer.invoice, hop_hints: [offer.lastHop], max_fee_amount: '0x5f5e100', max_parts: '0x1' }]);
        while (!['Success', 'Failed'].includes(payment.status) && Date.now() - t0 < 60_000) { await sleep(40); payment = await rpc(AI.rpcUrl, 'get_payment', [{ payment_hash: offer.paymentHash }]); }
      } catch (e) { error = String(e.message).slice(0, 500); }
      const ms = Date.now() - t0;
      let unlocked = null;
      if (payment?.payment_preimage) { try { unlocked = unlock(offer.ciphertext, offer.iv, payment.payment_preimage); } catch (e) { unlocked = `UNLOCK FAILED: ${e.message}`; } }
      check('F1 the demo AI paid through our server and unlocked the answer', payment?.status === 'Success' && unlocked === JSON.stringify(payload),
        { status: payment?.status ?? null, error: error ?? payment?.failed_error ?? null, seconds: ms / 1000, feeShannons: payment?.fee ? Number(BigInt(payment.fee)) : null, lastHop: offer.lastHop });
    }
  }

  // ---- E. refresh ----
  if (RELOAD) {
    const beforeReload = (await walletState(page)).payLine;
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__blitzWallet && window.__blitzWalletConfig), null, { timeout: 60_000 });
    const again = await startAndTime(page);
    const s1 = await walletState(page);
    check('E1 same wallet after a refresh, connected again', s1.status === 'running' && s1.info?.pubkey === me.pubkey && s1.hubConnected, { ...again, connectAfterRunningMs: again.connectedMs === null ? null : again.connectedMs - again.runningMs, startMs: s1.startMs });
    const lineBack = await waitState(page, (s) => s.payLine.state === 'ready', 60_000).then((s) => s.payLine).catch(() => null);
    check('E2 pay line is ready again with the same balance', lineBack?.state === 'ready' && lineBack.local === beforeReload.local && lineBack.outpoint === beforeReload.outpoint, { before: beforeReload, after: lineBack });
    await sleep(2000); // the two sides re-check the pay line after reconnecting
    const r = await payOnce(page, 1, me, 'E3 after refresh #');
    if (r) rec('E.afterRefreshPayment', { paySeconds: r.row.paySeconds });
    const dbgE = await walletDebug(page);
    check('E4 wallet healthy after the refresh', (await walletState(page)).status === 'running' && dbgE.failedChecks === 0, { failedChecks: dbgE.failedChecks, connectAttempts: dbgE.connectAttempts.length });
  }

  const end = await walletState(page);
  rec('end', { payLine: end.payLine, walletBalanceCkb: end.payLine.local / CKB, onchainCkb: await onchainCkb(nodes.ckbRpcUrl, me.lockScript) });
  ok = summary('02-with-server');
} catch (error) {
  rec('crash', { error: String(error?.stack ?? error).slice(0, 1500) });
  summary('02-with-server');
} finally {
  if (!ok) rec('page.console', { last: consoleLines.filter((l) => !l.includes('initSync')).slice(-25) });
  await context.close();
}
process.exit(ok ? 0 : 1);
