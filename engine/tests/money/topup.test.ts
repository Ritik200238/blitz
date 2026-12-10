// PAY_COIN is a token: workers funded for a CKB pay line get one top-up of CKB, sized from their real on-chain
// balance, before a token pay line can open. Runs in its own file because the pay coin is read at start-up.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const chain = vi.hoisted(() => ({ ckb: new Map<string, number>(), plain: new Map<string, number>(), down: false }));
vi.mock('../../src/fiber/chain-balance.ts', () => ({
  onChainBalance: async (address: string) => {
    if (chain.down) throw new Error('chain down');
    return { address, shannons: Math.round((chain.ckb.get(address) ?? 0) * 1e8), blockNumber: 1, coin: 'cwbtc', coinUnits: 0 };
  },
  txCommitted: async () => false,
  // Plain CKB only (no token cells), keyed by the lock's args.
  plainCkbShannons: async (lock: { args: string }) => {
    if (chain.down) throw new Error('chain down');
    return Math.round((chain.plain.get(lock.args) ?? 0) * 1e8);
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
  chain.plain.clear();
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

  describe('after a token pay line closed', () => {
    const argsOf = (id: string) => JSON.parse((db.getDb().prepare('SELECT lock_script FROM workers WHERE id = ?').get(id) as { lock_script: string }).lock_script).args as string;
    const closed = async (over: Record<string, unknown> = {}) => {
      const w = oldWorker({ coins_coin: 'cwbtc', channel_state: 'closed', channel_outpoint: '0x' + 'aa'.repeat(36), ...over });
      const { noteSync } = await import('../../src/accounts/presence.ts');
      noteSync(w.id);
      chain.ckb.set(addressOf(w.id), 251); // the total looks like enough...
      chain.plain.set(argsOf(w.id), 65); // ...but 186 of it sits in the token cell
      return w;
    };

    it('tops up plain CKB once per closed line, so the new line can be joined', async () => {
      const w = await closed();
      await ob.coinsStep();
      expect(funder.sends).toHaveLength(1);
      expect(funder.sends[0].outputs).toEqual([{ lock: expect.any(Object), shannons: 185 * h.CKB }]);
      expect(row(w.id).coins_state).toBe('sent');
      funder.commit(funder.sends[0].txHash);
      await ob.coinsStep();
      await ob.coinsStep();
      expect(funder.sends).toHaveLength(1);
      expect(row(w.id).coins_state).toBe('confirmed');
      // The next closed line of the same person gets its own top-up.
      db.getDb().prepare('UPDATE workers SET channel_outpoint = ? WHERE id = ?').run('0x' + 'bb'.repeat(36), w.id);
      await ob.coinsStep();
      expect(funder.sends).toHaveLength(2);
    });

    it('also covers a new line that was already tried and failed for want of plain CKB', async () => {
      const w = await closed({ channel_state: 'failed', channel_attempts: 20 });
      await ob.coinsStep();
      expect(funder.sends).toHaveLength(1);
      expect(db.getDb().prepare('SELECT channel_state, channel_attempts FROM workers WHERE id = ?').get(w.id)).toEqual({ channel_state: 'none', channel_attempts: 0 });
    });

    it('sends nothing when the plain CKB is already enough', async () => {
      const w = await closed();
      chain.plain.set(argsOf(w.id), 200);
      await ob.coinsStep();
      expect(funder.sends).toHaveLength(0);
    });

    it('waits while the money of a forced close is on its way back, or the page is closed', async () => {
      const { FORCED_CLOSE_MESSAGE, FORCED_CLOSE_STUCK_MESSAGE } = await import('../../src/contract.ts');
      await closed({ channel_error: FORCED_CLOSE_MESSAGE });
      await closed({ channel_error: FORCED_CLOSE_STUCK_MESSAGE, channel_outpoint: '0x' + 'cc'.repeat(36) });
      const gone = oldWorker({ coins_coin: 'cwbtc', channel_state: 'closed', channel_outpoint: '0x' + 'dd'.repeat(36) });
      chain.plain.set(argsOf(gone.id), 0);
      await ob.coinsStep();
      expect(funder.sends).toHaveLength(0);
    });

    it('a send that certainly failed is tried again', async () => {
      const w = await closed();
      funder.nextError = new funding.FundingError('no money', false);
      await ob.coinsStep();
      expect(row(w.id).coins_state).toBe('confirmed');
      ob.resetOnboardingForTests();
      await ob.coinsStep();
      expect(funder.sends).toHaveLength(1);
    });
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
      chain.plain.set(h.lockFor(1).args, 5000); // our server's wallet has plenty of plain CKB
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

  it('waits quietly, and uses up no one a try, while our own wallet is short on plain CKB', async () => {
    const fiber = new h.FakeFiber();
    const hub = await import('../../src/fiber/hub.ts');
    hub.setHubForTests(fiber.hub());
    try {
      const { noteSync } = await import('../../src/accounts/presence.ts');
      const a = oldWorker({ hub_connected: 1, coins_coin: 'cwbtc' });
      fiber.peers.add(a.pubkey);
      noteSync(a.id);
      chain.plain.set(h.lockFor(1).args, 203); // 1079 CKB in total on 10 Dec, but only this much plain
      await ob.payLineStep();
      expect(fiber.count('open_channel')).toBe(0);
      expect(db.getDb().prepare('SELECT channel_state, channel_attempts FROM workers WHERE id = ?').get(a.id)).toEqual({ channel_state: 'none', channel_attempts: 0 });
      expect(h.events('payline.hub_short')).toHaveLength(1);
      // Topped up: the next look (after the 30 s the answer is kept) opens the line.
      chain.plain.set(h.lockFor(1).args, 10_000);
      ob.resetOnboardingForTests();
      await ob.payLineStep();
      expect(fiber.count('open_channel')).toBe(1);
    } finally {
      hub.setHubForTests(null);
    }
  });
});
