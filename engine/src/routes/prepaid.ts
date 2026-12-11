// Prepaid AI keys (flows/prepaid.ts): see the balance, and top it up by paying one invoice from our hub.
//
//   GET  /api/prepaid          balance, held, free, recent top-ups          -> 200 PrepaidRes
//   POST /api/prepaid/topup    { amount } in whole coins -> an invoice       -> 201 TopupRes
//
// Every call needs `Authorization: Bearer <api key>`. A key that pays with its own node gets 409 on top-up.
import { prepaidMoves } from '../flows/my-questions.ts';
import { Hono } from 'hono';
import type { PrepaidRes, TopupRes } from '../contract.ts';
import { UNITS_PER_COIN } from '../contract.ts';
import { PAY } from '../coin.ts';
import { createTopup, isPrepaid, prepaidBalance, recentTopups, TOPUP_MAX_COINS, TOPUP_MIN_COINS } from '../flows/prepaid.ts';
import { expireOverdueAsks } from '../flows/ask.ts';
import { fail, isPaused, requireAiClient } from '../session.ts';

export const prepaidRoutes = new Hono();

prepaidRoutes.get('/', (c) => {
  const client = requireAiClient(c);
  // Close questions whose time is up first, so their unused holds are free again in what we show.
  expireOverdueAsks();
  const b = prepaidBalance(client.id);
  return c.json<PrepaidRes>({
    prepaid: isPrepaid(client.id),
    coin: PAY.id,
    unitsPerCoin: UNITS_PER_COIN,
    balance: b.balance,
    held: b.held,
    available: b.available,
    topupMinCoins: TOPUP_MIN_COINS,
    topupMaxCoins: TOPUP_MAX_COINS,
    topups: recentTopups(client.id),
    moves: prepaidMoves(client.id),
  });
});

prepaidRoutes.post('/topup', async (c) => {
  const client = requireAiClient(c);
  if (isPaused()) fail(503, 'paused', 'Top-ups are paused for a moment. Try again soon.');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  const topup = await createTopup(client.id, (body as { amount?: unknown } | null)?.amount);
  return c.json<TopupRes>({ topup }, 201);
});
