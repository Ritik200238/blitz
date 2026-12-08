// The pay coin: telling coins apart on pay lines, invoices, chain balances, tasks and judge budgets.
// Tests run with the default PAY_COIN (ckb); amounts in another coin must never be mixed in.
import { beforeEach, describe, expect, it } from 'vitest';
import { coinOfUdt, inPayCoin, PAY, scriptMoleculeHex } from '../../src/coin.ts';
import { COINS } from '../../src/contract.ts';
import { checkInvoice, invoiceFacts } from '../../src/fiber/invoice.ts';
import { udtAmount } from '../../src/judge/chain-read.ts';
import { scriptMoleculeHex as browserScriptHex } from '../../../app/src/lib/fiber-invoice.ts';
import { buildApp } from '../../src/app.ts';
import { getDb } from '../../src/db.ts';
import { addJudgeCode, adminHeaders, freshWorld } from '../judge/helpers.ts';

const cwbtc = COINS.cwbtc.udt!;
const rusd = COINS.rusd.udt!;

describe('which coin', () => {
  it('the tests run in CKB', () => {
    expect(PAY.id).toBe('ckb');
  });

  it('names a pay line by its funding token; CKB has none; an unknown token is nobody', () => {
    expect(coinOfUdt(null)).toBe('ckb');
    expect(coinOfUdt(rusd)).toBe('rusd');
    expect(coinOfUdt({ ...cwbtc, code_hash: cwbtc.code_hash.toUpperCase().replace('0X', '0x') })).toBe('cwbtc');
    expect(coinOfUdt({ ...rusd, args: '0x' + '00'.repeat(32) })).toBeNull();
    expect(inPayCoin({})).toBe(true);
    expect(inPayCoin({ funding_udt_type_script: rusd })).toBe(false);
  });

  it('writes a script as molecule bytes: size, 3 offsets, code hash, hash type, args', () => {
    const hex = scriptMoleculeHex(cwbtc).slice(2);
    const argsLen = (cwbtc.args.length - 2) / 2; // 36
    const total = 16 + 32 + 1 + 4 + argsLen;
    expect(hex.length).toBe(total * 2);
    const u32 = (at: number) => parseInt(hex.slice(at * 2, at * 2 + 8).match(/../g)!.reverse().join(''), 16);
    expect([u32(0), u32(4), u32(8), u32(12)]).toEqual([total, 16, 48, 49]);
    expect(hex.slice(32, 96)).toBe(cwbtc.code_hash.slice(2));
    expect(hex.slice(96, 98)).toBe('01'); // hash_type "type"
    expect(u32(49)).toBe(argsLen);
    expect(hex.slice(106)).toBe(cwbtc.args.slice(2));
    // The browser's receipt check writes it the same way.
    expect(browserScriptHex(cwbtc)).toBe(scriptMoleculeHex(cwbtc));
    expect(browserScriptHex(rusd)).toBe(scriptMoleculeHex(rusd));
  });
});

describe('token amounts on the chain', () => {
  it('reads the first 16 bytes of a cell as a little-endian u128', () => {
    const le = (n: bigint) => Array.from({ length: 16 }, (_, i) => Number((n >> BigInt(8 * i)) & 255n).toString(16).padStart(2, '0')).join('');
    expect(udtAmount('0x' + le(12_345n))).toBe(12_345n);
    expect(udtAmount('0x' + le(10_000_000_000n) + 'ffff')).toBe(10_000_000_000n); // extra data after the amount
    expect(udtAmount('0x' + le(2n ** 100n))).toBe(2n ** 100n);
    expect(udtAmount('0x1234')).toBe(0n);
    expect(udtAmount('0x')).toBe(0n);
  });
});

describe('the invoice coin', () => {
  const base = {
    currency: 'Fibt',
    amount: '0x4c4b40',
    signature: 'abcd',
    data: {
      timestamp: '0x1a24f41604a',
      payment_hash: '0x' + '12'.repeat(32),
      attrs: [
        { expiry_time: '0xe10' },
        { feature: ['TRAMPOLINE_ROUTING_OPTIONAL'] },
        { hash_algorithm: 'sha256' },
        { payee_public_key: '02846d5a6e843b376434eb5fb45f36d0656dbf5ad58cdcaf13257b657501cbc8f3' },
      ],
    },
  };
  const want = {
    amount: 5_000_000,
    paymentHash: base.data.payment_hash,
    payee: '02846d5a6e843b376434eb5fb45f36d0656dbf5ad58cdcaf13257b657501cbc8f3',
    nowMs: 0x1a24f41604a,
    minLifeMs: 30_000,
    needsRoutingHints: true,
  };
  const withUdt = (udt: string) => ({ ...base, data: { ...base.data, attrs: [...base.data.attrs, { udt_script: udt }] } });

  it('a CKB invoice passes a CKB payment and fails a token one', () => {
    const f = invoiceFacts(base);
    expect(f.udtScriptHex).toBeNull();
    expect(checkInvoice(f, want)).toBeNull();
    expect(checkInvoice(f, { ...want, udtScriptHex: scriptMoleculeHex(rusd) })).toBe('invoice_coin');
  });

  it('a token invoice passes only for that token: same amount in another coin is refused', () => {
    const f = invoiceFacts(withUdt(scriptMoleculeHex(cwbtc).toUpperCase().replace('0X', '0x')));
    expect(f.udtScriptHex).toBe(scriptMoleculeHex(cwbtc));
    expect(checkInvoice(f, { ...want, udtScriptHex: scriptMoleculeHex(cwbtc) })).toBeNull();
    expect(checkInvoice(f, { ...want, udtScriptHex: scriptMoleculeHex(rusd) })).toBe('invoice_coin');
    expect(checkInvoice(f, want)).toBe('invoice_coin');
  });
});

describe('judge budgets keep their coin', () => {
  let app: ReturnType<typeof buildApp>;
  beforeEach(() => {
    freshWorld();
    app = buildApp();
  });
  const check = async (code: string) => (await (await app.request(`/api/inside/judge-code/${encodeURIComponent(code)}`)).json()) as { budget: number; used: number; left: number };

  it('a budget set in another coin has nothing left; setting it again starts fresh in the pay coin', async () => {
    const code = addJudgeCode('AAAA-BBBB-CCCC-DDDD-FFFF', 10 * 1e8, 6 * 1e8);
    getDb().prepare("UPDATE judge_codes SET coin = 'rusd' WHERE code = ?").run(code);
    expect(await check(code)).toMatchObject({ left: 0 });
    // Lower than what was used in the old coin: allowed, because that use was in another coin.
    const res = await app.request(`/api/admin/judge-codes/${code}/budget`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ budgetCoins: 3 }) });
    expect(res.status).toBe(200);
    expect(await check(code)).toMatchObject({ budget: 3 * 1e8, used: 0, left: 3 * 1e8 });
    expect(getDb().prepare('SELECT coin FROM judge_codes WHERE code = ?').get(code)).toEqual({ coin: 'ckb' });
  });

  it('new codes are made in the pay coin', async () => {
    const res = await app.request('/api/admin/judge-codes', { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ label: 'J', budgetCoins: 5 }) });
    const { code } = (await res.json()) as { code: { code: string } };
    expect(getDb().prepare('SELECT coin FROM judge_codes WHERE code = ?').get(code.code)).toEqual({ coin: 'ckb' });
  });
});
