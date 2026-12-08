// Shows what is running and what each wallet holds. Read-only: it changes nothing.
//   node status.mjs          readable text
//   node status.mjs --json   the same facts as JSON (no secrets)
import { NODES, NODE_NAMES, rpcUrl, pidFile, doorPidFile, DOOR_PORT, opsEnvFile } from './lib/paths.mjs';
import { readEnv } from './lib/env.mjs';
import { fiber, onchainCkb, toCkb, strip0x, peerIdFromPubkey } from './lib/rpc.mjs';
import { ownedPid, portInUse } from './lib/proc.mjs';
import { addressOfLock, fundingWallet } from './lib/wallet.mjs';
import { COINS, coinText, onchainToken, payCoin, sameScript } from './lib/coins.mjs';

const coin = payCoin();
const symbolOf = (udt) => Object.values(COINS).find((c) => sameScript(c.udt, udt ?? null))?.symbol ?? 'unknown token';

const asJson = process.argv.includes('--json');
const out = { at: new Date().toISOString(), payCoin: coin.id, nodes: {}, door: null, fundingWallet: null };
const balance = async (lock) => onchainCkb(lock).catch((e) => `unknown (${String(e.message).slice(0, 80)})`);

for (const name of NODE_NAMES) {
  const node = { pid: ownedPid(pidFile(name)), rpcPort: NODES[name].rpcPort, p2pPort: NODES[name].p2pPort, answering: false };
  out.nodes[name] = node;
  try {
    const info = await fiber(rpcUrl(name), 'node_info', undefined, { timeoutMs: 5000 });
    node.answering = true;
    node.version = info.version;
    node.pubkey = strip0x(info.pubkey);
    node.peerId = peerIdFromPubkey(info.pubkey);
    node.ckbAddress = addressOfLock(info.default_funding_lock_script);
    node.onchainCkb = await balance(info.default_funding_lock_script);
    if (coin.udt) node.onchainCoin = await onchainToken(info.default_funding_lock_script, coin).then(coinText).catch((e) => `unknown (${String(e.message).slice(0, 80)})`);
    node.peers = (await fiber(rpcUrl(name), 'list_peers')).peers.map((p) => ({ pubkey: strip0x(p.pubkey), address: p.address }));
    node.channels = (await fiber(rpcUrl(name), 'list_channels', { include_closed: false })).channels.map((c) => ({
      channelId: c.channel_id, peer: strip0x(c.pubkey), state: c.state.state_name, public: c.is_public, enabled: c.enabled,
      // Amounts are in the pay line's own coin (CKB, or the token it was opened with).
      coin: symbolOf(c.funding_udt_type_script), local: toCkb(c.local_balance), remote: toCkb(c.remote_balance),
    }));
  } catch (e) {
    node.error = String(e.message ?? e).slice(0, 200);
  }
}

out.door = { pid: ownedPid(doorPidFile), port: DOOR_PORT, listening: await portInUse(DOOR_PORT) };
if (readEnv(opsEnvFile).FUNDING_PRIVATE_KEY) {
  const w = await fundingWallet();
  out.fundingWallet = { ckbAddress: w.address, onchainCkb: await balance(w.lock) };
}

if (asJson) {
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

// Who is who, so peer and pay line lists read as names instead of long keys.
const known = Object.fromEntries(Object.entries(out.nodes).filter(([, n]) => n.pubkey).map(([name, n]) => [n.pubkey, name]));
const who = (pubkey) => known[pubkey] ?? `${pubkey.slice(0, 12)}...`;

for (const [name, n] of Object.entries(out.nodes)) {
  console.log(`${name.toUpperCase()}  (${NODES[name].role})`);
  console.log(`  process   ${n.pid ? `PID ${n.pid}` : 'not started by these scripts'}   RPC 127.0.0.1:${n.rpcPort}   P2P ${n.p2pPort}`);
  if (!n.answering) { console.log(`  node_info does not answer${n.error ? `: ${n.error}` : ''}\n`); continue; }
  console.log(`  node_info version ${n.version}   pubkey ${n.pubkey}`);
  console.log(`            peer id ${n.peerId}`);
  console.log(`  on-chain  ${n.onchainCkb} CKB${n.onchainCoin !== undefined ? ` and ${n.onchainCoin} ${coin.symbol}` : ''} at ${n.ckbAddress}`);
  const ours = n.peers.filter((p) => known[p.pubkey]).map((p) => who(p.pubkey));
  console.log(`  peers     ${n.peers.length} connected${ours.length ? ` (ours: ${ours.join(', ')})` : ''}${n.peers.length - ours.length ? `, ${n.peers.length - ours.length} other testnet node(s)` : ''}`);
  if (!n.channels.length) console.log('  pay lines none');
  for (const c of n.channels) {
    console.log(`  pay line  with ${who(c.peer)}: ${c.state}${c.enabled === false ? ' (disabled)' : ''}, ${c.public ? 'public' : 'private'}, ours ${c.local} / theirs ${c.remote} ${c.coin}`);
  }
  console.log('');
}
console.log(`PAY COIN  ${coin.symbol} (PAY_COIN in ops/.env)`);
console.log(`SAFETY WATCHER DOOR  ${out.door.pid ? `PID ${out.door.pid}` : 'not started by these scripts'}   127.0.0.1:${out.door.port} ${out.door.listening ? 'listening' : 'NOT listening'}`);
console.log(out.fundingWallet
  ? `FUNDING WALLET  ${out.fundingWallet.onchainCkb} CKB on-chain at ${out.fundingWallet.ckbAddress}`
  : 'FUNDING WALLET  not created yet (node fund.mjs makes it)');
process.exit(0);
