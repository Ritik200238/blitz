import { createHash, randomBytes } from 'node:crypto';
import { SHANNONS_PER_CKB } from './contract.ts';

export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString('base64url')}`;
export const newToken = () => randomBytes(32).toString('base64url');
export const sha256Hex = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');

/** Number -> Fiber's hex quantity ("0x..."). */
export const toHex = (n: number | bigint) => `0x${BigInt(n).toString(16)}`;
export const fromHex = (h: string) => Number(BigInt(h));
export const ckbToShannons = (ckb: number) => Math.round(ckb * SHANNONS_PER_CKB);
export const shannonsToCkb = (s: number) => s / SHANNONS_PER_CKB;
/** Wallet ids are compared without 0x and in lower case. */
export const normPubkey = (p: string) => p.replace(/^0x/i, '').toLowerCase();
/** Native nodes say "ChannelReady", browser nodes say "CHANNEL_READY". */
export const isChannelReady = (stateName: string) => /^channel_?ready$/i.test(stateName);
export const parseJson = <T>(s: string | null | undefined): T | null => (s == null ? null : (JSON.parse(s) as T));
