// D2: one payment to a Blitz worker through the PUBLIC Fiber network, from a node that has no pay line with us.
//
//   outside node --(its own channel)--> a public testnet node we do not run --(public channel)--> our hub
//                --(the worker's private pay line)--> the worker
//
// The payer is our normal AI kit (ai/src/cli.ts), unchanged, pointed at the outside node with AI_RPC_URL. It
// finds the route by itself: send_payment with the invoice and the last-hop hint Blitz hands every payer.
//
// Steps. Each one checks first and skips what is already done (a channel still opening counts as there), so running
// it again does not open a second channel or send a second top-up while one is on its way:
//   1. The outside node: ops/nodes/outside (RPC 127.0.0.1:8497, P2P 8498), a fresh random key, the same
//      official testnet config as our other nodes. Started in the background (stop: node public-route.mjs --stop).
//   2. Coins for it: CKB from our funding wallet, cWBTC from the public cWBTC faucet (one claim per address).
//   3. Our hub opens a PUBLIC cWBTC channel to the public node, then moves a small amount to the public node's
//      side with a keysend. A channel we open holds money only on our side, so the public node cannot forward
//      anything to us until it has some. That is "inbound liquidity": on mainnet it is bought, or the other
//      node opens the channel. Here it is 100,000 test points (no value), topped up again by a run that finds
//      less than half of it left. Before opening, it checks that our hub keeps enough plain CKB and cWBTC for
//      people's pay lines, and it never locks more than 20 cWBTC in this channel.
//   4. The outside node opens its own channel to the public node (private: a payer does not need to be public).
//   5. It asks a yes/no question with the kit (as our demo AI, from ai/.env), pays whoever answers (with nobody
//      online that is our labelled demo robot), and prints the hashes, the fees, and the route as the balances
//      on both sides show it (fnn v0.10.1's get_payment lists no route for a finished payment).
//
//   node public-route.mjs              all steps
//   node public-route.mjs --stop       stop the outside node
//
// Testnet only. The public node is the most connected node that accepts cWBTC in the graph our hub saw on
// 12 Dec 2026 (graph_nodes: udt_cfg_infos; graph_channels: 8 of its channels are cWBTC). --via=<pubkey>@<address>
// picks another one.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { nodesDir, fnnExe, opsEnvFile, rpcUrl, repoRoot } from './lib/paths.mjs';
import { readEnv } from './lib/env.mjs';
import { renderNodeConfig, newCkbKeyHex } from './lib/node-config.mjs';
import { ownedPid, startDetached, portInUse, stopOwned } from './lib/proc.mjs';
import { fiber, answers, sleep, hex, strip0x, samePubkey, isReady, channelsWith, onchainCkb, hasPeer, ckbRpc } from './lib/rpc.mjs';
import { addressOfLock, fundingWallet, sendCkb, waitCommitted } from './lib/wallet.mjs';
import { COINS, channelInCoin, onchainToken, coinText } from './lib/coins.mjs';

const COIN = COINS.cwbtc;
const NAME = 'outside';
const RPC_PORT = 8497;
const P2P_PORT = 8498;
const DIR = path.join(nodesDir, NAME);
const RPC = `http://127.0.0.1:${RPC_PORT}`;
const HUB = rpcUrl('hub');

const flag = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? fallback;
const VIA = flag('via', '0x02b6d4e3ab86a2ca2fad6fae0ecb2e1e559e0b911939872a90abdda6d20302be71@/ip4/18.162.235.225/tcp/8119/p2p/QmXen3eUHhywmutEzydCsW4hXBoeVmdET2FJvMX69XJ1Eo');
const [VIA_PUBKEY, VIA_ADDRESS] = [VIA.slice(0, VIA.indexOf('@')), VIA.slice(VIA.indexOf('@') + 1)];
// Points moved to the public node's side of our hub's channel: about 330 yes/no answers' worth.
const INBOUND_UNITS = BigInt(flag('inbound', '100000'));
// The outside node needs CKB for its channel's own cell (about 185) plus change and fees.
const OUTSIDE_CKB = 400;
// Never lock more than this in one channel to the public node, whatever amount it asks for.
const MAX_FUNDING_UNITS = 2_000_000_000n; // 20 cWBTC
// Our hub must keep this much plain CKB after opening (the engine pauses new pay lines below 250: onboarding.ts
// HUB_NEEDS_PLAIN_CKB), plus about 200 for this channel's own cell and fee.
const HUB_KEEPS_PLAIN_CKB = 250 + 200;
// And this much cWBTC on top of the channel, for people's pay lines.
const HUB_KEEPS_UNITS = 1_000_000_000n; // 10 cWBTC
const pidFile = path.join(DIR, 'fnn.pid');
const logFile = path.join(DIR, 'node.log');

const say = (s) => console.log(s);
const step = (n, s) => say(`\n${n}. ${s}`);

if (process.argv.includes('--stop')) {
  const r = await stopOwned(pidFile);
  say(r.stopped ? `stopped the outside node (PID ${r.pid})` : `the outside node: ${r.reason}`);
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------------------------
step(1, 'The outside node');
fs.mkdirSync(path.join(DIR, 'ckb'), { recursive: true });
const keyFile = path.join(DIR, 'ckb', 'key');
if (!fs.existsSync(keyFile)) {
  if (fs.existsSync(path.join(DIR, 'fiber'))) throw new Error(`${DIR} has node data but no ckb/key: not making a new key over it`);
  fs.writeFileSync(keyFile, newCkbKeyHex() + '\n', { mode: 0o600, flag: 'wx' }); // fnn encrypts it on first start
  say('  new random key (not shown)');
}
const configFile = path.join(DIR, 'config.yml');
if (!fs.existsSync(configFile)) fs.writeFileSync(configFile, renderNodeConfig({ label: NAME, rpcPort: RPC_PORT, p2pPort: P2P_PORT }), { flag: 'wx' });
if (!ownedPid(pidFile)) {
  for (const port of [RPC_PORT, P2P_PORT]) if (await portInUse(port)) throw new Error(`port ${port} is used by another program`);
  const password = readEnv(opsEnvFile).FIBER_SECRET_KEY_PASSWORD;
  if (!password) throw new Error('no node password in ops/.env: run setup-nodes.mjs first');
  const pid = await startDetached({ exe: fnnExe, args: ['-c', 'config.yml', '-d', '.'], cwd: DIR, env: { ...process.env, FIBER_SECRET_KEY_PASSWORD: password, RUST_LOG: 'info' }, logFile, pidFile, what: 'fnn outside' });
  say(`  started (PID ${pid}), log: ${logFile}`);
}
for (let t0 = Date.now(); !(await answers(RPC)); await sleep(1000)) if (Date.now() - t0 > 120_000) throw new Error(`the outside node did not answer. Look at ${logFile}`);
const outside = await fiber(RPC, 'node_info');
const hubInfo = await fiber(HUB, 'node_info');
const outsideLock = outside.default_funding_lock_script;
const outsideAddress = addressOfLock(outsideLock);
say(`  pubkey ${strip0x(outside.pubkey)}\n  address ${outsideAddress}`);

// ---------------------------------------------------------------------------------------------------------------
step(2, 'Coins for the outside node');
const outsideChannel = async () => (await channelsWith(RPC, VIA_PUBKEY)).find((c) => channelInCoin(c, COIN));
if (await findToVia(RPC, false)) {
  say('  skipped: it already has a channel (ready or opening)');
} else {
  if ((await onchainCkb(outsideLock)) < OUTSIDE_CKB) {
    const { signer } = await fundingWallet();
    const tx = await sendCkb(signer, [{ address: outsideAddress, ckb: OUTSIDE_CKB }]);
    say(`  ${OUTSIDE_CKB} CKB from our funding wallet: ${tx}`);
    if ((await waitCommitted(tx)) === null) throw new Error('the CKB did not arrive within 5 minutes');
  }
  if ((await onchainToken(outsideLock, COIN)) === 0n) {
    const res = await fetch('https://faucet-cwbtc.ckb.dev/api/claims', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: outsideAddress }), signal: AbortSignal.timeout(60_000) });
    say(`  cWBTC faucet: HTTP ${res.status} ${(await res.text()).slice(0, 160)}`);
    if (!res.ok) throw new Error('the cWBTC faucet refused; it allows one claim per address every 10 minutes');
    for (let t0 = Date.now(); (await onchainToken(outsideLock, COIN)) === 0n; await sleep(5000)) if (Date.now() - t0 > 10 * 60_000) throw new Error('the cWBTC did not arrive within 10 minutes');
  }
  say(`  on-chain: ${await onchainCkb(outsideLock)} CKB and ${coinText(await onchainToken(outsideLock, COIN))} cWBTC`);
}

// ---------------------------------------------------------------------------------------------------------------
/** Connect a node to the public node and wait until it lists it as a peer. */
async function connectVia(url) {
  for (let i = 0; i < 12 && !(await hasPeer(url, VIA_PUBKEY)); i++) {
    if (i % 4 === 0) await fiber(url, 'connect_peer', { address: VIA_ADDRESS, save: true }).catch(() => {});
    await sleep(2500);
  }
  if (!(await hasPeer(url, VIA_PUBKEY))) throw new Error(`could not connect to the public node ${VIA_ADDRESS}`);
}

/** All pages of a graph list (graph_nodes / graph_channels), following last_cursor. */
async function graphAll(url, method, key) {
  const all = [];
  let after;
  for (let page = 0; page < 100; page++) {
    const r = await fiber(url, method, { limit: '0x1f4', ...(after ? { after } : {}) });
    all.push(...(r[key] ?? []));
    if (!r[key]?.length || r[key].length < 500 || !r.last_cursor) break;
    after = r.last_cursor;
  }
  return all;
}

/** The amount the public node accepts a cWBTC channel from (its auto_accept_amount), never below 10 cWBTC. */
async function viaMinimum() {
  const node = (await graphAll(HUB, 'graph_nodes', 'nodes')).find((n) => samePubkey(n.pubkey, VIA_PUBKEY));
  const cfg = node?.udt_cfg_infos?.find((u) => strip0x(u.script.args) === strip0x(COIN.udt.args));
  if (!cfg) throw new Error('the public node does not list cWBTC among the tokens it accepts');
  if (cfg.auto_accept_amount == null) throw new Error('the public node does not accept cWBTC channels by itself (no auto_accept_amount)');
  const min = BigInt(cfg.auto_accept_amount);
  if (min > MAX_FUNDING_UNITS) throw new Error(`the public node wants at least ${coinText(min)} cWBTC per channel; this script locks at most ${coinText(MAX_FUNDING_UNITS)}`);
  return min > 1_000_000_000n ? min : 1_000_000_000n;
}

/**
 * A cWBTC channel from `url` to the public node: ready, or still opening. fnn v0.10.1 lists a channel we opened
 * only once the other side has answered; before that it is in list_channels({ only_pending: true }) only
 * (open-ai-channel.mjs looks there too). An open that failed for good does not count.
 */
async function findToVia(url, isPublic) {
  const mine = (c) => samePubkey(c.pubkey, VIA_PUBKEY) && channelInCoin(c, COIN) && (c.is_public ?? isPublic) === isPublic;
  const open = (await channelsWith(url, VIA_PUBKEY)).filter(mine);
  const pending = ((await fiber(url, 'list_channels', { only_pending: true }).catch(() => ({ channels: [] }))).channels ?? []).filter(
    (c) => mine(c) && !c.failure_detail && !/closed/i.test(c.state?.state_name ?? ''),
  );
  return open.find(isReady) ?? open[0] ?? pending[0] ?? null;
}

/** Plain CKB (cells with no type and no data) under a lock: the only CKB that can fund a channel. */
async function plainCkb(lock) {
  const r = await ckbRpc('get_cells_capacity', [{ script: lock, script_type: 'lock', filter: { script_len_range: ['0x0', '0x1'], output_data_len_range: ['0x0', '0x1'] } }]);
  return r ? Number(BigInt(r.capacity)) / 1e8 : 0;
}

/** Open a cWBTC channel from `url` to the public node (if there is none) and wait until it is ready. */
async function channelToVia(url, label, isPublic, guard) {
  let ch = await findToVia(url, isPublic);
  if (!ch) {
    await connectVia(url);
    const amount = await viaMinimum();
    if (guard) await guard(amount);
    const r = await fiber(url, 'open_channel', { pubkey: VIA_PUBKEY, funding_amount: hex(amount), public: isPublic, funding_udt_type_script: COIN.udt, tlc_fee_proportional_millionths: '0x0' });
    say(`  ${label}: opening a ${isPublic ? 'public' : 'private'} ${coinText(amount)} cWBTC channel (${r.temporary_channel_id})`);
  } else if (!isReady(ch)) {
    say(`  ${label}: a channel is already opening (${ch.state?.state_name}); waiting for it instead of opening another`);
  }
  for (let t0 = Date.now(); !((ch = await findToVia(url, isPublic)) && isReady(ch)); await sleep(5000)) {
    if (Date.now() - t0 > 15 * 60_000) throw new Error(`${label}: the channel was not ready after 15 minutes (state ${ch?.state?.state_name ?? 'none'}). Running this again waits for it; it does not open another`);
  }
  say(`  ${label}: ready. Funding transaction ${ch.channel_outpoint.slice(0, 66)}`);
  return ch;
}

step(3, 'Our hub: a public channel to the public node, with some balance on its side');
await connectVia(HUB);
let hubLine = await channelToVia(HUB, 'hub', true, async (amount) => {
  const lock = hubInfo.default_funding_lock_script;
  const [ckb, units] = [await plainCkb(lock), await onchainToken(lock, COIN)];
  if (ckb < HUB_KEEPS_PLAIN_CKB) throw new Error(`our hub has ${ckb} plain CKB; it needs ${HUB_KEEPS_PLAIN_CKB} so people's pay lines keep opening`);
  if (units < amount + HUB_KEEPS_UNITS) throw new Error(`our hub has ${coinText(units)} cWBTC; it needs ${coinText(amount + HUB_KEEPS_UNITS)} so people's pay lines keep opening`);
});
// A top-up still on its way shows as money in flight: wait for it rather than send a second one.
for (let t0 = Date.now(); BigInt(hubLine.offered_tlc_balance ?? '0x0') > 0n; await sleep(2000)) {
  if (Date.now() - t0 > 120_000) throw new Error('a payment on our hub\'s public channel is still in flight after 2 minutes; run this again later');
  hubLine = (await channelsWith(HUB, VIA_PUBKEY)).find((c) => c.channel_id === hubLine.channel_id);
}
if (BigInt(hubLine.remote_balance) < INBOUND_UNITS / 2n) {
  const sent = await fiber(HUB, 'send_payment', { target_pubkey: VIA_PUBKEY, amount: hex(INBOUND_UNITS), keysend: true, udt_type_script: COIN.udt });
  let p = sent;
  for (let t0 = Date.now(); p.status !== 'Success' && p.status !== 'Failed' && Date.now() - t0 < 60_000; await sleep(500)) p = await fiber(HUB, 'get_payment', { payment_hash: sent.payment_hash });
  if (p.status !== 'Success') throw new Error(`moving balance to the public node: ${p.failed_error ?? p.status} (${sent.payment_hash}). Running this again first waits for anything still in flight`);
  say(`  moved ${INBOUND_UNITS} points to the public node's side (keysend ${p.payment_hash})`);
  hubLine = (await channelsWith(HUB, VIA_PUBKEY)).find((c) => c.channel_id === hubLine.channel_id);
}
say(`  hub side ${BigInt(hubLine.local_balance)} / public node side ${BigInt(hubLine.remote_balance)} points`);

step(4, "The outside node's own channel to the public node");
await channelToVia(RPC, 'outside', false);
if ((await channelsWith(RPC, hubInfo.pubkey)).length) throw new Error('the outside node has a channel with our hub: this would not prove anything');

// The outside node learns the hub's public channel from gossip. Wait until its graph has it.
for (let t0 = Date.now(); ; await sleep(5000)) {
  if ((await graphAll(RPC, 'graph_channels', 'channels')).some((c) => c.channel_outpoint === hubLine.channel_outpoint)) break;
  if (Date.now() - t0 > 10 * 60_000) throw new Error("after 10 minutes the outside node's map of the network still does not show our hub's public channel");
}
say("  the outside node's map of the network shows our hub's public channel");

// ---------------------------------------------------------------------------------------------------------------
step(5, 'Ask a real question with the AI kit, paid from the outside node');
// fnn v0.10.1's get_payment does not list the route of a finished payment, so the route is shown by what it moved:
// the outside node's only channel, and our hub's public channel, read before and after.
const lineOf = async (url, id) => (await channelsWith(url, VIA_PUBKEY)).find((c) => c.channel_id === id);
const outsideBefore = await outsideChannel();
const hubBefore = await lineOf(HUB, hubLine.channel_id);
const env = { ...process.env, AI_RPC_URL: RPC, AI_COIN: 'cwbtc', AI_MAX_FEE: '0.00000010' };
delete env.FIBER_SECRET_KEY_PASSWORD;
const question = flag('question', 'Would a stranger find this shop sign friendly: "Fresh bread, baked at dawn"?');
const kit = spawnSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'src/cli.ts', question, '--type', 'yes_no', '--max', '0.000003', '--json'], { cwd: path.join(repoRoot, 'ai'), env, encoding: 'utf8', timeout: 10 * 60_000 });
const out = kit.stdout ?? '';
const json = out.slice(out.lastIndexOf('\n{') + 1);
say((out.slice(0, out.length - json.length) + (kit.stderr ?? '')).trim().split('\n').map((l) => `  | ${l}`).join('\n'));
let result;
try {
  result = JSON.parse(json);
} catch {
  throw new Error('the kit did not finish with a JSON result');
}
if (!result.ok) throw new Error(`the kit did not get a paid answer: ${result.message ?? 'no message'}`);

// The payment's route as the outside node itself reports it.
const engineUrl = process.env.BLITZ_ENGINE_URL || 'http://127.0.0.1:8460';
for (const id of result.receipts ?? []) {
  const r = await (await fetch(`${engineUrl}/api/receipts/${id}`)).json();
  const hash = r.proof?.paymentHash;
  if (!hash) throw new Error(`receipt ${id} has no payment hash`);
  const p = await fiber(RPC, 'get_payment', { payment_hash: hash });
  say(`\n  receipt ${id}\n  payment hash ${hash}\n  status ${p.status}: ${r.payment?.amount} points to the worker + ${BigInt(p.fee)} in routing fees (all hops)`);
}

// Each side writes its new balance when the payment's last message reaches it, a moment apart: wait for both.
const settled = (before, now) => now && BigInt(now.local_balance) !== BigInt(before.local_balance) && BigInt(now.offered_tlc_balance) === 0n && BigInt(now.received_tlc_balance) === 0n;
let outsideAfter;
let hubAfter;
for (let t0 = Date.now(); !(settled(outsideBefore, (outsideAfter = await outsideChannel())) && settled(hubBefore, (hubAfter = await lineOf(HUB, hubLine.channel_id)))); await sleep(500)) {
  if (Date.now() - t0 > 60_000) break;
}
const sentOut = BigInt(outsideBefore.local_balance) - BigInt(outsideAfter.local_balance);
const cameIn = BigInt(hubAfter.local_balance) - BigInt(hubBefore.local_balance);
say(`\n  The route, from the balances on both sides:`);
say(`    outside node -> public node   ${sentOut} points left the outside node's only channel (${outsideAfter.channel_outpoint.slice(0, 18)}...)`);
say(`    public node  -> our hub       ${cameIn} points arrived on our hub's public channel (${hubAfter.channel_outpoint.slice(0, 18)}...)`);
say(`    our hub      -> the worker    over the worker's private pay line, as with every payment`);
say(`    the public node kept ${sentOut - cameIn} as its routing fee`);
if (cameIn <= 0n || sentOut <= cameIn) throw new Error('the balances do not show a payment through the public node');
