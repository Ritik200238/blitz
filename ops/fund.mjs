// Gets practice coins (testnet CKB) for the four wallets: funding wallet, hub, ai, watch.
//   - one faucet claim per address, ever: a marker file per address stops re-runs from claiming again
//   - waits until the coins really show on-chain
//   - if the faucet refuses some addresses (it limits how often one may claim), it says so and
//     moves coins from our own funding wallet to the ones left empty
//
//   - when the pay coin is a token (PAY_COIN in ops/.env): cWBTC is claimed from its faucet for the hub and
//     the AI; RUSD can only be claimed by hand, so the script says exactly where to send it
//
//   node fund.mjs                  normal run (safe to repeat)
//   node fund.mjs --retry-refused  ask the faucet again for addresses it refused last time
import fs from 'node:fs';
import path from 'node:path';
import { NODE_NAMES, rpcUrl, faucetDir } from './lib/paths.mjs';
import { readJson, writeJson } from './lib/env.mjs';
import { fiber, onchainCkb, sleep } from './lib/rpc.mjs';
import { addressOfLock, fundingWallet, sendCkb, waitCommitted } from './lib/wallet.mjs';
import { writeEnvAndState } from './write-env.mjs';
import { coinText, onchainToken, payCoin } from './lib/coins.mjs';

// BLITZ_FAUCET_URL exists only so the "faucet refused" path can be tried against a fake faucet.
const FAUCET_URL = process.env.BLITZ_FAUCET_URL || 'https://faucet-api.nervos.org/claim_events';
const CLAIM_CKB = '10000';
// What an empty wallet gets from the funding wallet when the faucet says no.
//   hub:   opens a 250 CKB pay line per worker and adds 100 CKB to each pay line an AI opens
//   ai:    500 CKB pay line to the hub + about 65 CKB the chain keeps back for change and fees
//   watch: only pays transaction fees when it has to step in for a worker
const FALLBACK_CKB = { hub: 4000, ai: 700, watch: 300 };
const WAIT_MS = 20 * 60_000;
const retryRefused = process.argv.includes('--retry-refused');

/** One faucet claim for an address, at most once. Returns { accepted, text }. */
async function claimOnce(address) {
  const marker = path.join(faucetDir, `${address}.json`);
  const before = readJson(marker);
  if (before?.accepted) return { accepted: true, text: `claimed before (${before.at})` };
  if (before && !retryRefused) return { accepted: false, text: `the faucet refused this address before (${before.at}, HTTP ${before.http}). To ask again: node fund.mjs --retry-refused` };

  // The marker is written before the request, so a crash in the middle can never lead to a second claim.
  writeJson(marker, { at: new Date().toISOString(), http: 0, accepted: false, body: 'request started, no answer recorded' });
  let http = 0;
  let body = '';
  try {
    const res = await fetch(FAUCET_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(60_000),
      body: JSON.stringify({ claim_event: { address_hash: address, amount: CLAIM_CKB } }),
    });
    http = res.status;
    body = (await res.text()).slice(0, 600);
  } catch (e) {
    body = `no answer: ${String(e.message ?? e).slice(0, 200)}`;
  }
  // A real claim answers HTTP 200 with a claimEvent record (seen in our spike logs).
  const accepted = http === 200 && body.includes('claimEvent');
  writeJson(marker, { at: new Date().toISOString(), http, accepted, body });
  return { accepted, text: accepted ? `faucet accepted the claim for ${CLAIM_CKB} CKB` : `THE FAUCET REFUSED (HTTP ${http}): ${body.slice(0, 200)}` };
}

fs.mkdirSync(faucetDir, { recursive: true });

console.log('1. Wallets');
const funding = await fundingWallet();
if (funding.created) console.log('  made the funding wallet key (in ops/.env, not shown)');
// The funding wallet goes first: it is the only one whose coins we can move ourselves, so if the
// faucet stops after one claim, this is the claim that lets us fill the others.
const wallets = [{ name: 'funding', address: funding.address, lock: funding.lock }];
for (const name of ['hub', 'ai', 'watch'].filter((n) => NODE_NAMES.includes(n))) {
  let info;
  try {
    info = await fiber(rpcUrl(name), 'node_info', undefined, { timeoutMs: 5000 });
  } catch {
    throw new Error(`${name} does not answer. Run: node start-nodes.mjs`);
  }
  wallets.push({ name, address: addressOfLock(info.default_funding_lock_script), lock: info.default_funding_lock_script });
}
for (const w of wallets) {
  w.ckb = await onchainCkb(w.lock);
  console.log(`  ${w.name.padEnd(8)} ${w.address}  now ${w.ckb} CKB`);
}

console.log('2. Faucet (one claim per address)');
for (const w of wallets) {
  if (w.ckb > 0) { w.expecting = false; console.log(`  ${w.name.padEnd(8)} already has coins, no claim needed`); continue; }
  const r = await claimOnce(w.address);
  w.expecting = r.accepted;
  console.log(`  ${w.name.padEnd(8)} ${r.text}`);
  await sleep(1500); // be gentle with the faucet
}

/** Poll until every wallet in `list` shows coins on-chain. Prints each arrival. Returns the ones still empty. */
async function waitForCoins(list, label) {
  const t0 = Date.now();
  let waiting = list.filter((w) => !(w.ckb > 0));
  if (waiting.length) console.log(`  waiting for ${label} to show on-chain: ${waiting.map((w) => w.name).join(', ')} (up to ${WAIT_MS / 60_000} min)`);
  while (waiting.length && Date.now() - t0 < WAIT_MS) {
    await sleep(5000);
    for (const w of waiting) {
      w.ckb = await onchainCkb(w.lock).catch(() => 0);
      if (w.ckb > 0) console.log(`  ${w.name.padEnd(8)} ${w.ckb} CKB on-chain after ${Math.round((Date.now() - t0) / 1000)} s`);
    }
    waiting = waiting.filter((w) => !(w.ckb > 0));
  }
  return waiting;
}

console.log('3. Wait for the faucet coins');
const late = await waitForCoins(wallets.filter((w) => w.expecting), 'faucet coins');
for (const w of late) console.log(`  ${w.name.padEnd(8)} NOT ARRIVED after ${WAIT_MS / 60_000} min. The faucet can be slow: run node fund.mjs again later (it will not claim twice).`);

console.log('4. Fill wallets the faucet did not fund');
const empty = wallets.filter((w) => w.name !== 'funding' && !(w.ckb > 0) && !w.expecting);
const fundingNow = wallets[0];
if (!empty.length) {
  console.log('  nothing to do');
} else if (!(fundingNow.ckb > 0)) {
  console.log(`  CANNOT FILL ${empty.map((w) => w.name).join(', ')}: the funding wallet has no coins either.`);
  console.log(`  Send testnet CKB to ${fundingNow.address} (https://faucet.nervos.org) or try later: node fund.mjs --retry-refused`);
} else {
  const outputs = empty.map((w) => ({ address: w.address, ckb: FALLBACK_CKB[w.name] }));
  const total = outputs.reduce((sum, o) => sum + o.ckb, 0);
  // Leave the funding wallet enough to still do its own job (163 CKB per new worker).
  if (total + 1000 > fundingNow.ckb) {
    console.log(`  CANNOT FILL: ${total} CKB needed for ${empty.map((w) => w.name).join(', ')} but the funding wallet has ${fundingNow.ckb} CKB and must keep 1000.`);
  } else {
    console.log(`  sending from the funding wallet: ${outputs.map((o, i) => `${o.ckb} CKB to ${empty[i].name}`).join(', ')}`);
    const hash = await sendCkb(funding.signer, outputs);
    const seconds = await waitCommitted(hash);
    console.log(`  transaction ${hash} ${seconds === null ? 'NOT confirmed within 5 min' : `confirmed after ${seconds} s`}`);
    await waitForCoins(empty, 'the transfer');
  }
}

console.log('5. Balances now (on-chain)');
let missing = 0;
for (const w of wallets) {
  w.ckb = await onchainCkb(w.lock);
  if (!(w.ckb > 0)) missing += 1;
  console.log(`  ${w.name.padEnd(8)} ${String(w.ckb).padStart(8)} CKB  ${w.address}`);
}

// ---- the pay coin, when it is a token ----
const coin = payCoin();
let tokenMissing = 0;
if (coin.udt) {
  console.log(`6. ${coin.symbol} for the hub (pays workers) and the AI (pays the hub)`);
  const holders = wallets.filter((w) => w.name === 'hub' || w.name === 'ai');
  for (const w of holders) {
    w.tokens = await onchainToken(w.lock, coin).catch(() => null);
    console.log(`  ${w.name.padEnd(8)} ${w.tokens === null ? 'unknown' : coinText(w.tokens)} ${coin.symbol}`);
  }
  const need = holders.filter((w) => w.tokens === 0n);
  if (coin.id === 'cwbtc') {
    for (const w of need) {
      const r = await claimTokenOnce(w.address);
      console.log(`  ${w.name.padEnd(8)} ${r.text}`);
      // The faucet allows one claim per minute from one machine (it said so in our tests): wait between.
      if (need.indexOf(w) < need.length - 1) await sleep(65_000);
    }
    if (need.length) console.log('  test tokens show on-chain about a minute later: run node status.mjs to see them.');
  } else if (need.length) {
    // RUSD's faucet cannot fill an address directly: claim with a wallet such as JoyID, then send it on
    // (fiber docs/public-nodes.md and fiber-docs quick-start/network-resources.mdx).
    console.log(`  ${coin.symbol} cannot be claimed by a script. By hand:`);
    console.log('    1. open https://testnet0815.stablepp.xyz/faucet, connect a JoyID wallet (https://testnet.joyid.dev/), claim RUSD');
    console.log('    2. from that wallet, send RUSD to:');
    for (const w of need) console.log(`         ${w.name.padEnd(4)} ${w.address}   (hub: most of it; ai: at least 5)`);
    console.log('    3. run node status.mjs to see it arrive');
  }
  tokenMissing = need.length;
}

await writeEnvAndState({ log: () => {} }).catch(() => {});
console.log(missing ? `${missing} wallet(s) still have no coins (see above).` : 'All four wallets have coins.');
if (tokenMissing) console.log(`${tokenMissing} wallet(s) have no ${coin.symbol} yet (see step 6).`);
process.exit(missing ? 1 : 0);

/**
 * One cWBTC faucet claim per address, at most once (marker file, written before the request, as claimOnce).
 * POST https://faucet-cwbtc.ckb.dev/api/claims {address}: 100 cWBTC; it refuses an address again for 10 min
 * and one machine for 1 min (its own answers in our tests, 8 Dec 2026).
 */
async function claimTokenOnce(address) {
  const marker = path.join(faucetDir, `cwbtc-${address}.json`);
  const before = readJson(marker);
  if (before?.accepted) return { accepted: true, text: `claimed before (${before.at})` };
  if (before && !retryRefused) return { accepted: false, text: `the cWBTC faucet refused this address before (${before.at}, HTTP ${before.http}). To ask again: node fund.mjs --retry-refused` };
  writeJson(marker, { at: new Date().toISOString(), http: 0, accepted: false, body: 'request started, no answer recorded' });
  let http = 0;
  let body = '';
  try {
    const res = await fetch(process.env.BLITZ_CWBTC_FAUCET_URL || 'https://faucet-cwbtc.ckb.dev/api/claims', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(60_000),
      body: JSON.stringify({ address }),
    });
    http = res.status;
    body = (await res.text()).slice(0, 600);
  } catch (e) {
    body = `no answer: ${String(e.message ?? e).slice(0, 200)}`;
  }
  const accepted = http >= 200 && http < 300;
  writeJson(marker, { at: new Date().toISOString(), http, accepted, body });
  return { accepted, text: accepted ? 'cWBTC faucet accepted the claim' : `THE cWBTC FAUCET REFUSED (HTTP ${http}): ${body.slice(0, 200)}` };
}
