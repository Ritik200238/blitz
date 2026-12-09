// Starting coins: a normal on-chain CKB transfer from our funding wallet to new workers
// (FIBER-GUIDE block 4; same CCC calls as spike/ai-test/t5_fund_worker.mjs).
//
// The hard part is several workers passing the test at the same moment. Two transactions built
// from one wallet before the first is on-chain can pick the same input cells; the chain then
// refuses the second, or worse, lets it REPLACE the first. We prevent that in three ways:
//   1. One lane. Transactions are built and broadcast one after another, never side by side.
//   2. One transaction pays ALL workers who are waiting (one output each).
//   3. One CCC client for the life of the process. Its cache marks the cells a broadcast
//      transaction spent and offers that transaction's change cell to the next one
//      (CCC's ClientCache is "mainly designed for chained transactions"), so the next batch
//      does not have to wait for the first to confirm.
// What the cache cannot know is a transaction broadcast by an earlier process. The caller asks
// knows(txHash) and holds new sends until such a transaction is on-chain (see flows/onboarding.ts).
//
// A transaction the chain node "forgot" may still be in another node's pool and still commit. Building
// a NEW one then could pay the same workers twice. So the caller keeps every signed transaction and, for
// a forgotten one, sends exactly the same bytes again (rebroadcast): the same transaction can only commit
// once. Only when the chain says its inputs are already spent can it never commit, and only then is a
// new one built.
import { ccc } from '@ckb-ccc/core';
import { config } from '../config.ts';
import type { FiberScript } from './hub.ts';
import { makeRpc, type RpcCall } from './rpc.ts';

export interface CoinOutput {
  lock: FiberScript;
  /** CKB in this cell. With `udt` it must be at least the cell's own size (refund.ts works it out). */
  shannons: number;
  /** A token cell instead of a plain one (only refunds use this: flows/refund.ts). Units in the token's smallest unit. */
  udt?: { script: FiberScript; cellDep: { txHash: string; index: string; depType: 'code' | 'dep_group' }; units: string };
}

/** CKB's own words for where a transaction is. */
export type TxState = 'pending' | 'proposed' | 'committed' | 'rejected' | 'unknown';
export interface TxStatus {
  state: TxState;
  reason: string | null;
}

export interface SentCoins {
  txHash: string;
  feeShannons: number;
  /** Position of each requested output inside the transaction (same order as asked). */
  outputs: number;
}

export class FundingError extends Error {
  /**
   * true  -> the transaction may have reached the chain node (we got no clear answer).
   * false -> it certainly was not broadcast.
   */
  readonly maybeSent: boolean;
  constructor(message: string, maybeSent: boolean) {
    super(message);
    this.name = 'FundingError';
    this.maybeSent = maybeSent;
  }
}

export interface Funder {
  /** False when no funding key is configured. */
  available(): boolean;
  /**
   * Builds, signs and broadcasts one transaction that pays every output.
   * `beforeBroadcast` is called with the final transaction hash BEFORE anything is sent, so the
   * caller can write it down first. A crash after that point leaves a hash we can look up.
   */
  sendCoins(outputs: CoinOutput[], beforeBroadcast: (txHash: string, signedTx: string) => void): Promise<SentCoins>;
  /**
   * Sends an earlier signed transaction again, byte for byte.
   * accepted = the node has it now; cannot_commit = its inputs are spent, so it can never commit; unclear = anything else.
   */
  rebroadcast(signedTx: string): Promise<'accepted' | 'cannot_commit' | 'unclear'>;
  status(txHash: string): Promise<TxStatus>;
  /** True when this process broadcast the transaction, so its spent cells and change are tracked. */
  knows(txHash: string): boolean;
  /** A transaction whose broadcast gave no clear answer turned out to be in the pool: track it like the others. */
  adopt(txHash: string): Promise<boolean>;
  /** The funding wallet's address and balance (for the admin and for test reports). Never the key. */
  wallet(): Promise<{ address: string; shannons: number }>;
}

const HASH_TYPES = new Set(['type', 'data', 'data1', 'data2']);
const isHex = (s: unknown, bytes?: number): s is string =>
  typeof s === 'string' && /^0x([0-9a-fA-F]{2})*$/.test(s) && (bytes === undefined || s.length === 2 + bytes * 2);

/** Why a lock script cannot be paid, or null when it is fine. One bad script must not sink a whole batch. */
export function lockScriptProblem(lock: unknown): string | null {
  if (!lock || typeof lock !== 'object') return 'not an object';
  const s = lock as Partial<FiberScript>;
  if (!isHex(s.code_hash, 32)) return 'code_hash is not 32 bytes of hex';
  if (typeof s.hash_type !== 'string' || !HASH_TYPES.has(s.hash_type)) return 'unknown hash_type';
  if (!isHex(s.args)) return 'args is not hex';
  // A normal wallet lock has 20 bytes of args. Anything huge would need more than the starting coins just to exist.
  if ((s.args.length - 2) / 2 > 64) return 'args too long';
  return null;
}

/** Fee rate in shannons per 1000 bytes. 1000 is the chain's minimum and what our tested script used. */
const FEE_RATE = 1000;

const errorText = (e: unknown): string => {
  const m = (e as { message?: unknown } | null)?.message;
  return (typeof m === 'string' ? m : String(e)).slice(0, 400);
};

/**
 * Did the chain node itself say "no"? CCC throws its own error classes for answers it understands and
 * the bare JSON-RPC error object ({code, message}) for the rest. Anything else (timeout, dropped
 * connection) means we do not know whether the transaction arrived.
 */
const chainAnswered = (e: unknown): boolean =>
  e instanceof ccc.ErrorClientBase ||
  (typeof e === 'object' && e !== null && !(e instanceof Error) && 'code' in e && 'message' in e);

class CccFunder implements Funder {
  private client: ccc.Client | undefined;
  private signer: ccc.SignerCkbPrivateKey | undefined;
  private readonly chain: RpcCall;
  /** Tail of the lane: every build-and-broadcast waits for the one before it. */
  private lane: Promise<unknown> = Promise.resolve();
  private readonly sentHere = new Set<string>();
  /** Signed transactions whose broadcast gave no clear answer, kept so adopt() can track them later. */
  private readonly unclear = new Map<string, ccc.Transaction>();

  constructor(private readonly privateKey: string, private readonly rpcUrl: string) {
    this.chain = makeRpc(rpcUrl, { timeoutMs: 20_000 });
  }

  available(): boolean {
    return this.privateKey.length > 0;
  }

  private wire(): { client: ccc.Client; signer: ccc.SignerCkbPrivateKey } {
    if (!this.available()) throw new FundingError('no funding key is configured (FUNDING_PRIVATE_KEY)', false);
    if (!this.client || !this.signer) {
      this.client = new ccc.ClientPublicTestnet({ url: this.rpcUrl });
      const key = this.privateKey.startsWith('0x') ? this.privateKey : `0x${this.privateKey}`;
      this.signer = new ccc.SignerCkbPrivateKey(this.client, key);
    }
    return { client: this.client, signer: this.signer };
  }

  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = this.lane.then(job, job);
    this.lane = run.catch(() => undefined);
    return run;
  }

  sendCoins(outputs: CoinOutput[], beforeBroadcast: (txHash: string, signedTx: string) => void): Promise<SentCoins> {
    return this.exclusive(async () => {
      if (outputs.length === 0) throw new FundingError('nothing to send', false);
      const { client, signer } = this.wire();

      let signed: ccc.Transaction;
      let fee: bigint;
      try {
        const script = (s: FiberScript) => ccc.Script.from({ codeHash: s.code_hash, hashType: s.hash_type, args: s.args });
        const tx = ccc.Transaction.from({
          outputs: outputs.map((o) => ({
            lock: script(o.lock),
            type: o.udt ? script(o.udt.script) : undefined,
            capacity: BigInt(o.shannons),
          })),
          outputsData: outputs.map((o) => (o.udt ? ccc.hexFrom(ccc.numLeToBytes(BigInt(o.udt.units), 16)) : '0x')),
        });
        // Token outputs: take enough of the wallet's token cells and give the rest back to the wallet as change.
        const tokens = new Map<string, NonNullable<CoinOutput['udt']>>();
        for (const o of outputs) if (o.udt) tokens.set(script(o.udt.script).hash(), o.udt);
        if (tokens.size > 0) {
          const own = (await signer.getRecommendedAddressObj()).script;
          for (const u of tokens.values()) {
            const type = script(u.script);
            tx.addCellDeps({ outPoint: { txHash: u.cellDep.txHash, index: u.cellDep.index }, depType: u.cellDep.depType === 'dep_group' ? 'depGroup' : 'code' });
            await tx.completeInputsByUdt(signer, type);
            const change = (await tx.getInputsUdtBalance(client, type)) - tx.getOutputsUdtBalance(type);
            if (change < 0n) throw new Error(`the funding wallet does not hold enough of token ${type.args.slice(0, 18)}`);
            if (change > 0n) tx.addOutput({ lock: own, type }, ccc.numLeToBytes(change, 16));
          }
        }
        await tx.completeInputsByCapacity(signer);
        await tx.completeFeeBy(signer, FEE_RATE);
        signed = await signer.signTransaction(tx);
        fee = await signed.getFee(client);
      } catch (e) {
        // Nothing left this process yet.
        throw new FundingError(`could not build the transaction: ${errorText(e)}`, false);
      }

      const txHash = signed.hash();
      beforeBroadcast(txHash, ccc.hexFrom(signed.toBytes()));

      try {
        await client.sendTransaction(signed);
      } catch (e) {
        if (e instanceof ccc.ErrorClientDuplicatedTransaction) {
          // The pool already has exactly this transaction: it was broadcast. Track it and carry on.
          await client.cache.markTransactions(signed);
        } else if (chainAnswered(e)) {
          // The chain node answered "no". Our picture of the wallet's cells may be stale (for example a
          // cell we think is free was spent), so forget it and read the chain afresh next time.
          await client.cache.clear();
          this.sentHere.clear();
          throw new FundingError(`the chain refused the transaction: ${errorText(e)}`, false);
        } else {
          this.unclear.set(txHash, signed);
          throw new FundingError(`no clear answer when broadcasting: ${errorText(e)}`, true);
        }
      }
      this.sentHere.add(txHash);
      return { txHash, feeShannons: Number(fee), outputs: outputs.length };
    });
  }

  rebroadcast(signedTx: string): Promise<'accepted' | 'cannot_commit' | 'unclear'> {
    return this.exclusive(async () => {
      const { client } = this.wire();
      const tx = ccc.Transaction.fromBytes(signedTx);
      try {
        await client.sendTransaction(tx);
      } catch (e) {
        if (!(e instanceof ccc.ErrorClientDuplicatedTransaction)) {
          // CKB says Resolve(Dead(OutPoint(..))) when an input was spent by a transaction already on-chain.
          const data = e instanceof ccc.ErrorClientBase ? e.data : errorText(e);
          return /Dead\(OutPoint/.test(data) ? 'cannot_commit' : 'unclear';
        }
      }
      await client.cache.markTransactions(tx);
      this.sentHere.add(tx.hash());
      return 'accepted';
    });
  }

  async status(txHash: string): Promise<TxStatus> {
    type Res = { tx_status?: { status?: string; reason?: string | null } } | null;
    const res = await this.chain<Res>('get_transaction', [txHash]);
    const state = res?.tx_status?.status;
    if (state === 'pending' || state === 'proposed' || state === 'committed' || state === 'rejected') {
      return { state, reason: res?.tx_status?.reason ?? null };
    }
    return { state: 'unknown', reason: null };
  }

  knows(txHash: string): boolean {
    return this.sentHere.has(txHash);
  }

  async adopt(txHash: string): Promise<boolean> {
    const signed = this.unclear.get(txHash);
    if (!signed) return false;
    await this.wire().client.cache.markTransactions(signed);
    this.unclear.delete(txHash);
    this.sentHere.add(txHash);
    return true;
  }

  async wallet(): Promise<{ address: string; shannons: number }> {
    const { signer } = this.wire();
    return { address: await signer.getRecommendedAddress(), shannons: Number(await signer.getBalance()) };
  }
}

// ---- the one funding wallet the engine uses ----
let funder: Funder | undefined;

export function getFunder(): Funder {
  if (!funder) funder = new CccFunder(config.FUNDING_PRIVATE_KEY.trim(), config.CKB_RPC_URL);
  return funder;
}

/** Tests put a fake here. `null` goes back to the real one. */
export function setFunderForTests(f: Funder | null): void {
  funder = f ?? undefined;
}
