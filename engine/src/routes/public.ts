// Public routes, mounted at /api. No login: only things anyone may see.
import { Hono } from 'hono';
import type { ConfigRes, ReceiptRes } from '../contract.ts';
import { paymentView } from '../accounts/views.ts';
import { config } from '../config.ts';
import { getDb } from '../db.ts';
import { fail, isPaused } from '../session.ts';
import { normPubkey } from '../util.ts';

export const publicRoutes = new Hono();

/** What the page needs before it can start the wallet. Addresses and amounts only, never a key. */
publicRoutes.get('/config', (c) =>
  c.json<ConfigRes>({
    network: 'testnet',
    hubPubkey: normPubkey(config.HUB_PUBKEY),
    hubWsAddr: config.HUB_WS_ADDR,
    watchDoorUrl: config.WATCH_DOOR_URL || null,
    startCoinsCkb: config.START_COINS_CKB,
    payLineCkb: config.WORKER_CHANNEL_CKB,
    demoUsdPerCkb: config.DEMO_USD_PER_CKB,
    paused: isPaused(),
  }),
);

/**
 * A receipt for one finished payment. Public so anyone can check that real tasks were really paid.
 * Only paid payments have one: before that there is nothing to prove, and an unpaid AI answer must stay locked.
 */
publicRoutes.get('/receipts/:paymentId', (c) => {
  const payment = paymentView(c.req.param('paymentId'));
  if (!payment || payment.state !== 'paid') return fail(404, 'no_receipt', 'There is no receipt with that number.');
  const w = getDb()
    .prepare('SELECT w.pubkey FROM payments p JOIN workers w ON w.id = p.worker_id WHERE p.id = ?')
    .get(payment.id) as { pubkey: string };
  return c.json<ReceiptRes>({ payment, workerPubkey: w.pubkey });
});
