// Fiber's RPC speaks hex: numbers as "0x1f", byte strings as "0xab12...".

/** Whole number -> Fiber's hex number. */
export const toHexQuantity = (n: number | bigint): string => `0x${BigInt(n).toString(16)}`;

/** Fiber's hex number -> bigint. Throws on anything that is not one. */
export function fromHexQuantity(h: unknown): bigint {
  if (typeof h !== 'string' || !/^0x[0-9a-fA-F]+$/.test(h)) throw new Error('not a hex number');
  return BigInt(h);
}

/** Hex bytes with 0x in front and lower case, so two spellings of the same hash compare equal. */
export const norm0x = (h: string): string => `0x${h.replace(/^0x/i, '').toLowerCase()}`;

/** True for a hex byte string (with or without 0x). `bytes` fixes the length when given. */
export function isHexBytes(v: unknown, bytes?: number): v is string {
  if (typeof v !== 'string') return false;
  const body = v.replace(/^0x/i, '');
  if (body.length === 0 || body.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(body)) return false;
  return bytes === undefined || body.length === bytes * 2;
}

export const hexToBytes = (h: string): Uint8Array => new Uint8Array(Buffer.from(h.replace(/^0x/i, ''), 'hex'));

/** Shannons as a safe whole number, or null when the amount is too big to be one. */
export function toSafeNumber(n: bigint): number | null {
  return n >= 0n && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : null;
}
