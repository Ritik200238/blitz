// PAY_COIN is a token: workers funded for a CKB pay line get one top-up of CKB, sized from their real on-chain
// balance, before a token pay line can open. Runs in its own file because the pay coin is read at start-up.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const chain = vi.hoisted(() => ({ ckb: new Map<string, number>(), down: false }));
vi.mock('../../src/fiber/chain-balance.ts', () => ({
  onChainBalance: async (address: string) => {
    if (chain.down) throw new Error('chain down');
    return { address, shannons: Math.round((chain.ckb.get(address) ?? 0) * 1e8), blockNumber: 1, coin: 'cwbtc', coinUnits: 0 };
  },
}));

vi.stubEnv('PAY_COIN', 'cwbtc');
vi.stubEnv('START_COINS_CKB', '');

let h: typeof import('./helpers.ts');
let ob: typeof import('../../src/flows/onboarding.ts');
let db: typeof import('../../src/db.ts');
let funding: typeof import('../../src/fiber/funding.ts');
let funder: InstanceType<typeof h.FakeFunder>;

beforeAll(async () => {
  h = await import('./helpers.ts');
  ob = await import('../../src/flows/onboarding.ts');
  db = await import('../../src/db.ts');
  funding = await import('../../src/fiber/funding.ts');
});
beforeEach(() => {
  db.resetDbForTests();
  ob.resetOnboardingForTests();
  funder = new h.FakeFunder();
  funding.setFunderForTests(funder);
  chain.ckb.clear();
  chain.down = false;
});
afterEach(() => funding.setFunderForTests(null));

const oldWorker = (over: Record<string, unknown> = {}) => {
  const w = h.addWorker({ coins_state: 'confirmed', channel_state: 'none', ...over });
  return w;
};
const row = (id: string) => db.getDb().prepare('SELECT coins_state, coins_coin, coins_tx FROM workers WHERE id = ?').get(id) as { coins_state: string; coins_coin: string | null; coins_tx: string | null };
const addressOf = (id: string) => (db.getDb().prepare('SELECT address FROM workers WHERE id = ?').get(id) as { address: string }).address;

describe('top-up for a token pay line', () => {
  it('runs in cWBTC with 250 starting CKB', async () => {
    const { PAY } = await import('../../src/coin.ts');
    const { config } = await import('../../src/config.ts');
    expect(PAY.id).toBe('cwbtc');
    expect(config.START_COINS_CKB).toBe(250);
  });

  it('tops up only what is missing, in one transaction, and the pay line waits for it to confirm', async () => {
    const a = oldWorker();
    const b = oldWorker();
    chain.ckb.set(addressOf(a.id), 63);
    chain.ckb.set(addressOf(b.id), 230); // enough already: no send, just marked
    await ob.coinsStep();
    expect(funder.sends).toHaveLength(1);
    expect(funder.sends[0].outputs).toEqual([{ lock: expect.any(Object), shannons: 187 * h.CKB }]);
    expect(row(a.id)).toMatchObject({ coins_state: 'sent', coins_coin: 'cwbtc' });
    expect(row(b.id)).toMatchObject({ coins_state: 'confirmed', coins_coin: 'cwbtc' });
    funder.commit(funder.sends[0].txHash);
    await ob.coinsStep();
    expect(row(a.id).coins_state).toBe('confirmed');
    // Once per worker per coin.
    await ob.coinsStep();
    expect(funder.sends).toHaveLength(1);
    expect(h.events().map((e) => e.type)).toContain('coins.topped_up');
  });

  it('never sends less than a CKB cell can hold', async () => {
    const a = oldWorker();
    chain.ckb.set(addressOf(a.id), 199);
    await ob.coinsStep();
    expect(funder.sends[0].outputs[0].shannons).toBe(62 * h.CKB);
  });

  it('leaves workers alone who already have a pay line, were funded for this coin, or are blocked', async () => {
    const a = oldWorker({ channel_state: 'ready' });
    const b = oldWorker({ coins_coin: 'cwbtc' });
    const c = oldWorker({ blocked: 1 });
    for (const w of [a, b, c]) chain.ckb.set(addressOf(w.id), 0);
    await ob.coinsStep();
    expect(funder.sends).toHaveLength(0);
  });

  it('a chain that cannot be asked, or a failed send, is tried again later', async () => {
    const a = oldWorker();
    chain.down = true;
    await ob.coinsStep();
    expect(funder.sends).toHaveLength(0);
    expect(row(a.id)).toMatchObject({ coins_state: 'confirmed', coins_coin: null });
    chain.down = false;
    chain.ckb.set(addressOf(a.id), 10);
    funder.nextError = new funding.FundingError('no money', false);
    await ob.coinsStep();
    expect(row(a.id)).toMatchObject({ coins_state: 'confirmed', coins_coin: null });
  });

  it('a worker whose pay line tries ran out gets a fresh set with the top-up', async () => {
    const a = oldWorker({ channel_state: 'failed', channel_attempts: 20 });
    chain.ckb.set(addressOf(a.id), 63);
    await ob.coinsStep();
    expect(db.getDb().prepare('SELECT channel_state, channel_attempts FROM workers WHERE id = ?').get(a.id)).toEqual({ channel_state: 'none', channel_attempts: 0 });
  });

  it('no token pay line is tried for a worker whose CKB was sized for the old coin', async () => {
    const fiber = new h.FakeFiber();
    const hub = await import('../../src/fiber/hub.ts');
    hub.setHubForTests(fiber.hub());
    try {
      const { noteSync } = await import('../../src/accounts/presence.ts');
      const a = oldWorker({ hub_connected: 1 });
      fiber.peers.add(a.pubkey);
      noteSync(a.id);
      await ob.payLineStep();
      expect(fiber.count('open_channel')).toBe(0);
      // The same worker once its CKB is sized for the token: the pay line opens, in the token.
      db.getDb().prepare("UPDATE workers SET coins_coin = 'cwbtc' WHERE id = ?").run(a.id);
      await ob.payLineStep();
      expect(fiber.count('open_channel')).toBe(1);
      expect(fiber.callsTo('open_channel')[0]).toMatchObject({ funding_udt_type_script: { args: expect.stringMatching(/^0x9a1086/) } });
    } finally {
      hub.setHubForTests(null);
    }
  });
});
