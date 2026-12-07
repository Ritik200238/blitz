// CKB address and on-chain transfer helpers, built on @ckb-ccc/core the way the Nervos docs
// show (docs.nervos.org "transfer CKB") and our spike/ai-test/t5_fund_worker.mjs tested.
import crypto from 'node:crypto';
import { ccc } from '@ckb-ccc/core';
import { opsEnvFile } from './paths.mjs';
import { readEnv, upsertEnv } from './env.mjs';
import { sleep } from './rpc.mjs';

let client;
/** One shared CKB testnet client (CCC's public testnet endpoints). */
export const cccClient = () => (client ??= new ccc.ClientPublicTestnet());

/** Lock script as Fiber/CKB RPC prints it ({code_hash, hash_type, args}) -> "ckt1..." address. No network call. */
export function addressOfLock(lock) {
  return ccc.Address.fromScript({ codeHash: lock.code_hash, hashType: lock.hash_type, args: lock.args }, cccClient()).toString();
}

/** "ckt1..." address -> lock script in RPC shape. */
export async function lockOfAddress(address) {
  const { script } = await ccc.Address.fromString(address, cccClient());
  return { code_hash: script.codeHash, hash_type: script.hashType, args: script.args };
}

/**
 * The funding wallet: a plain CKB key we hold ourselves (not a Fiber node). It sends each new
 * worker their starting coins. Created once into ops/.env; the key itself is never returned
 * to callers that only need the address.
 */
export function ensureFundingKey() {
  let key = readEnv(opsEnvFile).FUNDING_PRIVATE_KEY;
  let created = false;
  if (!key) {
    key = '0x' + crypto.randomBytes(32).toString('hex');
    upsertEnv(opsEnvFile, { FUNDING_PRIVATE_KEY: key });
    created = true;
  }
  if (!/^0x[0-9a-f]{64}$/.test(key)) throw new Error('FUNDING_PRIVATE_KEY in ops/.env is not 0x + 64 hex characters');
  return { key, created };
}

export async function fundingWallet() {
  const { key, created } = ensureFundingKey();
  const signer = new ccc.SignerCkbPrivateKey(cccClient(), key);
  const address = await signer.getRecommendedAddress();
  return { signer, address, lock: await lockOfAddress(address), created };
}

/**
 * Send CKB on-chain from a signer to one or more addresses in a single transaction.
 * Returns the transaction hash once the network has accepted it (not yet confirmed).
 */
export async function sendCkb(signer, outputs) {
  const tx = ccc.Transaction.from({
    outputs: await Promise.all(outputs.map(async ({ address, ckb }) => ({
      lock: (await ccc.Address.fromString(address, cccClient())).script,
      capacity: ccc.fixedPointFrom(String(ckb)),
    }))),
    outputsData: [],
  });
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, 1000);
  return signer.sendTransaction(tx);
}

/** Wait until a transaction is committed on-chain. Returns seconds waited, or null on timeout. */
export async function waitCommitted(txHash, timeoutMs = 5 * 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await cccClient().getTransaction(txHash).catch(() => null);
    if (r?.status === 'committed') return Math.round((Date.now() - t0) / 1000);
    await sleep(3000);
  }
  return null;
}
