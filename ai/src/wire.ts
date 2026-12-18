// The shapes that travel between an AI and the Blitz server ("ask a human" calls).
// This is a copy on purpose: an AI builder installs this package, not our server. The test
// `test/wire.test.ts` fails if it drifts from the server's own contract (engine/src/contract.ts).
//
// Money is always shannons (1 CKB = 100,000,000 shannons) as a plain whole number.

export const SHANNONS_PER_CKB = 100_000_000;

/** The coins Blitz can pay in (server: PAY_COIN). Every one has 8 decimals, so amounts are units of 1e-8 coin. */
export type CoinId = 'ckb' | 'rusd' | 'cwbtc';
/** A CKB script as Fiber's RPC writes it. */
export interface ScriptJson { code_hash: string; hash_type: 'type' | 'data' | 'data1' | 'data2'; args: string }
/** Each coin's token script (null = CKB itself). Same values as COINS in engine/src/contract.ts. */
export const COIN_UDT: Record<CoinId, ScriptJson | null> = {
  ckb: null,
  rusd: { code_hash: '0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a', hash_type: 'type', args: '0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b' },
  cwbtc: { code_hash: '0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb', hash_type: 'type', args: '0x9a1086531ed6dc69e0bd44cef5278e03faf3015b31aff60b08fb87663ce8507100000000' },
};

export type AnswerType = 'yes_no' | 'choice' | 'number';

/** Languages a question can ask for: only people who speak it may answer (engine contract.ts LANGUAGES). */
export const LANGUAGE_NAMES = {
  am: 'Amharic', ar: 'Arabic', bn: 'Bengali', zh: 'Chinese', nl: 'Dutch', en: 'English', tl: 'Filipino',
  fr: 'French', de: 'German', el: 'Greek', gu: 'Gujarati', ha: 'Hausa', he: 'Hebrew', hi: 'Hindi',
  id: 'Indonesian', it: 'Italian', ja: 'Japanese', kn: 'Kannada', ko: 'Korean', ms: 'Malay', ml: 'Malayalam',
  mr: 'Marathi', fa: 'Persian', pl: 'Polish', pt: 'Portuguese', pa: 'Punjabi', ro: 'Romanian', ru: 'Russian',
  es: 'Spanish', sw: 'Swahili', ta: 'Tamil', te: 'Telugu', th: 'Thai', tr: 'Turkish', uk: 'Ukrainian',
  ur: 'Urdu', vi: 'Vietnamese', yo: 'Yoruba', zu: 'Zulu',
} as const;
export type LanguageCode = keyof typeof LANGUAGE_NAMES;
export const isLanguageCode = (v: unknown): v is LanguageCode => typeof v === 'string' && Object.hasOwn(LANGUAGE_NAMES, v);
/** question: the usual. signoff: "OK to do this?" before an action that cannot be undone (yes_no, true = approve). */
export type AskPurpose = 'question' | 'signoff';
/** Who may answer: anyone who fits, only your own people (who joined with your invite link), or them first. */
export type AskPool = 'crowd' | 'mine' | 'mine_then_crowd';
/** Photo proof (engine contract.ts PHOTO_RULES): the biggest photo the server keeps, in bytes. */
export const PHOTO_MAX_BYTES = 1_500_000;
/** Near a place (engine contract.ts NEAR_RULES). */
export const NEAR_RADIUS = { minM: 200, maxM: 50_000 } as const;
export interface NearPlace { lat: number; lng: number; radiusM: number }
/** A sign-off's deadline in seconds (engine contract.ts SIGNOFF_DEADLINE). */
export const SIGNOFF_DEADLINE = { minSeconds: 30, maxSeconds: 1800, defaultSeconds: 120 } as const;
/** A majority question with no majority after the first answers asks more people, up to this many (engine contract.ts). */
export const MAJORITY_MAX_WORKERS = 5;
/** The most answers a plain (majority) question can pay: only those that agree, and it stops at its first majority,
 *  so a 3-person question that asks 5 still pays at most 3 (engine contract.ts mostPaidFor, which proves it). */
export function mostPaidFor(workers: number, answerType: string): number {
  if (workers <= 1) return 1;
  if (answerType === 'yes_no') return workers;
  return Math.max(workers, Math.floor((Math.max(workers, MAJORITY_MAX_WORKERS) + 1) / 2));
}
/** "Buy until sure" (needConfidence): the range the server takes, and the most people it ever asks. */
export const CONFIDENCE = { min: 0.6, max: 0.99, maxWorkers: 7 } as const;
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
  /** Photo questions: SHA-256 of the photo (also inside the locked answer). */
  photo: string | null;
  /** Near-a-place questions: how far the person was, rounded to 100 m. */
  distanceM: number | null;
}

export interface AskReq {
  question: string;
  context?: string;
  /** text: a written task, reviewed before pay (src/work.ts); askHuman() asks only the checkable AnswerTypes. */
  answerType: AnswerType | 'text';
  options?: string[];
  /** The most the AI will pay per worker. */
  maxPrice: number;
  /** 1 (default) or 3 (majority wins); a written task 1 to 25. */
  workers?: number;
  /** "Buy until sure": how sure the answer must be (CONFIDENCE.min to max). Not together with workers. */
  needConfidence?: number;
  /** With needConfidence: the most the whole question may cost. */
  maxBudget?: number;
  /** A retried call with the same key gets the first question back. */
  idempotencyKey?: string;
  /** true: nothing is asked; the reply says what it would cost. */
  dryRun?: boolean;
  /** The AI's own guess. Never shown to the worker. */
  guess?: AnswerValue;
  /** The coin the AI pays in. Absent means CKB. */
  coin?: CoinId;
  /** Only people who speak this language may answer. */
  language?: LanguageCode;
  /** 'signoff': approve/reject an action before the AI takes it. Needs answerType yes_no (true = approve). */
  purpose?: AskPurpose;
  pool?: AskPool;
  /** With pool mine_then_crowd: seconds your people have it to themselves (30 to 1800, default 120). */
  crowdAfterSeconds?: number;
  /** false: the public receipt shows only the amount, time and payment hash. */
  public?: boolean;
  /** A sign-off: how long people have to decide (SIGNOFF_DEADLINE, default 120). A written task: how long it is open. */
  deadlineSeconds?: number;
  /** A written task: people apply first. */
  applyFirst?: boolean;
  /** Ask only these people (ids from GET /api/people). */
  only?: string[];
  /** The answer must come with a photo (costs more per person). */
  photo?: boolean;
  /** Only people within radiusM metres of this point may answer. */
  near?: NearPlace;
}
export interface AskRes {
  taskId: string;
  price: number;
  workers: number;
  coin: CoinId;
}
export type AskStatusRes =
  | { status: 'waiting'; answers: number; needed: number; toReview?: number; confidence?: number; need?: number }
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
  /** Photo questions only: SHA-256 of the photo bytes. */
  photo?: string;
}
