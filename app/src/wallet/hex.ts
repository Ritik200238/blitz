// Small hex helpers. Fiber's JSON uses 0x-prefixed hex for bytes and for numbers.

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/** Strict: throws on anything that is not an even number of hex digits (an optional 0x is allowed). */
export function fromHex(hex: string): Uint8Array {
  const clean = strip0x(hex);
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) throw new Error('not a hex string');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function strip0x(hex: string): string {
  return hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
}

export function with0x(hex: string): `0x${string}` {
  return `0x${strip0x(hex)}`;
}

/** Hex number from the node -> plain number. Shannon amounts in this app are far below 2^53. */
export function hexToNumber(hex: unknown): number {
  if (typeof hex === 'number') return hex;
  if (typeof hex !== 'string' || hex === '') return 0;
  try {
    return Number(BigInt(hex));
  } catch {
    return 0;
  }
}

export function numberToHex(n: number | bigint): `0x${string}` {
  return `0x${BigInt(n).toString(16)}`;
}

/** Wallet ids come with and without 0x, in either case. */
export function samePubkey(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return strip0x(a).toLowerCase() === strip0x(b).toLowerCase();
}
