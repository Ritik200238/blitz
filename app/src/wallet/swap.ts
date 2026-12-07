// The fair swap, worker side (docs/ARCHITECTURE.md "How money moves", FIBER-GUIDE block 6).
//
// The answer is locked with a fresh secret key. That same key is the invoice's payment secret, so the only
// way for the payer to learn it is to pay: the money arriving and the answer unlocking are one event.

import { sha256 } from '@noble/hashes/sha2';
import type { LockedAnswerPayload } from '@/lib/contract';
import { toHex } from './hex';

export interface LockedAnswer {
  /** The secret key K, 0x-hex. Hand it to the node as the invoice's payment secret, then forget it. */
  secret: `0x${string}`;
  /** sha256(K), 0x-hex. Must equal the invoice's payment hash. */
  secretHash: `0x${string}`;
  /** AES-256-GCM output (the 16-byte tag is at the end, as WebCrypto returns it), 0x-hex. */
  ciphertext: `0x${string}`;
  /** 12 bytes, 0x-hex. */
  iv: `0x${string}`;
}

export async function lockAnswer(payload: LockedAnswerPayload): Promise<LockedAnswer> {
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  return {
    secret: `0x${toHex(keyBytes)}`,
    secretHash: `0x${toHex(sha256(keyBytes))}`,
    ciphertext: `0x${toHex(sealed)}`,
    iv: `0x${toHex(iv)}`,
  };
}
