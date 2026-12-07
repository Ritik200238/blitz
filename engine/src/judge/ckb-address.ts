// Turns a lock script into a CKB testnet address, and a private key into its (public) lock script.
// Pure and offline: no network, nothing is stored. Used to show where to send practice money (top up)
// and to link wallets to the explorer.
import { ccc } from '@ckb-ccc/core';
import { secp256k1 } from '@noble/curves/secp256k1';
import type { RpcScript } from './hub-read.ts';

/** The standard CKB lock "secp256k1_blake160" (the same code hash on testnet and mainnet). */
const SECP256K1_BLAKE160_CODE_HASH = '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8';

const isScript = (s: unknown): s is RpcScript =>
  typeof s === 'object' && s !== null &&
  /^0x[0-9a-fA-F]{64}$/.test(String((s as RpcScript).code_hash)) &&
  ['type', 'data', 'data1', 'data2'].includes(String((s as RpcScript).hash_type)) &&
  /^0x([0-9a-fA-F]{2})*$/.test(String((s as RpcScript).args));

/** "ckt1..." for a lock script, or null when the script is not usable. */
export function testnetAddressOf(script: unknown): string | null {
  if (!isScript(script)) return null;
  try {
    return new ccc.Address(ccc.Script.from({ codeHash: script.code_hash, hashType: script.hash_type as ccc.HashTypeLike, args: script.args }), 'ckt').toString();
  } catch {
    return null;
  }
}

/**
 * The lock script that a CKB private key controls: args = first 20 bytes of the CKB hash of the
 * compressed public key. Only the public result leaves this function; the key is never logged or returned.
 */
export function lockScriptOfPrivateKey(privateKeyHex: string): RpcScript | null {
  const hex = privateKeyHex.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  try {
    const publicKey = secp256k1.getPublicKey(Uint8Array.from(Buffer.from(hex, 'hex')), true);
    const args = ccc.hashCkb(publicKey).slice(0, 42); // "0x" + 40 hex = 20 bytes
    return { code_hash: SECP256K1_BLAKE160_CODE_HASH, hash_type: 'type', args };
  } catch {
    return null;
  }
}

export const sameScript = (a: RpcScript, b: RpcScript) =>
  a.code_hash.toLowerCase() === b.code_hash.toLowerCase() && a.hash_type === b.hash_type && a.args.toLowerCase() === b.args.toLowerCase();
