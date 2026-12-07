// Wallet tests that need no server: start, identity, login signature, and every guard.
// Run (dev server on :3011 first):   node tests/wallet/01-alone.mjs
//
//  A. page is cross-origin isolated; wallet starts; wallet id + address shown; testnet fix applied
//  B. login signature verifies against the wallet id (checked here in Node, like our server will)
//  C. same wallet after a refresh
//  D. second tab is refused; it can start once the first tab is gone
//  E. the wallet stops cleanly when the page is hidden for good, and starts again if the page comes back
//  F. a page that is not isolated gets "unsupported" and never creates the node
//  G. a wrong server address: never "connected", connect tries are at least 10 s apart, node stays alive
//  H. calls into the node never overlap, even when 25 are fired at once
//  I. damaged saved keys: the wallet refuses to start and does not replace them
import http from 'node:http';
import net from 'node:net';
import { BASE, check, loginSignatureIsValid, openBrowser, rec, sleep, summary, useLog, waitState, walletCall, walletDebug, walletState, watchConsole } from './lib.mjs';

useLog('01-alone');

/** A tiny pass-through server: same app, but without the two headers that make a page isolated. */
function startPlainProxy() {
  const target = new URL(BASE);
  // The dev server only serves its scripts to its own address, so present the request as coming from there.
  const fixHeaders = (h) => {
    const out = { ...h, host: target.host };
    for (const k of ['origin', 'referer']) if (out[k]) out[k] = out[k].replace(/^http:\/\/(localhost|127\.0\.0\.1):\d+/, target.origin);
    return out;
  };
  const server = http.createServer((req, res) => {
    const upstream = http.request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers: fixHeaders(req.headers) }, (up) => {
      const headers = { ...up.headers };
      delete headers['cross-origin-opener-policy'];
      delete headers['cross-origin-embedder-policy'];
      res.writeHead(up.statusCode ?? 502, headers);
      up.pipe(res);
    });
    upstream.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });

  // The dev server's page only comes alive once its live-reload socket connects, so pass that through too.
  server.on('upgrade', (req, socket, head) => {
    const up = net.connect(Number(target.port), target.hostname, () => {
      const h = { ...req.headers, host: target.host };
      if (h.origin) h.origin = target.origin;
      const CRLF = String.fromCharCode(13, 10);
      up.write(`${req.method} ${req.url} HTTP/1.1${CRLF}` + Object.entries(h).map(([k, v]) => `${k}: ${v}${CRLF}`).join('') + CRLF);
      if (head?.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() })));
}
const URL_ALONE = `${BASE}/dev/wallet?nohub=1`;
const consoleLines = [];
const context = await openBrowser('alone', { fresh: true });
let ok = false;
try {
  // ---- A. start ----
  const page = context.pages()[0] ?? (await context.newPage());
  watchConsole(page, consoleLines);
  const t0 = Date.now();
  await page.goto(URL_ALONE, { waitUntil: 'load' });
  check('A1 page is cross-origin isolated', await page.evaluate(() => window.crossOriginIsolated === true));
  const first = await waitState(page, (s) => s.status === 'running' || s.status === 'error' || s.status === 'unsupported');
  check('A2 wallet starts', first.status === 'running', { status: first.status, error: first.error, startMs: first.startMs, pageToRunningMs: Date.now() - t0 });
  check('A3 wallet id is 66 hex, no 0x', /^0[23][0-9a-f]{64}$/.test(first.info?.pubkey ?? ''), { pubkey: first.info?.pubkey });
  check('A4 address is a practice-money address', /^ckt1[0-9a-z]{40,}$/.test(first.info?.address ?? ''), { address: first.info?.address });
  check('A5 keys were created on this start', first.info?.fresh === true);
  check('A6 wallet id + address are on screen', (await page.textContent('#w-pubkey')) === first.info.pubkey && (await page.textContent('#w-address')) === first.info.address);
  const debugA = await walletDebug(page);
  rec('A.timings', { startMs: first.startMs, ...debugA.timings });
  check('A7 testnet fix was applied to the config', debugA.config?.authFixApplied >= 1, { placesFixed: debugA.config?.authFixApplied, watcherConfigured: debugA.config?.watcherConfigured });
  check('A8 start() again returns the same wallet (safe to call twice)', (await walletCall(page, 'start', { hubPubkey: '', hubWsAddr: '', watchDoorUrl: null }))?.pubkey === first.info.pubkey);
  const stored = await page.evaluate(() => ({
    keys: Object.keys(localStorage),
    hasKeys: localStorage.getItem('blitz.wallet.keys.v1') !== null,
  }));
  check('A9 keys are kept in this browser (localStorage)', stored.hasKeys, { localStorageKeys: stored.keys });

  // ---- B. login signature ----
  const nonce = `test-nonce-${Date.now()}`;
  const signature = await walletCall(page, 'signLogin', nonce);
  check('B1 signature is 64 bytes hex', typeof signature === 'string' && /^[0-9a-f]{128}$/.test(signature), { length: typeof signature === 'string' ? signature.length : null, error: signature?.__error });
  check('B2 signature verifies against the wallet id', loginSignatureIsValid(signature, nonce, first.info.pubkey));
  check('B3 signature does not verify for another nonce', !loginSignatureIsValid(signature, `${nonce}x`, first.info.pubkey));

  // ---- H. calls never overlap (the wallet alone makes almost no calls, so push 25 through at once) ----
  const burst = await page.evaluate(async () => {
    const req = { paymentId: 'p', amount: 100, payload: { taskId: 't', answerId: 'a', type: 'yes_no', value: true } };
    const out = await Promise.all(Array.from({ length: 25 }, () => window.__blitzWallet.makePaidAnswer(req).then(() => 'made', (e) => e.code ?? 'error')));
    return out.reduce((acc, r) => ({ ...acc, [r]: (acc[r] ?? 0) + 1 }), {});
  });
  rec('H.burstAlone', { results: burst });

  // ---- C. refresh ----
  await page.reload({ waitUntil: 'load' });
  const second = await waitState(page, (s) => s.status === 'running' || s.status === 'error');
  check('C1 wallet starts again after a refresh', second.status === 'running', { status: second.status, error: second.error, startMs: second.startMs, ...(await walletDebug(page)).timings });
  check('C2 same wallet id after a refresh', second.info?.pubkey === first.info.pubkey);
  check('C3 same address after a refresh', second.info?.address === first.info.address);
  check('C4 not marked as new after a refresh', second.info?.fresh === false);

  // ---- D. second tab ----
  const tab2 = await context.newPage();
  watchConsole(tab2, consoleLines);
  await tab2.goto(URL_ALONE, { waitUntil: 'load' });
  const refused = await waitState(tab2, (s) => s.status !== 'idle' && s.status !== 'starting', 60_000);
  check('D1 second tab is refused', refused.status === 'second_tab', { status: refused.status, message: refused.error });
  check('D2 second tab did not create a node', tab2.workers().length === 0, { workers: tab2.workers().length });
  check('D3 first tab keeps running', (await walletState(page)).status === 'running');
  await page.close();
  const tClosed = Date.now();
  // The browser frees the closed tab's lock a moment later (longer on a busy machine), so try for a while.
  let taken = null;
  while (Date.now() - tClosed < 15_000) {
    taken = await walletCall(tab2, 'start', { hubPubkey: '', hubWsAddr: '', watchDoorUrl: null });
    if (!taken?.__error) break;
    await sleep(500);
  }
  check('D4 second tab can start once the first tab is closed', taken?.pubkey === first.info.pubkey, { error: taken?.__error, msAfterClose: Date.now() - tClosed, startMs: (await walletState(tab2)).startMs });

  // ---- E. page hidden / page back ----
  const locksBefore = await tab2.evaluate(async () => (await navigator.locks.query()).held.map((l) => l.name));
  await tab2.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })));
  const hidden = await waitState(tab2, (s) => s.status === 'idle', 60_000).catch(() => null);
  check('E1 wallet stops when the page is hidden for good', hidden?.status === 'idle', { status: hidden?.status });
  const locksAfter = await tab2.evaluate(async () => (await navigator.locks.query()).held.map((l) => l.name));
  check('E2 the one-tab lock is given back on stop', locksBefore.length === 1 && locksAfter.length === 0, { locksBefore, locksAfter });
  await sleep(500);
  check('E3 the node is gone after stop (no workers left)', tab2.workers().length === 0, { workers: tab2.workers().length });
  await tab2.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  const back = await waitState(tab2, (s) => s.status === 'running' || s.status === 'error', 120_000).catch(() => null);
  check('E4 wallet starts again when the browser brings the page back', back?.status === 'running' && back?.info?.pubkey === first.info.pubkey, { status: back?.status, error: back?.error });
  await walletCall(tab2, 'stop');
  check('E5 stop() leaves the wallet idle', (await walletState(tab2)).status === 'idle');
  await tab2.close();

  // ---- F. not isolated ----
  // The same page served from a second local address that takes the two isolation headers off.
  const proxy = await startPlainProxy();
  const plain = await context.newPage();
  watchConsole(plain, consoleLines);
  await plain.goto(`http://localhost:${proxy.port}/dev/wallet?nohub=1`, { waitUntil: 'load' });
  check('F1 test page is really not isolated', await plain.evaluate(() => window.crossOriginIsolated === false));
  const unsupported = await waitState(plain, (s) => s.status !== 'idle' && s.status !== 'starting', 60_000);
  check('F2 status is "unsupported" with a plain message', unsupported.status === 'unsupported' && typeof unsupported.error === 'string', { status: unsupported.status, message: unsupported.error });
  check('F3 the node was never created', plain.workers().length === 0, { workers: plain.workers().length });
  await plain.close();
  proxy.close();

  // ---- G + H. wrong server address ----
  // Port 9 on this machine has nothing listening. A valid-looking wallet id that is not ours.
  const WRONG = { hubPubkey: '02' + 'ab'.repeat(32), hubWsAddr: '/ip4/127.0.0.1/tcp/9/ws/p2p/QmT3csqbXsx1fmspirekFwRt5ZrrW8rp3buuhsdMqkThqU' };
  const wrong = await context.newPage();
  watchConsole(wrong, consoleLines);
  await wrong.goto(`${BASE}/dev/wallet?hub=${WRONG.hubPubkey}&ws=${encodeURIComponent(WRONG.hubWsAddr)}`, { waitUntil: 'load' });
  const wrongStart = await waitState(wrong, (s) => s.status === 'running' || s.status === 'error');
  check('G1 wallet runs even when our server cannot be reached', wrongStart.status === 'running', { status: wrongStart.status, error: wrongStart.error });
  const burstCodes = await wrong.evaluate(async () => {
    const req = { paymentId: 'p', amount: 100, payload: { taskId: 't', answerId: 'a', type: 'yes_no', value: true } };
    const out = await Promise.all(Array.from({ length: 25 }, () => window.__blitzWallet.makePaidAnswer(req).then(() => 'made', (e) => e.code ?? 'error')));
    return out.reduce((acc, r) => ({ ...acc, [r]: (acc[r] ?? 0) + 1 }), {});
  });
  check('H1 25 pay requests at once, with no pay line: all refused cleanly', burstCodes.no_pay_line === 25, { results: burstCodes });
  await sleep(36_000);
  const dbg = await walletDebug(wrong);
  const gaps = dbg.connectAttempts.slice(1).map((t, i) => t - dbg.connectAttempts[i]);
  const after = await walletState(wrong);
  check('G2 never shows "connected" for a wrong address', after.hubConnected === false);
  check('G3 it keeps trying', dbg.connectAttempts.length >= 3, { tries: dbg.connectAttempts.length });
  check('G4 connect tries are at least 10 s apart', gaps.length >= 2 && gaps.every((g) => g >= 10_000), { gapsMs: gaps });
  check('G5 wallet still running after the failed tries', after.status === 'running' && dbg.failedChecks === 0, { status: after.status, failedChecks: dbg.failedChecks });
  check('H2 calls into the node never overlapped', dbg.nodeCalls.maxRunning === 1 && dbg.queue.maxRunning === 1, { nodeCalls: dbg.nodeCalls, queue: dbg.queue });
  check('H3 the burst really queued up', dbg.queue.maxWaiting >= 20, { maxWaiting: dbg.queue.maxWaiting });

  // ---- I. damaged keys ----
  await walletCall(wrong, 'stop');
  await wrong.evaluate(() => localStorage.setItem('blitz.wallet.keys.v1', '{"v":1,"fiberKey":"zz","ckbKey":"00","id":"x"}'));
  const damaged = await walletCall(wrong, 'start', { hubPubkey: '', hubWsAddr: '', watchDoorUrl: null });
  const damagedState = await walletState(wrong);
  check('I1 damaged saved keys: wallet refuses to start', damaged?.code === 'damaged_keys' && damagedState.status === 'error', { code: damaged?.code, message: damagedState.error });
  check('I2 damaged saved keys are not replaced', (await wrong.evaluate(() => localStorage.getItem('blitz.wallet.keys.v1'))) === '{"v":1,"fiberKey":"zz","ckbKey":"00","id":"x"}');
  check('I3 the one-tab lock is given back after a failed start', (await wrong.evaluate(async () => (await navigator.locks.query()).held.length)) === 0);
  await wrong.close();

  ok = summary('01-alone');
} catch (error) {
  rec('crash', { error: String(error?.stack ?? error).slice(0, 1500) });
} finally {
  if (!ok) rec('page.console', { last: consoleLines.slice(-25) });
  await context.close();
}
process.exit(ok ? 0 : 1);
