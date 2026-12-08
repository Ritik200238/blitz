// Opens the demo AI's pay line to the hub and waits until both sides say it is ready.
// Same steps our spike used (stage1.py / open2.py / browser test T4): connect, then the payer
// calls open_channel with the hub's pubkey, a funding amount and public:false. The hub accepts
// by itself and adds its own 100 CKB.
// Safe to run again: if a pay line already exists it only waits for it / reports it.
// One pay line at a time: two opens at once from one node failed in our tests ("capacity not enough").
//
// The pay line is in the pay coin (PAY_COIN in ops/.env, lib/coins.mjs). For a token it is opened with
// funding_udt_type_script (fiber-docs quick-start/transfer-stablecoin.mdx); the hub accepts it by itself
// when the amount reaches its auto_accept_amount for that token (lib/node-config.mjs).
//
//   node open-ai-channel.mjs               CKB: 500 CKB. RUSD: 5 RUSD. cWBTC: 50 cWBTC.
//   node open-ai-channel.mjs --amount=800  in whole coins of the pay coin
import { rpcUrl, NODES } from './lib/paths.mjs';
import { fiber, hex, shannons, toCkb, sleep, onchainCkb, isReady, channelsWith, connectAndVerify, peerIdFromPubkey, strip0x } from './lib/rpc.mjs';
import { channelInCoin, coinText, onchainToken, payCoin, UNITS_PER_COIN } from './lib/coins.mjs';
import { writeEnvAndState } from './write-env.mjs';

const coin = payCoin();
// CKB: 500 CKB, the AI can spend about 400 of it (the chain keeps a reserve back until the pay line
// closes), which is thousands of 0.05 CKB tasks, and it is also the AI's hard spending cap.
// RUSD: $5, about 100 tasks at 5 cents. cWBTC (a test token only): 50 of the 100 a faucet claim gives.
const DEFAULT_AMOUNT = { ckb: 500, rusd: 5, cwbtc: 50 };
const amountCoins = Number(process.argv.find((a) => a.startsWith('--amount='))?.split('=')[1] ?? DEFAULT_AMOUNT[coin.id]);
const amountCkb = amountCoins;
const amountUnits = BigInt(Math.round(amountCoins * 1e8));
// A token pay line also locks CKB on each side for the pay line's own cell (185 CKB each in our token spike).
const TOKEN_LINE_CKB = 185;
// A new cell on CKB must hold about 62 CKB, so the wallet needs that much on top for its change.
const CHANGE_AND_FEE_CKB = 65;
const AI = rpcUrl('ai');
const HUB = rpcUrl('hub');

const ai = await fiber(AI, 'node_info');
const hub = await fiber(HUB, 'node_info');
const describe = (c) => `${c.state.state_name} (ours ${toCkb(c.local_balance)} / theirs ${toCkb(c.remote_balance)} ${coin.symbol})`;
// Only pay lines in the pay coin count: one left from an older coin is neither reused nor in the way.
const inCoin = (list) => list.filter((c) => channelInCoin(c, coin));
const both = async () => ({ aiSide: inCoin(await channelsWith(AI, hub.pubkey)), hubSide: inCoin(await channelsWith(HUB, ai.pubkey)) });

console.log('1. Connect the AI node to the hub');
const link = await connectAndVerify({
  fromUrl: AI, toUrl: HUB, fromPubkey: ai.pubkey, toPubkey: hub.pubkey,
  toAddress: `/ip4/127.0.0.1/tcp/${NODES.hub.p2pPort}/p2p/${peerIdFromPubkey(hub.pubkey)}`,
});
if (!link.ok) throw new Error(`the AI node and the hub do not list each other as peers: ${link.lastError}`);
console.log(`  connected (${(link.ms / 1000).toFixed(1)} s)`);

console.log('2. Open the pay line');
let t0 = Date.now();
let { aiSide } = await both();
if (aiSide.length) {
  console.log(`  a pay line already exists: ${aiSide.map(describe).join('; ')}. Not opening another.`);
} else {
  const minOpen = toCkb(hub.open_channel_auto_accept_min_ckb_funding_amount);
  const hubAdds = toCkb(hub.auto_accept_channel_ckb_funding_amount);
  const aiHas = await onchainCkb(ai.default_funding_lock_script);
  const hubHas = await onchainCkb(hub.default_funding_lock_script);
  if (coin.udt) {
    const aiTokens = await onchainToken(ai.default_funding_lock_script, coin);
    if (aiTokens < amountUnits) throw new Error(`the AI wallet has ${coinText(aiTokens)} ${coin.symbol} on-chain, needs ${amountCoins}. Send it some (README: "Paying in a dollar coin").`);
    if (aiHas < TOKEN_LINE_CKB + CHANGE_AND_FEE_CKB) throw new Error(`the AI wallet has ${aiHas} CKB on-chain, needs ${TOKEN_LINE_CKB + CHANGE_AND_FEE_CKB} for a token pay line. Run: node fund.mjs`);
    if (hubHas < TOKEN_LINE_CKB + CHANGE_AND_FEE_CKB) throw new Error(`the hub wallet has ${hubHas} CKB on-chain, needs ${TOKEN_LINE_CKB + CHANGE_AND_FEE_CKB} to accept. Run: node fund.mjs`);
  } else {
    // The docs say the default needs at least 200 CKB from the opener for the hub to accept by itself.
    if (amountCkb < minOpen + 100) throw new Error(`amount ${amountCkb} CKB is too small: the hub only accepts by itself from ${minOpen + 100} CKB`);
    if (aiHas < amountCkb + CHANGE_AND_FEE_CKB) throw new Error(`the AI wallet has ${aiHas} CKB on-chain, needs ${amountCkb + CHANGE_AND_FEE_CKB}. Run: node fund.mjs`);
    if (hubHas < hubAdds + CHANGE_AND_FEE_CKB) throw new Error(`the hub wallet has ${hubHas} CKB on-chain, needs ${hubAdds + CHANGE_AND_FEE_CKB} to accept. Run: node fund.mjs`);
  }

  // The first try can fail (seen in our tests). Retry, but only while no pay line has appeared,
  // so a slow first try can never turn into two pay lines.
  let opened = false;
  for (let attempt = 1; attempt <= 5 && !opened; attempt++) {
    t0 = Date.now();
    try {
      const r = await fiber(AI, 'open_channel', {
        pubkey: strip0x(hub.pubkey),
        funding_amount: hex(coin.udt ? amountUnits : shannons(amountCkb)),
        ...(coin.udt ? { funding_udt_type_script: coin.udt } : {}),
        public: false,
      });
      console.log(`  try ${attempt}: open_channel accepted for ${amountCoins} ${coin.symbol} (temporary id ${r.temporary_channel_id.slice(0, 18)}...)`);
      opened = true;
    } catch (e) {
      console.log(`  try ${attempt} failed: ${String(e.message).slice(0, 300)}`);
      await sleep(3000);
      opened = inCoin(await channelsWith(AI, hub.pubkey)).length > 0;
    }
  }
  if (!opened) throw new Error('open_channel failed 5 times');
}

console.log('3. Wait until both sides say ready (the funding transaction must confirm on-chain)');
let last = '';
let ready = false;
while (Date.now() - t0 < 20 * 60_000) {
  const now = await both();
  const line = `AI side: ${now.aiSide.map(describe).join('; ') || 'nothing yet'} | hub side: ${now.hubSide.map(describe).join('; ') || 'nothing yet'}`;
  if (line !== last) { last = line; console.log(`  t=${Math.round((Date.now() - t0) / 1000)}s  ${line}`); }
  if (now.aiSide.some(isReady) && now.hubSide.some(isReady)) { ready = true; break; }
  await sleep(2000);
}
if (!ready) {
  // Show what the node says about pay lines that are stuck or failed while opening.
  const pending = await fiber(AI, 'list_channels', { only_pending: true }).catch(() => ({ channels: [] }));
  for (const c of pending.channels) console.log(`  still pending/failed on the AI side: ${c.state.state_name} ${JSON.stringify(c.state.state_flags ?? '')} ${c.failure_detail ?? ''}`);
  console.log('NOT READY after 20 min. Check: node status.mjs and ops/nodes/ai/node.log');
  process.exit(1);
}
console.log(`READY on both sides after ${Math.round((Date.now() - t0) / 1000)} s (counted from this run's start or its open_channel call)`);
const done = (await both()).aiSide.find(isReady);
console.log(`  pay line ${done.channel_id}`);
console.log(`  AI can spend ${toCkb(done.local_balance)} ${coin.symbol}, hub side holds ${toCkb(done.remote_balance)} ${coin.symbol}, funding tx ${String(done.channel_outpoint).slice(0, 66)}`);
await writeEnvAndState({ log: (l) => console.log(`  ${l}`) });
process.exit(0);
