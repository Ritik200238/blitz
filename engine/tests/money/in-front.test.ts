// "Make it rare" (PLAN-REFUND.md part C): a payment to a person starts only while their page is on screen.
// Fiber closes a pay line by force when the wallet stops answering mid-payment for 30 s, and a phone freezes a
// page soon after it leaves the screen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.FUNDING_PRIVATE_KEY = '';
  process.env.HUB_RPC_URL = 'http://127.0.0.1:1';
  process.env.HUB_PUBKEY = '';
});

import type { InvoiceRes, SyncRes } from '../../src/contract.ts';
import { IN_FRONT_WINDOW_MS, inFront, noteVisible, resetPresenceForTests } from '../../src/accounts/presence.ts';
import { resetDbForTests } from '../../src/db.ts';
import { setHubForTests } from '../../src/fiber/hub.ts';
import { payStragglers, resetPayoutForTests } from '../../src/flows/payout.ts';
import { addPayment, addReadyWorker, CKB, FakeFiber, moneyApp, payment, post, walletOffer } from './helpers.ts';

let fiber: FakeFiber;
const app = moneyApp();
const syncBody = (visible?: boolean) => ({ hubConnected: true, payLine: { state: 'CHANNEL_READY', local: 0, remote: 0, outpoint: null }, settled: [], ...(visible === undefined ? {} : { visible }) });

beforeEach(() => {
  resetDbForTests();
  resetPayoutForTests();
  resetPresenceForTests();
  fiber = new FakeFiber();
  setHubForTests(fiber.hub());
});
afterEach(() => {
  vi.useRealTimers();
  setHubForTests(null);
});

describe('on screen or not', () => {
  it('a page that never says (older pages, scripts) counts as on screen', () => {
    expect(inFront('w_never')).toBe(true);
    noteVisible('w_never', undefined);
    expect(inFront('w_never')).toBe(true);
  });

  it('on screen only while the last word is "visible" and recent', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'));
    noteVisible('w_a', true);
    expect(inFront('w_a')).toBe(true);
    vi.setSystemTime(Date.now() + IN_FRONT_WINDOW_MS + 1);
    expect(inFront('w_a')).toBe(false); // the page went quiet: probably frozen
    noteVisible('w_a', true);
    expect(inFront('w_a')).toBe(true);
    noteVisible('w_a', false);
    expect(inFront('w_a')).toBe(false);
  });
});

describe('no payment starts while the page is off screen', () => {
  it('sync hands out no invoice request while the page is hidden, and does again once it is back', async () => {
    const w = addReadyWorker(fiber);
    addPayment(w.id, { type: 'choice', value: 1, amount: 4 * CKB });
    const hidden = await post<SyncRes>(app, 'sync', w.token, syncBody(false));
    expect(hidden.status).toBe(200);
    expect(hidden.body.invoiceRequests).toHaveLength(0);
    const back = await post<SyncRes>(app, 'sync', w.token, syncBody(true));
    expect(back.body.invoiceRequests).toHaveLength(1);
    const old = await post<SyncRes>(app, 'sync', w.token, syncBody()); // a page that does not say: as before
    expect(old.body.invoiceRequests).toHaveLength(1);
  });

  it('an invoice posted from a hidden page is kept, and paid once the page is back in front', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id, { type: 'choice', value: 1, amount: 4 * CKB });
    const offer = walletOffer(fiber, w, p);
    const res = await post<InvoiceRes>(app, 'invoices', w.token, { ...offer.req, visible: false });
    expect(res.status).toBe(200);
    expect(res.body.payment.state).toBe('invoiced');
    expect(fiber.count('send_payment')).toBe(0);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 6_000);
    fiber.peers.add(w.pubkey);
    await payStragglers();
    expect(fiber.count('send_payment')).toBe(0); // still hidden

    await post<SyncRes>(app, 'sync', w.token, syncBody(true));
    await payStragglers();
    expect(fiber.count('send_payment')).toBe(1);
    expect(payment(p.paymentId).state).not.toBe('invoiced');
  });

  it('an invoice posted from a page on screen is paid at once, as before', async () => {
    const w = addReadyWorker(fiber);
    const p = addPayment(w.id, { type: 'choice', value: 1, amount: 4 * CKB });
    const offer = walletOffer(fiber, w, p);
    const res = await post<InvoiceRes>(app, 'invoices', w.token, { ...offer.req, visible: true });
    expect(res.body.payment.state).toBe('paid');
  });
});
