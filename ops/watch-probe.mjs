// End-to-end check of the safety watcher with REAL pay line data (not just a harmless test call).
// It plays a worker with a throwaway fourth node ("probe") that is told, exactly as the docs
// say, to use a standalone watchtower:
//     disable_built_in_watchtower: true
//     standalone_watchtower_rpc_url: "http://127.0.0.1:8439"     <- our door
// Then: funding wallet sends it 163 CKB -> the hub opens a 250 CKB pay line to it -> the hub pays
// it a few times -> we read the door's log and count the watchtower calls the watch node accepted
// -> the probe closes the pay line -> its coins go back to the funding wallet -> the probe stops.
//
// It also happens to prove the new-worker money path natively (start coins, hub opens, hub pays,
// cash out). It does NOT prove the watcher catches a cheat (spike/wt_test.py did, on the spike
// nodes) and it uses HTTP, not the browser's WebSocket (door-test.mjs covers WebSocket).
// Takes about 5 minutes. Uses practice coins: about 0.01 CKB in fees.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ccc } from '@ckb-ccc/core';
import { nodesDir, fnnExe, opsEnvFile, rpcUrl, DOOR_PORT, doorLogFile } from './lib/paths.mjs';
import { readEnv } from './lib/env.mjs';
import { renderNodeConfig, newCkbKeyHex } from './lib/node-config.mjs';
import { ckbRpc, fiber, hex, shannons, toCkb, sleep, answers, onchainCkb, isReady, channelsWith, connectAndVerify, peerIdFromPubkey, strip0x } from './lib/rpc.mjs';
import { startDetached, stopOwned, portInUse } from './lib/proc.mjs';
import { addressOfLock, fundingWallet, sendCkb, waitCommitted } from './lib/wallet.mjs';

// Not 8457/8458: another builder's test worker (ops/nodes/fakeworker) uses those.
const PROBE = { rpcPort: 8467, p2pPort: 8468 };
const probeUrl = `http://127.0.0.1:${PROBE.rpcPort}`;
const HUB = rpcUrl('hub');
const START_COINS = 163; // what a new worker gets (FIBER-GUIDE block 4)
const PAY_LINE_CKB = 250; // what the hub opens for a worker (engine WORKER_CHANNEL_CKB)
const password = readEnv(opsEnvFile).FIBER_SECRET_KEY_PASSWORD;
const since = (t0) => `${Math.round((Date.now() - t0) / 1000)} s`;
let failed = 0;
const check = (ok, text) => { if (!ok) failed += 1; console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${text}`); };

// A fresh folder every run: the probe is a new "worker" each time.
const dir = path.join(nodesDir, `probe-${Date.now()}`);
const pidFile = path.join(dir, 'fnn.pid');
fs.mkdirSync(path.join(dir, 'ckb'), { recursive: true });
// We keep the probe's key in memory (never printed) so its coins can be sent back at the end.
const probeKey = newCkbKeyHex();
fs.writeFileSync(path.join(dir, 'ckb', 'key'), probeKey + '\n', { mode: 0o600 });
fs.writeFileSync(path.join(dir, 'config.yml'), renderNodeConfig({
  label: 'probe (throwaway test worker)', ...PROBE,
  fiberSettings: ['disable_built_in_watchtower: true', `standalone_watchtower_rpc_url: "http://127.0.0.1:${DOOR_PORT}"`],
}));
const doorLogStart = fs.existsSync(doorLogFile) ? fs.statSync(doorLogFile).size : 0;

async function stopProbe() {
  const r = await stopOwned(pidFile);
  console.log(`  probe node ${r.stopped ? 'stopped' : r.reason}`);
}

try {
  console.log('1. Start the probe node (its watchtower is our door)');
  for (const port of Object.values(PROBE)) if (await portInUse(port)) throw new Error(`port ${port} is in use`);
  await startDetached({ exe: fnnExe, args: ['-c', 'config.yml', '-d', '.'], cwd: dir, env: { ...process.env, FIBER_SECRET_KEY_PASSWORD: password, RUST_LOG: 'info' },
    logFile: path.join(dir, 'node.log'), pidFile, what: 'fnn probe' });
  for (let i = 0; i < 120 && !(await answers(probeUrl)); i++) await sleep(1000);
  const probe = await fiber(probeUrl, 'node_info');
  const hub = await fiber(HUB, 'node_info');
  const probeAddress = addressOfLock(probe.default_funding_lock_script);
  console.log(`  probe answers, pubkey ${strip0x(probe.pubkey).slice(0, 16)}...`);

  console.log(`2. Funding wallet sends the probe ${START_COINS} CKB`);
  let t0 = Date.now();
  const funding = await fundingWallet();
  const fundTx = await sendCkb(funding.signer, [{ address: probeAddress, ckb: START_COINS }]);
  await waitCommitted(fundTx);
  while ((await onchainCkb(probe.default_funding_lock_script)) < START_COINS && Date.now() - t0 < 300_000) await sleep(2000);
  check((await onchainCkb(probe.default_funding_lock_script)) >= START_COINS, `coins on-chain after ${since(t0)}`);

  console.log(`3. Hub opens a ${PAY_LINE_CKB} CKB pay line to the probe (the probe accepts by itself)`);
  const link = await connectAndVerify({ fromUrl: HUB, toUrl: probeUrl, fromPubkey: hub.pubkey, toPubkey: probe.pubkey,
    toAddress: `/ip4/127.0.0.1/tcp/${PROBE.p2pPort}/p2p/${peerIdFromPubkey(probe.pubkey)}` });
  if (!link.ok) throw new Error(`hub and probe are not connected: ${link.lastError}`);
  t0 = Date.now();
  let opened = false;
  for (let attempt = 1; attempt <= 5 && !opened; attempt++) {
    try {
      await fiber(HUB, 'open_channel', { pubkey: strip0x(probe.pubkey), funding_amount: hex(shannons(PAY_LINE_CKB)), public: false });
      opened = true;
    } catch (e) {
      console.log(`  open try ${attempt} failed: ${String(e.message).slice(0, 200)}`);
      await sleep(3000);
      opened = (await channelsWith(HUB, probe.pubkey)).length > 0;
    }
  }
  if (!opened) throw new Error('the hub could not open the pay line');
  let ready = false;
  while (!ready && Date.now() - t0 < 15 * 60_000) {
    ready = (await channelsWith(HUB, probe.pubkey)).some(isReady) && (await channelsWith(probeUrl, hub.pubkey)).some(isReady);
    if (!ready) await sleep(2000);
  }
  check(ready, `pay line ready on both sides after ${since(t0)}`);
  if (!ready) throw new Error('pay line never became ready');
  const line = (await channelsWith(probeUrl, hub.pubkey)).find(isReady);
  console.log(`  hub can pay ${toCkb(line.remote_balance)} CKB, probe side ${toCkb(line.local_balance)} CKB`);

  console.log('4. Hub pays the probe 3 x 0.05 CKB (each payment makes the probe send watchtower updates)');
  for (let i = 1; i <= 3; i++) {
    const invoice = await fiber(probeUrl, 'new_invoice', { amount: hex(shannons('0.05')), currency: 'Fibt', description: `probe ${i}`,
      payment_preimage: '0x' + crypto.randomBytes(32).toString('hex'), hash_algorithm: 'sha256', expiry: hex(600) });
    const t = performance.now();
    let p = await fiber(HUB, 'send_payment', { invoice: invoice.invoice_address });
    while (p.status !== 'Success' && p.status !== 'Failed' && performance.now() - t < 30_000) { await sleep(25); p = await fiber(HUB, 'get_payment', { payment_hash: p.payment_hash }); }
    check(p.status === 'Success', `payment ${i}: ${p.status} in ${Math.round(performance.now() - t)} ms${p.failed_error ? ` (${p.failed_error})` : ''}`);
  }
  await sleep(3000); // let the last updates reach the door

  console.log('5. What the door passed to the watch node for this pay line');
  const lines = fs.readFileSync(doorLogFile, 'utf8').slice(doorLogStart).split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.method);
  const counts = {};
  for (const l of lines) { counts[l.method] ??= { ok: 0, failed: 0 }; counts[l.method][l.ok ? 'ok' : 'failed'] += 1; }
  for (const [method, c] of Object.entries(counts)) console.log(`  ${method.padEnd(34)} accepted ${c.ok}, rejected ${c.failed}`);
  check((counts.create_watch_channel?.ok ?? 0) >= 1, 'create_watch_channel was accepted by the watch node');
  check((counts.update_revocation?.ok ?? 0) >= 1, 'update_revocation was accepted by the watch node');
  check(!Object.values(counts).some((c) => c.failed), 'no watchtower call was rejected');

  console.log('6. Probe closes the pay line (cash out) and its coins go back to the funding wallet');
  t0 = Date.now();
  await fiber(probeUrl, 'shutdown_channel', { channel_id: line.channel_id, close_script: probe.default_funding_lock_script, fee_rate: hex(1000) });
  // Done only when the closing transaction is committed on-chain. (The first version of this
  // check looked at the address balance and was fooled: the chain index still counted a spent cell.)
  let closeTx = null;
  let committed = false;
  while (!committed && Date.now() - t0 < 10 * 60_000) {
    await sleep(3000);
    const all = (await fiber(HUB, 'list_channels', { include_closed: true })).channels;
    closeTx = all.find((c) => c.channel_id === line.channel_id)?.shutdown_transaction_hash ?? null;
    if (closeTx) committed = (await ckbRpc('get_transaction', [closeTx]))?.tx_status?.status === 'committed';
  }
  check(committed, `closing transaction committed after ${since(t0)} (${closeTx})`);
  const back = await onchainCkb(probe.default_funding_lock_script);
  console.log(`  probe has ${back} CKB on-chain (its 100 back + 0.15 earned + the rest of its start coins)`);

  await stopProbe();
  // Sweep everything the probe owns back to the funding wallet (CCC "send all": change goes to output 0).
  // A fresh chain client: the shared one remembers the 163 CKB cell it sent as unspent, but the
  // pay line has spent it since (this made the first run's sweep fail).
  const fresh = new ccc.ClientPublicTestnet();
  const signer = new ccc.SignerCkbPrivateKey(fresh, '0x' + probeKey);
  const tx = ccc.Transaction.from({ outputs: [{ lock: (await ccc.Address.fromString(funding.address, fresh)).script }], outputsData: [] });
  await tx.completeInputsAll(signer);
  await tx.completeFeeChangeToOutput(signer, 0, 1000);
  const sweep = await signer.sendTransaction(tx);
  const secs = await waitCommitted(sweep);
  console.log(`  sweep transaction ${sweep}`);
  check(secs !== null, `probe's coins sent back to the funding wallet (${secs} s)`);
} catch (e) {
  failed += 1;
  console.log(`  FAIL ${e.message}`);
  await stopProbe();
}
if (!failed) {
  // Nothing of value is left in the folder (its coins were sent back), so remove it.
  await sleep(1000);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a leftover folder is harmless */ }
}
console.log(failed ? `${failed} check(s) FAILED. The probe's folder is kept for a look: ${dir}` : 'Safety watcher end-to-end check passed.');
process.exit(failed ? 1 : 0);
