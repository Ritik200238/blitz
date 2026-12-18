// Starting coins against scripts (flows/onboarding.ts coinsVerdict): per address, and after checked answers.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { config } from '../../src/config.ts';
import { coinsVerdict } from '../../src/flows/onboarding.ts';
import type { WorkerRow } from '../../src/session.ts';
import { addWorker, newClient } from '../ask/helpers.ts';

beforeEach(() => resetDbForTests());
afterEach(() => {
  config.COINS_AFTER_CHECKS = 0;
  config.COINS_PER_ADDRESS_PER_DAY = 5;
});

const row = (id: string) => getDb().prepare('SELECT * FROM workers WHERE id = ?').get(id) as WorkerRow;
const from = (ip: string) => {
  const id = addWorker();
  getDb().prepare('UPDATE workers SET ip_hash = ? WHERE id = ?').run(ip, id);
  return id;
};
const paid = (id: string) => getDb().prepare("UPDATE workers SET coins_state = 'sent', coins_sent_at = ? WHERE id = ?").run(Date.now(), id);
const vouch = (id: string, free: boolean) => getDb().prepare('INSERT INTO ai_members (ai_client_id, worker_id, at) VALUES (?, ?, 1)').run(newClient('a', free).id, id);

describe('starting coins', () => {
  it('stop after a few wallets from one address in a day, not for other addresses', () => {
    config.COINS_PER_ADDRESS_PER_DAY = 3;
    for (let i = 0; i < 3; i++) paid(from('same'));
    expect(coinsVerdict(row(from('same')))).toEqual({ ok: false, reason: 'daily_cap' });
    expect(coinsVerdict(row(from('other')))).toEqual({ ok: true });
  });
  it('wait for checked answers when the server asks for them', () => {
    config.COINS_AFTER_CHECKS = 3;
    const id = from('x');
    expect(coinsVerdict(row(id))).toEqual({ ok: false, reason: 'checks' });
    getDb().prepare('UPDATE workers SET golden_correct = 3 WHERE id = ?').run(id);
    expect(coinsVerdict(row(id))).toEqual({ ok: true });
  });
  it('a real key vouches for its people; a free test key does not', () => {
    config.COINS_AFTER_CHECKS = 3;
    const [real, free] = [from('x'), from('y')];
    vouch(real, false);
    vouch(free, true);
    expect(coinsVerdict(row(real))).toEqual({ ok: true });
    expect(coinsVerdict(row(free))).toEqual({ ok: false, reason: 'checks' });
  });
});
