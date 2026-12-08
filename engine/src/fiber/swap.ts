// The fair swap (FIBER-GUIDE block 6, docs/ARCHITECTURE.md "How money moves").
// The worker's wallet encrypts the answer with AES-256-GCM. The key IS the invoice's payment
// secret (32 bytes), so paying the invoice hands the payer the key. Two checks follow from that:
//   proof of payment:  sha256(secret) == payment hash
//   unlock:            decrypting the ciphertext with the secret gives the answer we checked
// Byte layout is WebCrypto's: ciphertext || 16-byte tag, with a 12-byte iv (what the wallet produces).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { LockedAnswerPayload } from '../contract.ts';

const bytes = (hex: string) => Buffer.from(hex.replace(/^0x/i, ''), 'hex');
const hex = (b: Uint8Array) => `0x${Buffer.from(b).toString('hex')}`;
const TAG = 16;

/** Does this secret open this payment hash? (sha256 invoices only; we refuse the others.) */
export function proofMatches(preimage: string, paymentHash: string): boolean {
  const secret = bytes(preimage);
  if (secret.length !== 32) return false;
  return createHash('sha256').update(secret).digest('hex') === paymentHash.replace(/^0x/i, '').toLowerCase();
}

/** Decrypts with the payment secret. Throws when the key is wrong or the data was changed (GCM checks both). */
export function unlock(preimage: string, iv: string, ciphertext: string): string {
  const key = bytes(preimage);
  const data = bytes(ciphertext);
  if (key.length !== 32) throw new Error('the secret is not 32 bytes');
  if (data.length <= TAG) throw new Error('the locked data is too short');
  const d = createDecipheriv('aes-256-gcm', key, bytes(iv));
  d.setAuthTag(data.subarray(data.length - TAG));
  return Buffer.concat([d.update(data.subarray(0, data.length - TAG)), d.final()]).toString('utf8');
}

/**
 * Exactly the fields of LockedAnswerPayload with exactly these values. Nothing more, nothing less: the four
 * usual fields, plus `photo` exactly when the answer has a photo.
 */
export function sameLockedAnswer(got: unknown, want: LockedAnswerPayload): boolean {
  if (got === null || typeof got !== 'object' || Array.isArray(got)) return false;
  const g = got as Record<string, unknown>;
  const keys = Object.keys(g).sort().join(',');
  const expected = want.photo === undefined ? 'answerId,taskId,type,value' : 'answerId,photo,taskId,type,value';
  if (keys !== expected) return false;
  if (want.photo !== undefined && g.photo !== want.photo) return false;
  return g.taskId === want.taskId && g.answerId === want.answerId && g.type === want.type && g.value === want.value;
}

export type SwapProblem = 'no_proof' | 'proof_mismatch' | 'cannot_unlock' | 'wrong_answer';

/** After a payment settled: is the proof real, and did the money buy the answer we checked? */
export function checkSwap(
  p: { preimage: string | null; paymentHash: string; iv: string; ciphertext: string },
  want: LockedAnswerPayload,
): SwapProblem | null {
  if (!p.preimage) return 'no_proof';
  if (!proofMatches(p.preimage, p.paymentHash)) return 'proof_mismatch';
  let plain: unknown;
  try {
    plain = JSON.parse(unlock(p.preimage, p.iv, p.ciphertext));
  } catch {
    return 'cannot_unlock';
  }
  return sameLockedAnswer(plain, want) ? null : 'wrong_answer';
}

/**
 * What the worker's wallet does, here for tests and for a native node that plays a worker:
 * a fresh secret, the payload locked with it, and the hash the invoice will carry.
 */
export function lockAnswer(payload: unknown): { preimage: string; paymentHash: string; iv: string; ciphertext: string } {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
  return {
    preimage: hex(key),
    paymentHash: `0x${createHash('sha256').update(key).digest('hex')}`,
    iv: hex(iv),
    ciphertext: hex(Buffer.concat([body, c.getAuthTag()])),
  };
}
