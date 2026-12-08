// Creates everything the three Fiber nodes need, once:
//   ops/bin/fnn(.exe)            the node program, v0.10.1
//   ops/.env                     a random node password (FIBER_SECRET_KEY_PASSWORD)
//   ops/nodes/{hub,watch,ai,demo}/  config.yml + ckb/key (a fresh random CKB key each);
//                                the demo node also gets fiber/sk so the demo worker can sign in
// Safe to run again: it never replaces an existing key, config or password, and never prints one.
// Node names make only those (`node setup-nodes.mjs watch` on the safety watcher's own server).
//
// Options (only matter when a node's config.yml is first written):
//   --p2p-bind=0.0.0.0           the hub's P2P listener address (default 127.0.0.1, one PC)
//   --hub-domain=fiber.example.com   adds /dns4/<domain>/tcp/443/wss to the hub's announced_addrs
//                                    (real server with Nginx; see README "NOT TESTED on a real server")
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { NODES, NODE_NAMES, nodeDir, nodesDir, opsEnvFile, fnnExe, pickNodes } from './lib/paths.mjs';
import { readEnv, upsertEnv } from './lib/env.mjs';
import { ensureFnn } from './lib/fnn-binary.mjs';
import { renderNodeConfig, newCkbKeyHex, withTokens } from './lib/node-config.mjs';
import { secp256k1 } from '@noble/curves/secp256k1.js';

const flag = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const p2pBind = flag('p2p-bind') || '127.0.0.1';
const hubDomain = flag('hub-domain') || '';
if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(p2pBind)) throw new Error(`--p2p-bind must be an IPv4 address, got "${p2pBind}"`);
if (hubDomain && !/^[a-z0-9.-]+$/i.test(hubDomain)) throw new Error(`--hub-domain must be a plain host name, got "${hubDomain}"`);

/** Each node's config.yml: the official testnet config with our ports (see lib/node-config.mjs). */
function renderConfig(name) {
  const base = { label: name, rpcPort: NODES[name].rpcPort, p2pPort: NODES[name].p2pPort };
  if (name === 'hub') {
    // Only the hub accepts connections from outside this machine. With a domain, browsers find it
    // by the public WSS address (fiber/docs/fiber-node-wss.md).
    return renderNodeConfig({ ...base, p2pBind, announcedAddrs: hubDomain ? [`/dns4/${hubDomain}/tcp/443/wss`] : [] });
  }
  if (name === 'watch') {
    // This node is the standalone watchtower for the browser wallets. A native node serves the
    // watchtower RPC methods and runs the watcher by default (that is how spike/wt_test.py used
    // node A). Both values below are the documented defaults, written out so nobody turns the
    // watcher off by accident: without it this node would store updates and never act on them.
    return renderNodeConfig({ ...base, fiberSettings: ['disable_built_in_watchtower: false', 'watchtower_check_interval_seconds: 60'] });
  }
  return renderNodeConfig(base);
}

console.log('1. Fiber node program');
const fnn = await ensureFnn();
console.log(`  ${fnn.version} at ${fnnExe} (${fnn.how})`);

console.log('2. Node password (ops/.env)');
if (readEnv(opsEnvFile).FIBER_SECRET_KEY_PASSWORD) {
  console.log('  kept the existing password');
} else {
  // If any node already encrypted its key with an older password, a new one would lock it out.
  const encrypted = NODE_NAMES.filter((n) => fs.existsSync(path.join(nodeDir(n), 'fiber')));
  if (encrypted.length) throw new Error(`ops/.env has no FIBER_SECRET_KEY_PASSWORD but ${encrypted.join(', ')} already ran with one. Restore ops/.env; a new password cannot open those keys.`);
  upsertEnv(opsEnvFile, { FIBER_SECRET_KEY_PASSWORD: crypto.randomBytes(32).toString('base64url') });
  console.log('  made a new random password (not shown)');
}

if (hubDomain) {
  // Not a secret. write-env.mjs reads it to give browsers the public address instead of 127.0.0.1.
  upsertEnv(opsEnvFile, { HUB_DOMAIN: hubDomain });
  console.log(`  saved HUB_DOMAIN=${hubDomain} in ops/.env`);
}

console.log('3. Node folders');
for (const name of pickNodes(process.argv.slice(2))) {
  const dir = nodeDir(name);
  const keyFile = path.join(dir, 'ckb', 'key');
  const configFile = path.join(dir, 'config.yml');
  fs.mkdirSync(path.join(dir, 'ckb'), { recursive: true });
  const notes = [];

  if (fs.existsSync(keyFile)) {
    notes.push('key kept');
  } else if (fs.existsSync(path.join(dir, 'fiber'))) {
    // Node data without its key: making a new key would orphan the money in its pay lines.
    throw new Error(`${name}: ${dir} has node data but no ckb/key. Restore the key from backup; not creating a new one.`);
  } else {
    // Format from the Fiber docs: one line, 64 hex characters, no 0x. fnn encrypts the file on first start.
    fs.writeFileSync(keyFile, newCkbKeyHex() + '\n', { mode: 0o600, flag: 'wx' });
    notes.push('new random key (not shown)');
  }

  if (name === 'demo' && !fs.existsSync(path.join(dir, 'fiber'))) {
    // fnn v0.10.1 reads fiber/sk as the raw 32-byte node key and keeps it in that form (checked
    // 7 Dec 2026: node_info's pubkey equals the key's public key). The demo worker signs in to the
    // engine with this key, the same way a browser wallet signs with its own.
    fs.mkdirSync(path.join(dir, 'fiber'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'fiber', 'sk'), Buffer.from(secp256k1.utils.randomSecretKey()), { mode: 0o600, flag: 'wx' });
    notes.push('new node key for signing in (not shown)');
  }

  if (fs.existsSync(configFile)) {
    // Kept, except the token list: older configs only knew RUSD (restart the node to use it).
    const old = fs.readFileSync(configFile, 'utf8');
    const now = withTokens(old);
    if (now !== old.replace(/\r\n/g, '\n')) {
      fs.writeFileSync(configFile, now);
      notes.push('config.yml kept, token list updated (restart the node)');
    } else {
      notes.push('config.yml kept');
    }
  } else {
    fs.writeFileSync(configFile, renderConfig(name), { flag: 'wx' });
    notes.push('config.yml written');
  }
  console.log(`  ${name.padEnd(5)} RPC 127.0.0.1:${NODES[name].rpcPort}  P2P ${NODES[name].p2pPort}  ${notes.join(', ')}`);
}
console.log(`Done. Node folders are in ${nodesDir}. Next: node start-nodes.mjs`);
