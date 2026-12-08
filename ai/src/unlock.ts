// The fair swap, the AI's half.
//
// The worker's wallet locked the answer with AES-256-GCM. The key is the payment's own secret
// (32 bytes): paying the invoice is the only way to learn it. So the AI gets the answer at the
// moment the worker gets the money, and not before (FIBER-GUIDE block 6).
import { createHash, webcrypto } from 'node:crypto';
import { isSafeId, isValidAnswer } from './answers.ts';
import { hexToBytes, isHexBytes } from './hex.ts';
import type { AnswerType, AnswerValue } from './wire.ts';

/** A locked answer is a few dozen bytes. Bigger means it is not one of ours; refuse before paying. */
export const MAX_CIPHERTEXT_BYTES = 1024;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Can this ciphertext and iv possibly hold a locked answer? Checked before any money moves. */
export function looksLikeLockedAnswer(ciphertext: unknown, iv: unknown): boolean {
  if (!isHexBytes(ciphertext) || !isHexBytes(iv, IV_BYTES)) return false;
  const bytes = ciphertext.replace(/^0x/i, '').length / 2;
  return bytes > TAG_BYTES && bytes <= MAX_CIPHERTEXT_BYTES;
}

/** sha256(secret) == payment hash: the proof that this payment was made. */
export function secretMatchesHash(preimage: string, paymentHash: string): boolean {
  if (!isHexBytes(preimage, 32) || !isHexBytes(paymentHash, 32)) return false;
  const digest = createHash('sha256').update(hexToBytes(preimage)).digest('hex');
  return digest === paymentHash.replace(/^0x/i, '').toLowerCase();
}

/**
 * Opens a locked answer with the payment's secret. Returns the parsed JSON, or null when the key
 * does not fit or the content is not JSON. Never throws: a bad lock is the worker's problem, not a crash.
 */
export async function unlock(args: { ciphertext: string; iv: string; preimage: string }): Promise<unknown> {
  try {
    const key = await webcrypto.subtle.importKey('raw', hexToBytes(args.preimage), { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: hexToBytes(args.iv) }, key, hexToBytes(args.ciphertext));
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)) as unknown;
  } catch {
    return null;
  }
}

/** The photo fingerprint the worker's wallet locked with the answer, if any. */
export function lockedPhoto(plain: unknown): string | null {
  const photo = (plain as { photo?: unknown } | null)?.photo;
  return typeof photo === 'string' && /^[0-9a-f]{64}$/.test(photo) ? photo : null;
}

/**
 * The last gate before the AI. Takes whatever came out of the lock and returns the answer only if:
 *  - it is for the task the AI asked (not an answer to some other question), and
 *  - it is the same kind of answer that was asked for, and
 *  - the value is a possible answer of that kind.
 * Everything else returns null and is thrown away by the caller. Only the bare value is returned:
 * no other field of the payload goes anywhere.
 */
export function acceptAnswer(plain: unknown, expected: { taskId: string; answerType: AnswerType; optionCount: number }): AnswerValue | null {
  if (plain === null || typeof plain !== 'object' || Array.isArray(plain)) return null;
  const p = plain as Record<string, unknown>;
  if (!isSafeId(p.taskId) || p.taskId !== expected.taskId) return null;
  if (p.type !== expected.answerType) return null;
  return isValidAnswer(expected.answerType, p.value, expected.optionCount) ? p.value : null;
}
