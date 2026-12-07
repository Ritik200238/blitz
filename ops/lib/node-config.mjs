// Turns the official fnn v0.10.1 testnet config (ops/config/testnet-v0.10.1.yml, unchanged copy
// of config/testnet/config.yml from the release) into one node's config.yml.
// Only ports, the CKB RPC URL (pointed at our local ckb-rpc-cache.mjs, which forwards to the same
// public endpoint) and a few documented settings are changed. Script hashes, cell deps and
// bootnodes stay exactly as Fiber ships them.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { configTemplate, FNN_VERSION, CKB_CACHE_URL } from './paths.mjs';

/** Replace one exact piece of the template; fail loudly if the template ever changes shape. */
function swap(text, from, to, what) {
  if (!text.includes(from)) throw new Error(`config template: cannot find the ${what} line (${from.trim()})`);
  return text.replace(from, to);
}

/**
 * @param label          name written in the first comment line
 * @param rpcPort        JSON-RPC port, always on 127.0.0.1
 * @param p2pPort        P2P port (also speaks WebSocket; fnn's default)
 * @param p2pBind        address the P2P port listens on
 * @param announcedAddrs extra lines for fiber.announced_addrs (e.g. the public WSS address)
 * @param fiberSettings  extra `key: value` lines for the fiber section (documented settings only)
 * @param ckbRpcUrl      where the node reaches the CKB chain
 */
export function renderNodeConfig({ label, rpcPort, p2pPort, p2pBind = '127.0.0.1', announcedAddrs = [], fiberSettings = [], ckbRpcUrl = CKB_CACHE_URL }) {
  let yml = fs.readFileSync(configTemplate, 'utf8').replace(/\r\n/g, '\n');
  yml = swap(yml, 'listening_addr: "/ip4/0.0.0.0/tcp/8228"', `listening_addr: "/ip4/${p2pBind}/tcp/${p2pPort}"`, 'P2P listening_addr');
  yml = swap(yml, 'listening_addr: "127.0.0.1:8227"', `listening_addr: "127.0.0.1:${rpcPort}"`, 'RPC listening_addr');
  yml = swap(yml, 'rpc_url: "https://testnet.ckbapp.dev/"', `rpc_url: "${ckbRpcUrl}"`, 'CKB rpc_url');
  if (announcedAddrs.length) {
    const example = '    # - "/ip4/YOUR-FIBER-NODE-PUBLIC-IP/tcp/8228"\n';
    yml = swap(yml, example, example + announcedAddrs.map((a) => `    - "${a}"\n`).join(''), 'announced_addrs example');
  }
  if (fiberSettings.length) {
    const chain = '  chain: testnet\n';
    yml = swap(yml, chain, chain + fiberSettings.map((line) => `  ${line}\n`).join(''), 'chain');
  }
  return `# Blitz ${label} node. Made by the ops scripts from the official fnn ${FNN_VERSION} testnet config.\n` + yml;
}

/** A random CKB private key: 32 random bytes that are a valid secp256k1 secret (not zero, below the curve order). */
export function newCkbKeyHex() {
  const order = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
  for (;;) {
    const bytes = crypto.randomBytes(32);
    const n = BigInt('0x' + bytes.toString('hex'));
    if (n > 0n && n < order) return bytes.toString('hex');
  }
}
