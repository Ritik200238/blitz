// Login without passwords: the wallet proves it owns its wallet id by signing a one-time nonce.
// Pure functions (no database). The message and formats are fixed by contract.ts (RegisterReq).
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';

const PUBKEY_RE = /^0[23][0-9a-f]{64}$/; // 33-byte compressed point
const SIGNATURE_RE = /^[0-9a-f]{128}$/; // 64-byte compact (r || s)

const strip0x = (s: string) => s.replace(/^0x/i, '').toLowerCase();

/** True for a 33-byte compressed secp256k1 key in lower-case hex without 0x. */
export function isWalletId(pubkey: string): boolean {
  return PUBKEY_RE.test(pubkey);
}

/** The exact 32 bytes the wallet signs. */
export function loginMessageHash(nonce: string): Uint8Array {
  return sha256(new TextEncoder().encode(`blitz-login:${nonce}`));
}

/**
 * @param pubkey     66 hex chars, no 0x (already normalised)
 * @param signature  64-byte compact hex, with or without 0x
 * Never throws: any malformed input is simply "not a valid login".
 */
export function verifyLoginSignature(pubkey: string, nonce: string, signature: string): boolean {
  const sig = strip0x(signature);
  if (!isWalletId(pubkey) || !SIGNATURE_RE.test(sig)) return false;
  try {
    // prehash: false = "the 32 bytes we pass ARE the digest". Said out loud because newer versions
    // of the library would otherwise hash it a second time.
    // lowS: false accepts both forms of the same signature. Wallet libraries differ on which one
    // they produce, and it costs nothing here: a nonce works once, so a re-encoded copy of a used
    // signature is useless.
    return secp256k1.verify(Buffer.from(sig, 'hex'), loginMessageHash(nonce), Buffer.from(pubkey, 'hex'), {
      prehash: false,
      lowS: false,
      format: 'compact',
    });
  } catch {
    return false; // e.g. the key is not a point on the curve
  }
}
