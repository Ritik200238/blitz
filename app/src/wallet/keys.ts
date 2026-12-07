// The wallet's keys. Made once with the browser's secure random source and kept in this browser only
// (localStorage). They are never logged and never sent anywhere.
//
// - fiberKey: the wallet's identity on the pay network (decides the wallet id). Also signs the login.
// - ckbKey:   signs the wallet's own on-chain moves (joining and closing the pay line).
// - id:       names the wallet's saved data (IndexedDB), so the same data is found after a refresh.

import { secp256k1 } from '@noble/curves/secp256k1';
import { fromHex, toHex } from './hex';

const STORAGE_KEY = 'blitz.wallet.keys.v1';

export interface WalletKeys {
  fiberKey: Uint8Array;
  ckbKey: Uint8Array;
  id: string;
  /** True when the keys were created by this call. */
  fresh: boolean;
}

interface SavedKeys {
  v: 1;
  fiberKey: string;
  ckbKey: string;
  id: string;
}

/** Thrown when saved keys exist but cannot be used. We never replace them silently: that would abandon the money. */
export class DamagedKeysError extends Error {
  constructor() {
    super('saved wallet keys are damaged');
    this.name = 'DamagedKeysError';
  }
}

function newSecretKey(): Uint8Array {
  // A random 32-byte value is a valid secp256k1 key except with a chance of about 1 in 2^128. Check anyway.
  for (;;) {
    const key = crypto.getRandomValues(new Uint8Array(32));
    if (secp256k1.utils.isValidPrivateKey(key)) return key;
  }
}

function parse(raw: string): Omit<WalletKeys, 'fresh'> {
  let saved: Partial<SavedKeys>;
  try {
    saved = JSON.parse(raw) as Partial<SavedKeys>;
  } catch {
    throw new DamagedKeysError();
  }
  if (!saved || saved.v !== 1 || typeof saved.fiberKey !== 'string' || typeof saved.ckbKey !== 'string' || typeof saved.id !== 'string' || !saved.id) {
    throw new DamagedKeysError();
  }
  let fiberKey: Uint8Array;
  let ckbKey: Uint8Array;
  try {
    fiberKey = fromHex(saved.fiberKey);
    ckbKey = fromHex(saved.ckbKey);
  } catch {
    throw new DamagedKeysError();
  }
  if (fiberKey.length !== 32 || ckbKey.length !== 32 || !secp256k1.utils.isValidPrivateKey(fiberKey) || !secp256k1.utils.isValidPrivateKey(ckbKey)) {
    throw new DamagedKeysError();
  }
  return { fiberKey, ckbKey, id: saved.id };
}

/**
 * Returns the saved keys, or creates and saves new ones.
 * Call this only while holding the one-tab lock, so two tabs can never create two different wallets.
 */
export function loadOrCreateKeys(): WalletKeys {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw !== null) return { ...parse(raw), fresh: false };

  const created: SavedKeys = { v: 1, fiberKey: toHex(newSecretKey()), ckbKey: toHex(newSecretKey()), id: crypto.randomUUID() };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(created));
  // Read back: if the browser did not really keep it (private mode quirks, full storage), stop now
  // rather than hand out a wallet that is gone after a refresh.
  const check = localStorage.getItem(STORAGE_KEY);
  if (check === null) throw new Error('this browser did not keep the wallet keys');
  return { ...parse(check), fresh: true };
}

/** Wallet id (compressed public key, 66 hex, no 0x) that belongs to a secret key. */
export function publicKeyHex(secretKey: Uint8Array): string {
  return toHex(secp256k1.getPublicKey(secretKey, true));
}
