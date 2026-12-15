// blitz-ask-human: what an AI program uses to ask a person what it cannot answer alone, and pay for the answer.
//
//   const blitz = createAskHuman({ engineUrl, apiKey, nodeRpcUrl, limit: { maxPerPayment, maxPerWindow } });
//   const r = await blitz.askHuman({ question: 'Does this Spanish line sound natural?', answerType: 'yes_no', language: 'es', maxPrice: ckb(3) });
//   if (r.ok) use(r.answer);   // true | false, an option's position, or a number. Never text.
//
// photo: true also brings back a picture from the real world (r.photos); near: { lat, lng, radiusM } asks someone there.
//
// See README.md.
import { BlitzApi, type Estimate, type PrepaidView, type Quote } from './api.ts';
import { askHuman as runAsk, type AskOptions } from './client/ask-human.ts';
import type { AskQuestion, AskResult } from './client/types.ts';
import { SpendingLimit, type LimitConfig, type LimitStatus } from './limit.ts';
import { FiberNode } from './node-rpc.ts';
import { SHANNONS_PER_CKB, type CoinId } from './wire.ts';

export interface AskHumanConfig {
  /** Where Blitz runs, without /api. Example: http://127.0.0.1:8460 */
  engineUrl: string;
  /** The AI's API key for Blitz. */
  apiKey: string;
  /**
   * The RPC address of the AI's OWN Fiber node. Keep it on 127.0.0.1. Leave it out for a prepaid key:
   * then our hub pays the workers from the key's balance and no node is needed.
   */
  nodeRpcUrl?: string | null;
  /** Only when the node's RPC needs a token. */
  nodeRpcToken?: string;
  /** The spending limit. Lives in this program, not in the node (see README). */
  limit: LimitConfig;
  /** The most one payment may cost in routing fees, in the coin's smallest unit. Default: DEFAULT_MAX_FEES[coin]. */
  maxFee?: number;
  /** The money invoices must be in. Default 'Fibt' (testnet: practice money). */
  currency?: string | null;
  /** The coin the AI's pay line is in, and so the coin it pays workers in. Default 'ckb'. */
  coin?: CoinId;
  fetch?: typeof fetch;
}

export interface WalletStatus {
  limit: LimitStatus;
  /** How this AI pays: its own node, or a prepaid balance at Blitz. */
  payWith: 'node' | 'prepaid';
  /** null when the AI's node does not answer, or when there is no node (prepaid). */
  payLine: { ready: boolean; balance: number; channels: number } | null;
  /** The prepaid balance; null when there is no node and the server does not answer, or for a node key. */
  prepaid: PrepaidView | null;
  /** How fast a person is likely to answer right now (any kind of question); null when the server does not answer. */
  estimate: Estimate | null;
}

export interface AskHuman {
  askHuman(question: AskQuestion, options?: AskOptions): Promise<AskResult>;
  /** What this question would cost and how long it usually takes. Asks nobody, pays nothing. null: the server gave no sensible answer. */
  quote(question: AskQuestion): Promise<Quote | { refused: string; requiredPrice: number | null } | null>;
  /** The spending limit (used / left) and the money in the AI's pay line. */
  status(): Promise<WalletStatus>;
  readonly limit: SpendingLimit;
  readonly node: FiberNode | null;
  readonly api: BlitzApi;
  readonly maxFee: number;
}

/** CKB -> shannons, exact for up to 8 decimals (0.05 -> 5000000). */
export function ckb(amount: number | string): number {
  const text = String(amount).trim();
  if (!/^\d+(\.\d{1,8})?$/.test(text)) throw new Error(`not a CKB amount: ${text}`);
  const [whole = '0', frac = ''] = text.split('.');
  const shannons = BigInt(whole) * BigInt(SHANNONS_PER_CKB) + BigInt((frac + '00000000').slice(0, 8));
  if (shannons > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('amount too large');
  return Number(shannons);
}

/** Shannons -> CKB, for showing to people only. */
export const toCkb = (shannons: number): number => shannons / SHANNONS_PER_CKB;

/**
 * Blitz's server takes 0.1% of the price as routing fee (measured on testnet), so each of these is a few times the
 * largest real fee in its coin. It has to be per coin: the limit sets this much aside for every payment, and 0.01 of
 * a coin whose prices are millionths would be more than a whole hour's limit.
 */
export const DEFAULT_MAX_FEES: Record<CoinId, number> = {
  ckb: 1_000_000, // 0.01 CKB
  rusd: 100_000, // 0.001 RUSD
  cwbtc: 100, // 0.000001 cWBTC
};

export function createAskHuman(config: AskHumanConfig): AskHuman {
  const api = new BlitzApi({ baseUrl: config.engineUrl, apiKey: config.apiKey, fetch: config.fetch });
  const node = config.nodeRpcUrl ? new FiberNode({ url: config.nodeRpcUrl, token: config.nodeRpcToken, fetch: config.fetch }) : null;
  const limit = new SpendingLimit(config.limit);
  const maxFee = config.maxFee ?? DEFAULT_MAX_FEES[config.coin ?? 'ckb'];
  return {
    api,
    node,
    limit,
    maxFee,
    askHuman: (question, options) => runAsk(question, { api, node, limit, maxFee, currency: config.currency, coin: config.coin }, options),
    quote: (q) => {
      const { purpose, deadlineSeconds, idempotencyKey: _key, ...rest } = q;
      return api.quote({ ...rest, ...(config.coin && config.coin !== 'ckb' ? { coin: config.coin } : {}), ...(purpose === 'signoff' ? { purpose, ...(deadlineSeconds === undefined ? {} : { deadlineSeconds }) } : {}) });
    },
    async status() {
      let payLine: WalletStatus['payLine'] = null;
      let prepaid: PrepaidView | null = null;
      if (node) {
        try {
          const line = await node.payLine(config.coin ?? 'ckb');
          payLine = { ready: line.ready, balance: Number(line.balance), channels: line.channels };
        } catch {
          // The wallet is down: say so with null instead of failing the whole status.
        }
      }
      // The server decides how a key pays, not our settings: ask it even when we have a node.
      try {
        prepaid = await api.prepaid();
      } catch {
        // The server is down: null.
      }
      let estimate: Estimate | null = null;
      try {
        estimate = await api.estimate();
      } catch {
        // The server is down: null.
      }
      const payWith = prepaid?.prepaid === true || !node ? 'prepaid' : 'node';
      return { limit: limit.status(), payWith, payLine, prepaid: prepaid?.prepaid === true ? prepaid : null, estimate };
    },
  };
}

export { askHuman as askHumanWith, type AskDeps, type AskOptions } from './client/ask-human.ts';
export type { AskNo, AskOk, AskQuestion, AskResult, HumanPhoto, Reason, Receipt, Step, StepCode } from './client/types.ts';
export { REASON_TEXT } from './client/types.ts';
export { BlitzApi, ServerUnreachableError, type Estimate, type PrepaidView, type Quote } from './api.ts';
export { FiberNode, NodeRpcError, NodeUnreachableError } from './node-rpc.ts';
export { SpendingLimit, type LimitConfig, type LimitStatus } from './limit.ts';
export { isValidAnswer } from './answers.ts';
export type { AnswerType, AnswerValue, CoinId, NearPlace, Offer } from './wire.ts';
export { SHANNONS_PER_CKB } from './wire.ts';
export { WorkClient, createWorkClient, cleanPersonText, type WrittenTask, type Piece, type Application, type WorkView, type Message, type WorkResult, type PanelVote, type PanelResult, type Inbox } from './work.ts';
export { verifyWebhook, WEBHOOK_TOLERANCE_MS, type BlitzEvent } from './webhook.ts';
