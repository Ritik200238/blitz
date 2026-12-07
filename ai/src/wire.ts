// The shapes that travel between an AI and the Blitz server ("ask a human" calls).
// This is a copy on purpose: an AI builder installs this package, not our server. The test
// `test/wire.test.ts` fails if it drifts from the server's own contract (engine/src/contract.ts).
//
// Money is always shannons (1 CKB = 100,000,000 shannons) as a plain whole number.

export const SHANNONS_PER_CKB = 100_000_000;

export type AnswerType = 'yes_no' | 'choice' | 'number';
/** yes_no -> boolean. choice -> the option's position (0, 1, 2...). number -> a finite number. Nothing else, ever. */
export type AnswerValue = boolean | number;

/** Routing hint for the last hop (Blitz's server -> the worker's private pay line). Field names are Fiber's `hop_hints` item. */
export interface LastHop {
  pubkey: string;
  channel_outpoint: string;
  fee_rate: string;
  tlc_expiry_delta: string;
}

/** One worker's price tag: pay this invoice and the payment's secret opens `ciphertext`. */
export interface Offer {
  paymentId: string;
  invoice: string;
  paymentHash: string;
  amount: number;
  ciphertext: string;
  iv: string;
  lastHop: LastHop;
}

export interface AskReq {
  question: string;
  context?: string;
  answerType: AnswerType;
  options?: string[];
  /** The most the AI will pay per worker. */
  maxPrice: number;
  /** 1 (default) or 3 (majority wins). */
  workers?: 1 | 3;
  /** The AI's own guess. Never shown to the worker. */
  guess?: AnswerValue;
}
export interface AskRes {
  taskId: string;
  price: number;
  workers: number;
}
export type AskStatusRes =
  | { status: 'waiting'; answers: number; needed: number }
  | { status: 'payment_required'; offers: Offer[]; total: number }
  | { status: 'settled'; paid: number; receipts: string[] }
  | { status: 'expired' }
  | { status: 'no_agreement' };
export interface AskPaidReq {
  proofs: { paymentHash: string; preimage: string }[];
}

/** What the worker's wallet locked inside an offer. */
export interface LockedAnswerPayload {
  taskId: string;
  answerId: string;
  type: AnswerType;
  value: AnswerValue;
}
