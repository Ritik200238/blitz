// Writes the two files the other parts of Blitz read:
//   engine/.env            settings for the engine (holds secrets; git-ignored)
//   ops/nodes/state.json   NON-secret facts about the nodes (pubkeys, addresses, URLs)
// Run it any time; start-nodes.mjs and open-ai-channel.mjs also call it. It only fills in what
// it owns and keeps every other line of engine/.env as it was.
import { channelInCoin, payCoin } from './lib/coins.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { NODES, NODE_NAMES, rpcUrl, engineEnvFile, stateFile, opsEnvFile, doorUrl, DOOR_PORT, CKB_RPC_URL, repoRoot } from './lib/paths.mjs';
import { readEnv, upsertEnv, writeJson, readJson } from './lib/env.mjs';
import { fiber, peerIdFromPubkey, strip0x, isReady, toCkb, samePubkey } from './lib/rpc.mjs';
import { addressOfLock, fundingWallet } from './lib/wallet.mjs';

/** Everything non-secret we know about one node, or null when its RPC does not answer. */
async function describeNode(name) {
  let info;
  try {
    info = await fiber(rpcUrl(name), 'node_info', undefined, { timeoutMs: 5000 });
  } catch {
    return null;
  }
  const pubkey = strip0x(info.pubkey);
  const peerId = peerIdFromPubkey(pubkey);
  // When the node announces an address it prints its own peer id; ours must agree with it.
  const announced = info.addresses?.map((a) => a.match(/\/p2p\/([A-Za-z0-9]+)$/)?.[1]).find(Boolean);
  if (announced && announced !== peerId) throw new Error(`${name}: the node says its peer id is ${announced}, we worked out ${peerId}`);
  const { p2pPort } = NODES[name];
  return {
    rpcUrl: rpcUrl(name),
    pubkey, // 66 hex characters, no 0x
    peerId,
    // Native nodes dial the first, browsers dial the second (the P2P port also speaks WebSocket).
    p2pAddr: `/ip4/127.0.0.1/tcp/${p2pPort}/p2p/${peerId}`,
    wsAddr: `/ip4/127.0.0.1/tcp/${p2pPort}/ws/p2p/${peerId}`,
    ckbAddress: addressOfLock(info.default_funding_lock_script),
    lockScript: info.default_funding_lock_script,
    version: info.version,
    // Hub facts the money builder needs when it opens a worker's pay line.
    autoAcceptMinCkb: toCkb(info.open_channel_auto_accept_min_ckb_funding_amount),
    autoAcceptFundCkb: toCkb(info.auto_accept_channel_ckb_funding_amount),
    forwardFeeMillionths: Number(BigInt(info.tlc_fee_proportional_millionths)),
  };
}

/** The AI -> hub pay line as the AI node sees it (null when there is none yet). */
async function describeAiChannel(nodes, coin) {
  if (!nodes.ai || !nodes.hub) return null;
  try {
    const { channels } = await fiber(nodes.ai.rpcUrl, 'list_channels', { include_closed: false });
    const c = channels.find((ch) => samePubkey(ch.pubkey, nodes.hub.pubkey) && channelInCoin(ch, coin));
    if (!c) return null;
    // Sides in whole coins of the pay coin (CKB for a CKB pay line).
    return { channelId: c.channel_id, coin: coin.id, state: c.state.state_name, ready: isReady(c), public: c.is_public,
      aiSide: toCkb(c.local_balance), hubSide: toCkb(c.remote_balance), fundingOutpoint: c.channel_outpoint };
  } catch {
    return null;
  }
}

export async function writeEnvAndState({ log = console.log } = {}) {
  const previous = readJson(stateFile);
  const nodes = {};
  const down = [];
  for (const name of NODE_NAMES) {
    const now = await describeNode(name);
    // A node that is down keeps its last known facts (they do not change), marked as not answering.
    nodes[name] = now ? { ...now, answering: true } : previous?.nodes?.[name] ? { ...previous.nodes[name], answering: false } : null;
    if (!now) down.push(name);
  }
  if (!nodes.hub) throw new Error('the hub does not answer and nothing is known about it yet. Run: node start-nodes.mjs');

  // The funding wallet is made here on first use, so read ops/.env only after that.
  const funding = await fundingWallet();
  const settings = readEnv(opsEnvFile);
  const coin = payCoin();

  // On a real server the browser dials the public WSS address instead (README, "NOT TESTED on a real server").
  const hubWsAddr = settings.HUB_DOMAIN ? `/dns4/${settings.HUB_DOMAIN}/tcp/443/wss/p2p/${nodes.hub.peerId}` : nodes.hub.wsAddr;
  const publicDoorUrl = settings.WATCH_DOOR_PUBLIC_URL || doorUrl;

  // engine/.env: start from the example so the engine's other settings and comments are there.
  if (!fs.existsSync(engineEnvFile)) {
    const example = path.join(repoRoot, 'engine', '.env.example');
    fs.writeFileSync(engineEnvFile, fs.existsSync(example) ? fs.readFileSync(example, 'utf8') : '', { mode: 0o600 });
  }
  const current = readEnv(engineEnvFile);
  upsertEnv(engineEnvFile, {
    HUB_RPC_URL: nodes.hub.rpcUrl,
    HUB_PUBKEY: nodes.hub.pubkey,
    HUB_WS_ADDR: hubWsAddr,
    WATCH_DOOR_URL: publicDoorUrl,
    AI_RPC_URL: rpcUrl('ai'),
    AI_P2P_ADDR: nodes.ai?.p2pAddr ?? '',
    CKB_RPC_URL,
    // The coin everything is paid in (lib/coins.mjs). The screens and the AI get the same one below.
    PAY_COIN: coin.id,
    FUNDING_PRIVATE_KEY: settings.FUNDING_PRIVATE_KEY,
    // Made once and then kept: changing it on every refresh would lock the admin out.
    ADMIN_PASSWORD: current.ADMIN_PASSWORD || crypto.randomBytes(18).toString('base64url'),
    // Shared with the screens (app/.env.local, below): proves a caller address came from our own proxy.
    ENGINE_PROXY_SECRET: current.ENGINE_PROXY_SECRET || crypto.randomBytes(32).toString('base64url'),
    // The public address, when there is one: invite links and alerts point here.
    ...(process.env.BLITZ_APP_URL ? { SITE_URL: process.env.BLITZ_APP_URL } : {}),
  });
  // The screens need the same secret. On Vercel set it as an environment variable instead.
  const appEnvFile = process.env.BLITZ_OPS_HOME ? path.join(path.dirname(engineEnvFile), 'app.env') : path.join(repoRoot, 'app', '.env.local');
  // NEXT_PUBLIC_PAY_COIN is read when the screens are built: restart `npm run dev` (or rebuild) after a change.
  upsertEnv(appEnvFile, { ENGINE_PROXY_SECRET: readEnv(engineEnvFile).ENGINE_PROXY_SECRET, NEXT_PUBLIC_PAY_COIN: coin.id });
  // The demo AI pays in the same coin. ai/.env is made by hand (it holds the AI's key), so only update it.
  const aiEnvFile = path.join(repoRoot, 'ai', '.env');
  if (!process.env.BLITZ_OPS_HOME && fs.existsSync(aiEnvFile)) upsertEnv(aiEnvFile, { AI_COIN: coin.id });

  const state = {
    note: 'Non-secret facts about the local Fiber nodes. Written by ops/write-env.mjs. Keys and passwords are never in this file.',
    writtenAt: new Date().toISOString(),
    network: 'testnet (practice money)',
    payCoin: coin.id,
    ckbRpcUrl: CKB_RPC_URL,
    nodes,
    hubWsAddr,
    fundingWallet: { ckbAddress: funding.address, lockScript: funding.lock },
    watchDoor: { url: publicDoorUrl, localWsUrl: doorUrl, localHttpUrl: `http://127.0.0.1:${DOOR_PORT}`, forwardsTo: 'watch node RPC, watchtower methods only' },
    aiChannel: await describeAiChannel(nodes, coin),
  };
  writeJson(stateFile, state);

  log(`wrote ${engineEnvFile} and ${appEnvFile} (secrets inside, git-ignored)`);
  log(`wrote ${stateFile}`);
  if (down.length) log(`note: not answering right now: ${down.join(', ')}`);
  return state;
}

// Run directly: node write-env.mjs
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const state = await writeEnvAndState();
  for (const [name, n] of Object.entries(state.nodes)) {
    if (n) console.log(`  ${name.padEnd(5)} pubkey ${n.pubkey}  ${n.ckbAddress}${n.answering ? '' : '  (not answering)'}`);
    else console.log(`  ${name.padEnd(5)} unknown (never answered)`);
  }
  console.log(`  HUB_WS_ADDR ${state.hubWsAddr}`);
  console.log(`  funding wallet ${state.fundingWallet.ckbAddress}`);
  process.exit(0);
}
