// The default limits and fee allowance have to let every real question through in every coin we pay in: the
// limit sets the fee allowance aside for each payment, so a size copied from another coin blocks everything.
import { describe, expect, it } from 'vitest';
import { COINS, mostPaidFor as serverMostPaid } from '../../engine/src/contract.ts';
import { mostPaidFor } from '../src/wire.ts';
import { loadConfig } from '../src/config.ts';
import { DEFAULT_MAX_FEES } from '../src/index.ts';
import { SpendingLimit } from '../src/limit.ts';

describe.each(['ckb', 'rusd', 'cwbtc'] as const)('default limits in %s', (coin) => {
  const { blitz } = loadConfig({ BLITZ_API_KEY: 'k', AI_COIN: coin }, { dotEnvFile: 'none', stateFile: 'none' });
  // A written task (prices.text) is paid from a prepaid balance, never through this limit, so it is left out.
  const { yes_no, choice, number } = COINS[coin].prices;
  const dearest = Math.max(yes_no, choice, number) + COINS[coin].photoFee;

  it('uses the coin\'s own fee allowance', () => {
    expect(blitz.maxFee).toBe(DEFAULT_MAX_FEES[coin]);
    // Our server's routing fee is 0.1% of the price.
    expect(blitz.maxFee!).toBeGreaterThanOrEqual(Math.ceil(dearest / 1000));
  });

  it('allows the dearest question: a photo answer, even when 5 people are paid for it', () => {
    const limit = new SpendingLimit(blitz.limit);
    expect(limit.check([dearest], blitz.maxFee!)).toBeNull();
    expect(limit.check(Array<number>(5).fill(dearest), blitz.maxFee!)).toBeNull();
  });
});

describe('the most a plain question can pay', () => {
  it('is the same number the server holds a prepaid balance for', () => {
    for (const t of ['yes_no', 'choice', 'number']) for (let w = 1; w <= 9; w += 1) expect(mostPaidFor(w, t)).toBe(serverMostPaid(w, t));
  });
});
