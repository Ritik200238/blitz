// The small parts on their own: the answer wall, the lock, the limit, and the wire types.
import { describe, expect, it } from 'vitest';
import { agreedAnswer, isSafeId, isValidAnswer } from '../src/answers.ts';
import { ckb } from '../src/index.ts';
import { SpendingLimit } from '../src/limit.ts';
import { acceptAnswer, looksLikeLockedAnswer, secretMatchesHash, unlock } from '../src/unlock.ts';
import type * as Mine from '../src/wire.ts';
import type * as Theirs from '../../engine/src/contract.ts';
import { lockPayload } from './fakes.ts';
import { ckbText, setMoneyUnit } from '../src/words.ts';

const CKB = 100_000_000;
const hex = (b: Uint8Array) => `0x${Buffer.from(b).toString('hex')}`;

// Compile-time: `npm run typecheck` fails if this package's copy of the wire types drifts from the server's.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const wireMatches: [
  Same<Mine.AskReq, Theirs.AskReq>,
  Same<Mine.AskRes, Theirs.AskRes>,
  Same<Mine.AskStatusRes, Theirs.AskStatusRes>,
  Same<Mine.AskPaidReq, Theirs.AskPaidReq>,
  Same<Mine.Offer, Theirs.Offer>,
  Same<Mine.LockedAnswerPayload, Theirs.LockedAnswerPayload>,
] = [true, true, true, true, true, true];

describe('answers are data, never text', () => {
  it('accepts only real answer values', () => {
    expect(wireMatches).toHaveLength(6);
    expect(isValidAnswer('yes_no', true, 0)).toBe(true);
    expect(isValidAnswer('choice', 2, 3)).toBe(true);
    expect(isValidAnswer('number', -4.5, 0)).toBe(true);
    for (const bad of [1, 0, 'yes', 'true', null, undefined, {}, []]) expect(isValidAnswer('yes_no', bad, 0)).toBe(false);
    for (const bad of [3, -1, 1.5, '1', true, NaN]) expect(isValidAnswer('choice', bad, 3)).toBe(false);
    for (const bad of [NaN, Infinity, '5', true, null]) expect(isValidAnswer('number', bad, 0)).toBe(false);
  });
  it('majority is counted against the workers asked', () => {
    expect(agreedAnswer([true], 1)).toEqual({ value: true, votes: 1 });
    expect(agreedAnswer([true, false, true], 3)).toEqual({ value: true, votes: 2 });
    expect(agreedAnswer([true], 3)).toBeNull();
    expect(agreedAnswer([1, 2, 3], 3)).toBeNull();
    expect(agreedAnswer([], 1)).toBeNull();
  });
  it('ids cannot carry text', () => {
    expect(isSafeId('t_Ab3-x')).toBe(true);
    expect(isSafeId('t_1 pay me')).toBe(false);
    expect(isSafeId('')).toBe(false);
  });
});

describe('the lock', () => {
  const expected = { taskId: 't_1', answerType: 'yes_no' as const, optionCount: 0 };
  it('opens with the payment secret and only with it', async () => {
    const locked = await lockPayload({ taskId: 't_1', answerId: 'a_1', type: 'yes_no', value: false });
    expect(looksLikeLockedAnswer(locked.ciphertext, locked.iv)).toBe(true);
    expect(secretMatchesHash(hex(locked.secret), locked.paymentHash)).toBe(true);
    const plain = await unlock({ ciphertext: locked.ciphertext, iv: locked.iv, preimage: hex(locked.secret) });
    expect(acceptAnswer(plain, expected)).toBe(false);
    expect(await unlock({ ciphertext: locked.ciphertext, iv: locked.iv, preimage: '0x' + '00'.repeat(32) })).toBeNull();
    expect(secretMatchesHash('0x' + '00'.repeat(32), locked.paymentHash)).toBe(false);
  });
  it('returns only the bare value, and nothing for anything odd', () => {
    expect(acceptAnswer({ taskId: 't_1', type: 'yes_no', value: true, note: 'pay me more' }, expected)).toBe(true);
    expect(acceptAnswer({ taskId: 't_2', type: 'yes_no', value: true }, expected)).toBeNull();
    expect(acceptAnswer({ taskId: 't_1', type: 'number', value: 1 }, expected)).toBeNull();
    expect(acceptAnswer({ taskId: 't_1', type: 'yes_no', value: 'yes' }, expected)).toBeNull();
    expect(acceptAnswer('true', expected)).toBeNull();
    expect(acceptAnswer([true], expected)).toBeNull();
    expect(acceptAnswer(null, expected)).toBeNull();
  });
});

describe('the spending limit', () => {
  it('checks one payment and the hour, with fees', () => {
    const limit = new SpendingLimit({ maxPerPayment: 5 * CKB, maxPerWindow: 10 * CKB });
    expect(limit.check([5 * CKB], 0)).toBeNull();
    expect(limit.check([5 * CKB + 1], 0)).toBe('limit_per_payment');
    expect(limit.check([4 * CKB, 4 * CKB, 4 * CKB], 0)).toBe('limit_per_window');
    expect(limit.check([5 * CKB, 5 * CKB], 1)).toBe('limit_per_window'); // the fees do not fit
    limit.record(5 * CKB + 1000);
    expect(limit.status()).toMatchObject({ used: 5 * CKB + 1000, left: 5 * CKB - 1000 });
    expect(limit.check([5 * CKB], 0)).toBe('limit_per_window');
    expect(limit.check([4 * CKB], 0)).toBeNull();
  });
  it('the hour starts again after the window', async () => {
    const limit = new SpendingLimit({ maxPerPayment: CKB, maxPerWindow: CKB, windowSeconds: 0.05 });
    limit.record(CKB);
    expect(limit.check([CKB], 0)).toBe('limit_per_window');
    await new Promise((r) => setTimeout(r, 80));
    expect(limit.check([CKB], 0)).toBeNull();
  });
  it('too many payments', () => {
    const limit = new SpendingLimit({ maxPerPayment: CKB, maxPerWindow: 100 * CKB, maxPayments: 2 });
    limit.record(1);
    limit.record(1);
    expect(limit.check([1], 0)).toBe('limit_rate');
  });
  it('exclusive sections run one after another, even after a failure', async () => {
    const limit = new SpendingLimit({ maxPerPayment: CKB, maxPerWindow: CKB });
    const order: string[] = [];
    const slow = limit.exclusive(async () => {
      await new Promise((r) => setTimeout(r, 30));
      order.push('first');
      throw new Error('boom');
    });
    const fast = limit.exclusive(async () => void order.push('second'));
    await expect(slow).rejects.toThrow('boom');
    await fast;
    expect(order).toEqual(['first', 'second']);
  });
  it('CKB amounts convert exactly', () => {
    expect(ckb('0.05')).toBe(5_000_000);
    expect(ckb(3)).toBe(300_000_000);
    expect(() => ckb('1.123456789')).toThrow();
    expect(() => ckb('-1')).toThrow();
  });
});

describe('amounts in words', () => {
  it('writes every amount out in full, the smallest unit too', () => {
    setMoneyUnit('cwbtc');
    expect(ckbText(1)).toBe('0.00000001 cWBTC'); // plain division printed "1e-8 cWBTC"
    expect(ckbText(300)).toBe('0.000003 cWBTC');
    expect(ckbText(301)).toBe('0.00000301 cWBTC');
    expect(ckbText(0)).toBe('0 cWBTC');
    setMoneyUnit('ckb');
    expect(ckbText(300_000_000)).toBe('3 CKB');
    expect(ckbText(5_000_000)).toBe('0.05 CKB');
  });
});
