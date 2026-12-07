// Cash out from the browser: close the pay line, money goes to the wallet's own address.
// Uses the funded test wallet that 02-with-server.mjs left behind (its pay line must be ready).
// Run:   node tests/wallet/03-cash-out.mjs
// Note: this closes the test wallet's pay line. Run 02 again afterwards to open a new one.
import { BASE, CKB, check, onchainCkb, openBrowser, readNodesState, rec, rpc, sleep, summary, useLog, waitState, walletCall, walletState, watchConsole } from './lib.mjs';

useLog('03-cash-out');
const nodes = readNodesState();
if (!nodes?.nodes?.hub?.answering) {
  rec('skipped', { reason: 'hub not running: NOT VERIFIED' });
  process.exit(2);
}
const HUB = nodes.nodes.hub;
const url = `${BASE}/dev/wallet?hub=${HUB.pubkey}&ws=${encodeURIComponent(nodes.hubWsAddr)}${nodes.watchDoor?.url ? `&wt=${encodeURIComponent(nodes.watchDoor.url)}` : ''}`;
const consoleLines = [];
const context = await openBrowser('server');
let ok = false;
try {
  const page = context.pages()[0] ?? (await context.newPage());
  watchConsole(page, consoleLines);
  await page.goto(url, { waitUntil: 'load' });
  const ready = await waitState(page, (s) => s.status === 'error' || (s.status === 'running' && s.hubConnected && s.payLine.state !== 'none'), 120_000);
  const me = ready.info;
  if (ready.payLine.state !== 'ready') {
    rec('skipped', { reason: 'the test wallet has no ready pay line (run 02 first)', payLine: ready.payLine, status: ready.status });
    process.exit(2);
  }
  await sleep(3000); // let the two sides finish re-checking the pay line after connecting
  const before = { payLine: ready.payLine, onchainCkb: await onchainCkb(nodes.ckbRpcUrl, me.lockScript) };
  rec('before', { walletInPayLineCkb: before.payLine.local / CKB, onchainCkb: before.onchainCkb });

  const t0 = Date.now();
  const result = await walletCall(page, 'cashOut');
  check('1 cashOut() was accepted', !result?.__error, { result, ms: Date.now() - t0 });
  if (result?.__error) throw new Error(result.__error);
  check('2 cashOut() returned the closing transaction', typeof result.txHash === 'string' && /^0x[0-9a-f]{64}$/.test(result.txHash), { txHash: result.txHash });

  // Watch: wallet state, our server's side, and the chain.
  let last = ''; let landed = null; let closedAt = null;
  while (Date.now() - t0 < 10 * 60_000) {
    const s = await walletState(page);
    const coins = await onchainCkb(nodes.ckbRpcUrl, me.lockScript);
    const hubSide = (await rpc(HUB.rpcUrl, 'list_channels', [{ pubkey: me.pubkey, include_closed: true }])).channels.find((c) => c.channel_id === before.payLine.channelId)?.state.state_name ?? 'gone';
    const now = `${s.payLine.state}|${hubSide}|${coins}`;
    if (now !== last) { last = now; rec('progress', { atS: Math.round((Date.now() - t0) / 100) / 10, wallet: s.payLine.state, hubSide, onchainCkb: coins }); }
    if (s.payLine.state === 'closed' && closedAt === null) closedAt = Date.now() - t0;
    if (coins > before.onchainCkb + 1 && landed === null) landed = { ms: Date.now() - t0, coins };
    if (landed && closedAt !== null) break;
    await sleep(2000);
  }
  const end = await walletState(page);
  check('3 wallet shows the pay line as closed', end.payLine.state === 'closed', { payLine: end.payLine, closedAfterS: closedAt === null ? null : closedAt / 1000 });
  // The wallet gets back what it put in (100 CKB) plus what it earned, minus the closing fee.
  const expected = 100 + before.payLine.local / CKB;
  const gained = landed ? landed.coins - before.onchainCkb : null;
  check('4 the money arrived at the wallet address', gained !== null && Math.abs(gained - expected) < 0.01, { expectedCkb: expected, gainedCkb: gained, afterS: landed ? landed.ms / 1000 : null });
  const tx = result.txHash ? await rpc(nodes.ckbRpcUrl, 'get_transaction', [result.txHash]).catch(() => null) : null;
  check('5 the closing transaction is on the chain', ['committed', 'proposed', 'pending'].includes(tx?.tx_status?.status), { status: tx?.tx_status?.status });
  check('6 wallet still running after cash out', end.status === 'running');
  const refused = await walletCall(page, 'makePaidAnswer', { paymentId: 'after-close', amount: 100, payload: { taskId: 't', answerId: 'a', type: 'yes_no', value: true } });
  check('7 no pay request can be made on a closed pay line', refused?.code === 'no_pay_line', { code: refused?.code });
  ok = summary('03-cash-out');
} catch (error) {
  rec('crash', { error: String(error?.stack ?? error).slice(0, 1500) });
  summary('03-cash-out');
} finally {
  if (!ok) rec('page.console', { last: consoleLines.filter((l) => !l.includes('initSync')).slice(-25) });
  await context.close();
}
process.exit(ok ? 0 : 1);
