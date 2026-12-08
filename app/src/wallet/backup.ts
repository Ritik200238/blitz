// Backing up and restoring the wallet's KEYS. Never the wallet's saved data: an old copy of pay line data must
// not be used again (fiber-docs operate/backup.mdx). With the keys, another browser is the same wallet: same
// account, same address, and our server can send the old pay line's money to that address.
import { secp256k1 } from '@noble/curves/secp256k1';
import { fromHex, toHex } from './hex';
import { publicKeyHex } from './keys';
import { acquireTabLock } from './tabLock';

const STORAGE_KEY = 'blitz.wallet.keys.v1'; // as in keys.ts
/** Set to the wallet id by a restore, so the screens know a missing pay line is expected. */
export const RESTORED_KEY = 'blitz.wallet.restored';

export interface Backup {
  blitzWalletBackup: 1;
  fiberKey: string;
  ckbKey: string;
}

/** The text of the backup file, or null when this browser has no wallet yet. */
export function backupText(): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as { fiberKey?: string; ckbKey?: string } | null;
    if (!saved?.fiberKey || !saved.ckbKey) return null;
    return JSON.stringify({ blitzWalletBackup: 1, fiberKey: saved.fiberKey, ckbKey: saved.ckbKey } satisfies Backup);
  } catch {
    return null;
  }
}

const validKey = (hex: unknown): hex is string => {
  if (typeof hex !== 'string') return false;
  try {
    return secp256k1.utils.isValidPrivateKey(fromHex(hex));
  } catch {
    return false;
  }
};

export function readBackup(text: string): Backup | null {
  try {
    const b = JSON.parse(text.trim()) as Partial<Backup> | null;
    return b?.blitzWalletBackup === 1 && validKey(b.fiberKey) && validKey(b.ckbKey) ? { blitzWalletBackup: 1, fiberKey: b.fiberKey, ckbKey: b.ckbKey } : null;
  } catch {
    return null;
  }
}

export type RestoreResult = 'restored' | 'already_here' | 'bad_file' | 'other_tab';

/**
 * Puts the backed-up wallet into this browser. A wallet that was here before is kept under another name, never
 * deleted: it may hold money.
 */
export async function restoreWallet(text: string): Promise<RestoreResult> {
  const backup = readBackup(text);
  if (!backup) return 'bad_file';
  // No running wallet may be using the keys we are about to change.
  const lock = await acquireTabLock();
  if (!lock) return 'other_tab';
  try {
    const old = localStorage.getItem(STORAGE_KEY);
    if (old !== null) {
      let same = false;
      try {
        same = (JSON.parse(old) as { fiberKey?: string }).fiberKey === backup.fiberKey;
      } catch {
        same = false;
      }
      if (same) return 'already_here';
      localStorage.setItem(`${STORAGE_KEY}.old.${Date.now()}`, old);
    }
    // A new data name: the restored wallet starts with a clean store of its own.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, fiberKey: toHex(fromHex(backup.fiberKey)), ckbKey: toHex(fromHex(backup.ckbKey)), id: crypto.randomUUID() }));
    localStorage.setItem(RESTORED_KEY, publicKeyHex(fromHex(backup.fiberKey)));
    return 'restored';
  } finally {
    lock.release();
  }
}
