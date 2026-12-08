// Reading a parsed Fiber invoice (the answer of the hub's `parse_invoice`).
// The hub does the decoding and signature work; this file only pulls the facts out of its answer.
// Shape seen from a real v0.10.1 node:
//   { currency: "Fibt", amount: "0x4c4b40", data: { timestamp: "0x1a24f41604a" (ms), payment_hash: "0x..",
//     attrs: [ {description}, {expiry_time: "0xe10"} (seconds), {feature: ["TRAMPOLINE_ROUTING_OPTIONAL"]},
//              {final_htlc_minimum_expiry_delta}, {hash_algorithm: "sha256"}, {payee_public_key: "02.."} ] } }
import { normHash, normPubkey } from '../util.ts';
import type { FiberInvoice } from './hub.ts';

export interface InvoiceFacts {
  currency: string;
  /** units of the invoice's coin; null when the invoice names no amount. */
  amount: bigint | null;
  /** lower case, 0x-prefixed */
  paymentHash: string;
  /** 66 hex, no 0x; null when the invoice does not name its payee. */
  payee: string | null;
  /** Fiber's default is ckb_hash when the invoice does not say. */
  hashAlgorithm: string;
  createdAt: number;
  /** ms since 1970; null when the invoice has no expiry attribute (Fiber then treats it as never expiring). */
  expiresAt: number | null;
  /** The token the invoice is in, as molecule hex (lower case); null for CKB. */
  udtScriptHex: string | null;
  features: string[];
}

const attr = (inv: FiberInvoice, name: string): unknown => {
  for (const a of inv.data.attrs ?? []) {
    if (a && typeof a === 'object' && name in a) return (a as Record<string, unknown>)[name];
  }
  return undefined;
};

export function invoiceFacts(inv: FiberInvoice): InvoiceFacts {
  const createdAt = Number(BigInt(inv.data.timestamp));
  const expirySeconds = attr(inv, 'expiry_time');
  const payee = attr(inv, 'payee_public_key');
  const algorithm = attr(inv, 'hash_algorithm');
  const feature = attr(inv, 'feature');
  const udt = attr(inv, 'udt_script');
  return {
    currency: inv.currency,
    amount: inv.amount == null ? null : BigInt(inv.amount),
    paymentHash: normHash(inv.data.payment_hash),
    payee: typeof payee === 'string' ? normPubkey(payee) : null,
    hashAlgorithm: typeof algorithm === 'string' ? algorithm : 'ckb_hash',
    createdAt,
    // Same sum Fiber does in CkbInvoice::is_expired: timestamp (ms) + expiry (s -> ms).
    expiresAt: typeof expirySeconds === 'string' ? createdAt + Number(BigInt(expirySeconds)) * 1000 : null,
    features: Array.isArray(feature) ? feature.filter((f): f is string => typeof f === 'string') : [],
    udtScriptHex: typeof udt === 'string' ? udt.toLowerCase() : null,
  };
}

export type InvoiceProblem =
  | 'invoice_currency'
  | 'invoice_amount'
  | 'invoice_hash'
  | 'invoice_payee'
  | 'invoice_algorithm'
  | 'invoice_expired'
  | 'invoice_no_hints'
  | 'invoice_coin';

export interface InvoiceExpectation {
  /** units of the pay coin the payment row says we owe */
  amount: number;
  /** the hash the worker's page sent next to the invoice */
  paymentHash: string;
  /** the worker's wallet id */
  payee: string;
  nowMs: number;
  /** The invoice must stay valid at least this long, so a payment started now cannot run into the expiry. */
  minLifeMs: number;
  /** AI-paid invoices are reached through a routing hint, which Fiber refuses unless the invoice allows it. */
  needsRoutingHints: boolean;
  /** The pay coin's token script as molecule hex; null/absent when paying in CKB. */
  udtScriptHex?: string | null;
}

/** null when the invoice is exactly what we asked for; otherwise the first thing that is wrong with it. */
export function checkInvoice(facts: InvoiceFacts, want: InvoiceExpectation): InvoiceProblem | null {
  if (facts.currency !== 'Fibt') return 'invoice_currency'; // practice money only
  if (facts.amount === null || facts.amount !== BigInt(want.amount)) return 'invoice_amount';
  if (facts.paymentHash !== normHash(want.paymentHash)) return 'invoice_hash';
  if (facts.payee === null || facts.payee !== normPubkey(want.payee)) return 'invoice_payee';
  // The proof we keep is sha256(secret) == payment hash, so the invoice must be locked with sha256.
  if (facts.hashAlgorithm !== 'sha256') return 'invoice_algorithm';
  if (facts.expiresAt !== null && facts.expiresAt < want.nowMs + want.minLifeMs) return 'invoice_expired';
  if (want.needsRoutingHints && !facts.features.some((f) => /trampoline/i.test(f))) return 'invoice_no_hints';
  // An invoice in another coin would be paid in that coin: CKB for a dollar task, or the reverse.
  if (facts.udtScriptHex !== (want.udtScriptHex ?? null)) return 'invoice_coin';
  return null;
}
