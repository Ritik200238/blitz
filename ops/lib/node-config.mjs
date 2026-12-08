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
  yml = withTokens(yml);
  return `# Blitz ${label} node. Made by the ops scripts from the official fnn ${FNN_VERSION} testnet config.\n` + yml;
}

/**
 * Our token list (ckb.udt_whitelist): RUSD as the release ships it, plus cWBTC as fiber-docs
 * quick-start/transfer-stablecoin.mdx gives it, so a node can hold pay lines in either.
 * One change: both auto-accept a pay line from 1 coin (the docs say 10), because the pay lines our
 * hub opens to workers hold 1 coin (WORKER_CHANNEL_COINS) and an AI's pay line to our hub can be small.
 * auto_accept_amount is the documented setting for this (fiber-lib ckb/contracts.rs,
 * is_udt_type_auto_accept: amount >= auto_accept_amount).
 */
const TOKEN_WHITELIST = `  udt_whitelist:
    - name: RUSD
      script:
        code_hash: 0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a
        hash_type: type
        args: 0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x97d30b723c0b2c66e9cb8d4d0df4ab5d7222cbb00d4a9a2055ce2e5d7f0d8b0f
      auto_accept_amount: 100000000
    - name: cWBTC
      script:
        code_hash: 0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb
        hash_type: type
        args: "^0x9a1086531ed6dc69e0bd44cef5278e03faf3015b31aff60b08fb87663ce8507100000000$"
      cell_deps:
        - cell_dep:
            out_point:
              tx_hash: "0xbf6fb538763efec2a70a6a3dcb7242787087e1030c4e7d86585bc63a9d337f5f"
              index: "0x0"
            dep_type: code
      auto_accept_amount: 100000000
`;

/** Puts our token list in place of the config's udt_whitelist (up to the services list). Same text in, same out. */
export function withTokens(yml) {
  const text = yml.replace(/\r\n/g, '\n');
  const start = text.indexOf('  udt_whitelist:\n');
  const end = text.indexOf('\nservices:', start);
  if (start < 0 || end < 0) throw new Error('config: cannot find ckb.udt_whitelist followed by services');
  return text.slice(0, start) + TOKEN_WHITELIST + text.slice(end + 1);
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
