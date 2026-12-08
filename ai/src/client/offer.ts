// Checking an offer before paying it. Two layers:
//  1. shape: is every field what it should be (no money moves on a malformed offer);
//  2. the invoice itself, read by the AI's own node: the server's word about the price is not enough.
import { isSafeId } from '../answers.ts';
import { isHexBytes, norm0x } from '../hex.ts';
import type { ParsedInvoice } from '../node-rpc.ts';
import { looksLikeLockedAnswer } from '../unlock.ts';
import type { LastHop, Offer } from '../wire.ts';
import type { Reason } from './types.ts';

const isHexQuantity = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-fA-F]{1,32}$/.test(v);

function parseLastHop(v: unknown): LastHop | null {
  if (v === null || typeof v !== 'object') return null;
  const h = v as Record<string, unknown>;
  // A node id is 33 bytes; the outpoint is a transaction hash plus an index.
  if (!isHexBytes(h.pubkey, 33) || !isHexBytes(h.channel_outpoint) || !isHexQuantity(h.fee_rate) || !isHexQuantity(h.tlc_expiry_delta)) return null;
  return { pubkey: h.pubkey, channel_outpoint: h.channel_outpoint, fee_rate: h.fee_rate, tlc_expiry_delta: h.tlc_expiry_delta };
}

/** A photo's fingerprint: 64 lower-case hex characters. */
export const isSha256 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
export const isDistance = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** A well-formed offer, or null. Unknown fields are dropped. */
export function parseOffer(raw: unknown): Offer | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!isSafeId(o.paymentId)) return null;
  // Fiber invoices are one bech32 word ("fibt1..."): letters and digits only.
  if (typeof o.invoice !== 'string' || !/^[A-Za-z0-9]{20,4096}$/.test(o.invoice)) return null;
  if (!isHexBytes(o.paymentHash, 32)) return null;
  if (typeof o.amount !== 'number' || !Number.isSafeInteger(o.amount) || o.amount <= 0) return null;
  if (!looksLikeLockedAnswer(o.ciphertext, o.iv)) return null;
  const lastHop = parseLastHop(o.lastHop);
  if (!lastHop) return null;
  return {
    paymentId: o.paymentId,
    invoice: o.invoice,
    paymentHash: norm0x(o.paymentHash),
    amount: o.amount,
    ciphertext: o.ciphertext as string,
    iv: o.iv as string,
    lastHop,
    photo: isSha256(o.photo) ? o.photo : null,
    distanceM: isDistance(o.distanceM) ? o.distanceM : null,
  };
}

export interface InvoiceRules {
  /** The most the AI pays one worker (units of its coin). */
  maxPrice: number;
  /** The money the AI expects to pay in. 'Fibt' = testnet (practice money). null = do not check. */
  currency: string | null;
  /** The token the invoice must be in (molecule hex), or null for CKB. Always checked. */
  udtScriptHex: string | null;
}

/** Why this invoice must not be paid, or null when it is fine. `invoice` is what the AI's own node read. */
export function judgeInvoice(offer: Offer, invoice: ParsedInvoice, rules: InvoiceRules): Reason | null {
  // No amount: the payer would choose it. Another coin: the same number would be a different amount of money.
  if (invoice.amount === null) return 'offer_invalid';
  if ((invoice.udtScriptHex ?? null) !== rules.udtScriptHex) return 'offer_invalid';
  if (rules.currency !== null && invoice.currency !== rules.currency) return 'offer_invalid';
  // The proof of payment (and the key to the answer) is sha256-based. Fiber's default is another hash.
  if (invoice.hashAlgorithm !== 'sha256') return 'offer_invalid';
  if (invoice.amount > BigInt(rules.maxPrice)) return 'price_above_max';
  if (invoice.paymentHash !== offer.paymentHash) return 'offer_mismatch';
  if (invoice.amount !== BigInt(offer.amount)) return 'offer_mismatch';
  return null;
}
