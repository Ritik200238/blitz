// Reads a Fiber invoice (fnn v0.10.1 format) in the browser, without a Fiber node and without our server,
// so a receipt can show who asked for the money, how much, and for which payment hash.
//
// The format, from crates/fiber-types/src/invoice.rs (CkbInvoice::from_str_allowing_unsigned):
//   bech32m( hrp = "fibt" | "fibb" | "fibd" + amount in shannons,
//            data = [signed flag (one 5-bit group)] + base32(arcode(molecule RawInvoiceData)) + [104 groups: signature] )
// The signature is a recoverable secp256k1 signature (64 bytes compact + recovery id) over
// sha256(hrp bytes + the data groups between the flag and the signature, as bytes with zero padding).
// The signer is the PayeePublicKey attribute if present, otherwise the key recovered from the signature.

import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { toHex } from '../wallet/hex';

export interface ReadInvoice {
  currency: 'Fibb' | 'Fibt' | 'Fibd';
  /** In the invoice's coin units (shannons for CKB). null when the invoice names no amount. */
  amount: bigint | null;
  /** The token the invoice asks for, as molecule Script bytes in hex (0x), like parse_invoice's udt_script. null = CKB. */
  udtScriptHex: string | null;
  paymentHash: string; // 0x-prefixed
  /** Milliseconds since 1970. */
  createdAt: number;
  expirySeconds: number | null;
  hashAlgorithm: 'ckb_hash' | 'sha256';
  description: string | null;
  /** Compressed public key of the wallet that signed the invoice, 66 hex, no 0x. null if unsigned. */
  signer: string | null;
}

export class InvoiceReadError extends Error {}

// ---- bech32m (BIP 350) ----
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M_CONST = 0x2bc830a3;

function polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= gen[i];
  }
  return chk >>> 0;
}

function bech32mDecode(text: string): { hrp: string; data: number[] } {
  const s = text.toLowerCase();
  if (s !== text && text.toUpperCase() !== text) throw new InvoiceReadError('mixed case');
  const sep = s.lastIndexOf('1');
  if (sep < 1 || sep + 7 > s.length) throw new InvoiceReadError('no separator');
  const hrp = s.slice(0, sep);
  const data: number[] = [];
  for (const ch of s.slice(sep + 1)) {
    const v = CHARSET.indexOf(ch);
    if (v < 0) throw new InvoiceReadError('bad character');
    data.push(v);
  }
  const expanded = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat(0, [...hrp].map((c) => c.charCodeAt(0) & 31));
  if (polymod(expanded.concat(data)) !== BECH32M_CONST) throw new InvoiceReadError('checksum does not match (not bech32m)');
  return { hrp, data: data.slice(0, -6) };
}

/** 5-bit groups -> bytes. Leftover bits must be zero padding, as the bech32 crate's from_base32 requires. */
function fromBase32(groups: number[]): Uint8Array {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const g of groups) {
    acc = (acc << 5) | g;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  if (bits >= 5 || (acc & ((1 << bits) - 1)) !== 0) throw new InvoiceReadError('bad padding');
  return Uint8Array.from(out);
}

// ---- arithmetic decoding: a port of the `arcode` crate 0.2.4 (MIT), as Fiber calls it ----
// Model: 256 byte symbols + 1 end symbol, every count starting at 1, adaptive. Precision 48 bits.
// All range numbers stay below 2^50, so plain JS numbers hold them exactly; the probability maths
// is the same IEEE double arithmetic the crate does with f64.
const PRECISION = 48;
const SYMBOLS = 257;
const EOF = 256;

function arDecompress(input: Uint8Array, maxLen = 16 * 1024): Uint8Array {
  const counts = new Array<number>(SYMBOLS).fill(1);
  const cumulative = (sym: number) => {
    let s = 0;
    for (let i = 0; i <= sym; i++) s += counts[i];
    return s;
  };
  let total = SYMBOLS;

  let bitPos = 0;
  let precisionLeft = PRECISION; // the crate counts reads past the end against this
  const bit = (): number => {
    if (bitPos < input.length * 8) {
      const b = (input[bitPos >> 3] >> (7 - (bitPos & 7))) & 1;
      bitPos++;
      return b;
    }
    if (precisionLeft === 0) throw new InvoiceReadError('compressed data ends without its end mark');
    precisionLeft--;
    return 0;
  };

  const full = 2 ** PRECISION;
  const half = full / 2;
  const quarter = full / 4;
  const threeQuarters = quarter * 3;
  let low = 0;
  let high = full;
  let buffer = 0;
  for (let i = 0; i < PRECISION; i++) buffer = buffer * 2 + bit();

  const out: number[] = [];
  for (;;) {
    const width = high - low;
    const rangeOf = (sym: number): [number, number] => {
      const hi = cumulative(sym);
      const lo = hi - counts[sym];
      return [low + Math.trunc(width * (lo / total)), low + Math.trunc(width * (hi / total))];
    };
    let a = 0;
    let b = SYMBOLS;
    let symbol: number;
    let range: [number, number];
    for (let steps = 0; ; steps++) {
      // A binary search over 257 symbols needs 9 steps; more means the data is not what Fiber wrote.
      if (steps > 16) throw new InvoiceReadError('compressed data is damaged');
      const mid = Math.floor((a + b) / 2);
      range = rangeOf(mid);
      if (range[0] <= buffer && buffer < range[1]) {
        symbol = mid;
        break;
      }
      if (buffer >= range[1]) a = mid + 1;
      else b = mid - 1;
    }
    if (symbol === EOF) break;
    [low, high] = range;
    while (high < half || low > half) {
      if (high < half) {
        low *= 2;
        high *= 2;
        buffer = buffer * 2 + bit();
      } else {
        low = (low - half) * 2;
        high = (high - half) * 2;
        buffer = (buffer - half) * 2 + bit();
      }
    }
    while (low > quarter && high < threeQuarters) {
      low = (low - quarter) * 2;
      high = (high - quarter) * 2;
      buffer = (buffer - quarter) * 2 + bit();
    }
    counts[symbol]++;
    total++;
    out.push(symbol);
    if (out.length > maxLen) throw new InvoiceReadError('invoice data too long');
  }
  return Uint8Array.from(out);
}

// ---- molecule (the CKB binary layout) for RawInvoiceData ----
const u32 = (b: Uint8Array, at: number) => {
  if (at + 4 > b.length) throw new InvoiceReadError('invoice data cut short');
  return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
};
const uintLE = (b: Uint8Array): bigint => b.reduceRight((acc, byte) => (acc << 8n) | BigInt(byte), 0n);

/** The fields of a molecule table, as byte slices. */
function tableFields(b: Uint8Array): Uint8Array[] {
  const size = u32(b, 0);
  if (size !== b.length) throw new InvoiceReadError('table size does not match');
  if (size === 4) return [];
  const first = u32(b, 4);
  if (first % 4 !== 0 || first < 8 || first > size) throw new InvoiceReadError('table header is damaged');
  const count = first / 4 - 1;
  const offsets = Array.from({ length: count }, (_, i) => u32(b, 4 + i * 4)).concat(size);
  if (offsets[0] !== first || offsets.some((o, i) => i > 0 && o < offsets[i - 1])) throw new InvoiceReadError('table offsets are damaged');
  return offsets.slice(0, -1).map((start, i) => b.subarray(start, offsets[i + 1]));
}

/** molecule `Bytes` (fixvec of byte) */
const fixBytes = (b: Uint8Array) => {
  const n = u32(b, 0);
  if (4 + n !== b.length) throw new InvoiceReadError('bytes size does not match');
  return b.subarray(4);
};

interface Attrs {
  expirySeconds: number | null;
  hashAlgorithm: 'ckb_hash' | 'sha256';
  description: string | null;
  payee: Uint8Array | null;
  udtScript: Uint8Array | null;
}

/** The single field of a one-field molecule table such as Description or PayeePublicKey. */
function onlyField(body: Uint8Array): Uint8Array {
  const fields = tableFields(body);
  if (fields.length !== 1) throw new InvoiceReadError('attribute is damaged');
  return fixBytes(fields[0]);
}

const LAST_ATTR_ID = 10; // TrampolineRouteHint, the last InvoiceAttr in schema/invoice.mol

function readAttrs(vec: Uint8Array): Attrs {
  const attrs: Attrs = { expirySeconds: null, hashAlgorithm: 'ckb_hash', description: null, payee: null, udtScript: null };
  for (const item of tableFields(vec)) {
    const id = u32(item, 0);
    const body = item.subarray(4);
    if (id > LAST_ATTR_ID) throw new InvoiceReadError('unknown invoice attribute');
    // InvoiceAttr union order in schema/invoice.mol. Where an attribute repeats, the first one counts,
    // as in Fiber's payee_pub_key().
    if (id === 0 && attrs.expirySeconds === null) {
      if (body.length !== 8) throw new InvoiceReadError('expiry is damaged');
      attrs.expirySeconds = Number(uintLE(body));
    } else if (id === 1 && attrs.description === null) {
      attrs.description = new TextDecoder().decode(onlyField(body));
    } else if (id === 6 && attrs.udtScript === null) {
      // UdtScript: table { value: Script }. The Script table's own bytes, as parse_invoice shows them.
      const fields = tableFields(body);
      if (fields.length !== 1) throw new InvoiceReadError('token attribute is damaged');
      attrs.udtScript = fields[0];
    } else if (id === 7 && attrs.payee === null) {
      attrs.payee = onlyField(body);
    } else if (id === 8) {
      if (body.length !== 1 || body[0] > 1) throw new InvoiceReadError('unknown payment code type');
      attrs.hashAlgorithm = body[0] === 1 ? 'sha256' : 'ckb_hash';
    }
  }
  return attrs;
}

// ---- the invoice ----
const SIGNATURE_GROUPS = 104;
const CURRENCIES = { fibb: 'Fibb', fibt: 'Fibt', fibd: 'Fibd' } as const;

/**
 * Same padding as Fiber's construct_invoice_preimage: complete the last byte with zero groups.
 * Fiber hashes its own re-encoding of the decoded data; we hash the groups as written. They are the same for
 * every invoice fnn makes; a hand-made invoice with extra bytes after the end mark would pass here and not in fnn.
 */
function signedBytes(hrp: string, groups: number[]): Uint8Array {
  const padded = [...groups];
  const overhang = (padded.length * 5) % 8;
  if (overhang > 0) {
    padded.push(0);
    if (overhang < 3) padded.push(0);
  }
  const hrpBytes = new TextEncoder().encode(hrp);
  const body = fromBase32(padded);
  const out = new Uint8Array(hrpBytes.length + body.length);
  out.set(hrpBytes);
  out.set(body, hrpBytes.length);
  return out;
}

export function readFiberInvoice(text: string): ReadInvoice {
  const { hrp, data } = bech32mDecode(text.trim());
  const m = /^(fibb|fibt|fibd)(\d*)$/.exec(hrp);
  if (!m) throw new InvoiceReadError('not a Fiber invoice');
  if (data.length < SIGNATURE_GROUPS) throw new InvoiceReadError('too short');

  const signed = data[0] === 1;
  const end = signed ? data.length - SIGNATURE_GROUPS : data.length;
  const raw = tableFields(arDecompress(fromBase32(data.slice(1, end))));
  if (raw.length < 3) throw new InvoiceReadError('invoice data is missing fields');
  const [timestamp, paymentHash, attrVec] = raw;
  if (paymentHash.length !== 32) throw new InvoiceReadError('payment hash is not 32 bytes');
  const attrs = readAttrs(attrVec);

  let signer: string | null = null;
  if (signed) {
    const sig = fromBase32(data.slice(end));
    if (sig.length !== 65) throw new InvoiceReadError('signature is not 65 bytes');
    const digest = sha256(signedBytes(hrp, data.slice(1, end)));
    const signature = secp256k1.Signature.fromCompact(sig.subarray(0, 64)).addRecoveryBit(sig[64]);
    const recovered = signature.recoverPublicKey(digest).toRawBytes(true);
    // Verify against the named or recovered key either way: verify() also refuses high-S signatures, as Fiber does.
    const claimed = attrs.payee ?? recovered;
    if (!secp256k1.verify(signature.toCompactRawBytes(), digest, claimed)) throw new InvoiceReadError('signature does not match the wallet');
    signer = toHex(claimed);
  }

  return {
    currency: CURRENCIES[m[1] as keyof typeof CURRENCIES],
    amount: m[2] ? BigInt(m[2]) : null,
    udtScriptHex: attrs.udtScript ? `0x${toHex(attrs.udtScript)}` : null,
    paymentHash: `0x${toHex(paymentHash)}`,
    createdAt: Number(uintLE(timestamp)),
    expirySeconds: attrs.expirySeconds,
    hashAlgorithm: attrs.hashAlgorithm,
    description: attrs.description,
    signer,
  };
}

const HASH_TYPE_BYTE = { data: 0, type: 1, data1: 2, data2: 4 } as const;

/**
 * A script as molecule bytes in hex (0x), to compare with udtScriptHex. Table: total size, 3 offsets,
 * code_hash (32), hash_type (1), args (4-byte length + bytes), all little-endian. Same as engine/src/coin.ts.
 */
export function scriptMoleculeHex(s: { code_hash: string; hash_type: keyof typeof HASH_TYPE_BYTE; args: string }): string {
  const hex = (b: string) => b.replace(/^0x/i, '').toLowerCase();
  const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255].map((x) => x.toString(16).padStart(2, '0')).join('');
  const code = hex(s.code_hash);
  const args = hex(s.args);
  const argsLen = args.length / 2;
  const total = 16 + 32 + 1 + 4 + argsLen;
  return `0x${u32(total)}${u32(16)}${u32(48)}${u32(49)}${code}${HASH_TYPE_BYTE[s.hash_type].toString(16).padStart(2, '0')}${u32(argsLen)}${args}`;
}
