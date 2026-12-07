// Login proof: the wallet signs a one-time text from our server with its own key.
// The server checks the signature against the wallet id, so a wallet id cannot be claimed by someone else.
// Format (app/src/lib/contract.ts, RegisterReq): secp256k1 compact signature (64 bytes, hex)
// over sha256(utf8("blitz-login:" + nonce)).

import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';

export const LOGIN_PREFIX = 'blitz-login:';

export function signLoginNonce(nonce: string, secretKey: Uint8Array): string {
  if (typeof nonce !== 'string' || nonce.length === 0) throw new Error('login: empty nonce');
  const digest = sha256(new TextEncoder().encode(LOGIN_PREFIX + nonce));
  // prehash: false = sign these 32 bytes as they are. Our server checks the digest without hashing it again
  // (engine/src/accounts/signature.ts); hashing twice here would make every login fail.
  // lowS gives the one standard form of the signature.
  return secp256k1.sign(digest, secretKey, { lowS: true, prehash: false }).toCompactHex();
}
