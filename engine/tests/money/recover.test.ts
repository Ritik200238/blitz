// A restored wallet has no pay line: closing the old one is allowed only when the page keeps saying so.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.FUNDING_PRIVATE_KEY = '';
  process.env.HUB_RPC_URL = 'http://127.0.0.1:1';
  process.env.HUB_PUBKEY = '';
});

import { noteSync, resetPresenceForTests } from '../../src/accounts/presence.ts';
import { resetDbForTests } from '../../src/db.ts';
import { setHubForTests } from '../../src/fiber/hub.ts';
import { NO_LINE_FOR_MS, recoverPayLine } from '../../src/flows/recover.ts';
import { addWorker, events, FakeFiber, worker } from './helpers.ts';

let fiber: FakeFiber;
beforeEach(() => {
  resetDbForTests();
  resetPresenceForTests();
  fiber = new FakeFiber();
  setHubForTests(fiber.hub());
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  setHubForTests(null);
});

const ready = () => addWorker({ channel_state: 'ready', channel_id: '0x' + 'ab'.repeat(32) });
const refused = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ status: expect.any(Number) });
/** The page syncs every few seconds for `ms`, saying whether it lacks a pay line. */
function syncFor(id: string, ms: number, lacks: boolean): void {
  noteSync(id, Date.now(), lacks);
  for (let t = 0; t < ms; t += 5_000) {
    vi.setSystemTime(Date.now() + 5_000);
    noteSync(id, Date.now(), lacks);
  }
}

describe('recovering a pay line after a restore', () => {
  it('closes by force once the page has said for long enough that it has no pay line, and only once a day', async () => {
    const w = ready();
    syncFor(w.id, NO_LINE_FOR_MS, true);
    await recoverPayLine(worker(w.id));
    expect(fiber.callsTo('shutdown_channel')).toEqual([{ channel_id: worker(w.id).channel_id, force: true }]);
    expect(events('payline.recover')).toHaveLength(1);
    await refused(recoverPayLine(worker(w.id)));
    expect(fiber.count('shutdown_channel')).toBe(1);
  });

  it('refuses a wallet that still has its line, has only just said so, or stopped syncing', async () => {
    const w = ready();
    syncFor(w.id, 60_000, false);
    await refused(recoverPayLine(worker(w.id)));
    syncFor(w.id, 5_000, true);
    await refused(recoverPayLine(worker(w.id)));
    syncFor(w.id, NO_LINE_FOR_MS, true);
    vi.setSystemTime(Date.now() + 120_000);
    await refused(recoverPayLine(worker(w.id)));
    expect(fiber.count('shutdown_channel')).toBe(0);
  });

  it('refuses when there is no open pay line', async () => {
    const w = addWorker({ channel_state: 'none' });
    syncFor(w.id, NO_LINE_FOR_MS, true);
    await refused(recoverPayLine(worker(w.id)));
  });
});
