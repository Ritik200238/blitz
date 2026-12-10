// A free test key for an outside AI builder (flows/self-serve-key.ts).
//
//   POST /api/ai-keys   { name } -> 201 { id, apiKey, coin, unitsPerCoin, balance, questions }
//
// No sign-in: the key is the sign-in. The key is shown this once. Limits are in the flow.
import { Hono } from 'hono';
import type { AiKeyRes, CoinId } from '../contract.ts';
import { issueSelfServeKey } from '../flows/self-serve-key.ts';
import { clientIp, fail } from '../session.ts';

export const aiKeyRoutes = new Hono();

aiKeyRoutes.post('/', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  const name = body && typeof body === 'object' ? (body as { name?: unknown }).name : undefined;
  const key = issueSelfServeKey(name, clientIp(c));
  c.header('Cache-Control', 'no-store');
  return c.json<AiKeyRes>({ ...key, coin: key.coin as CoinId }, 201);
});
