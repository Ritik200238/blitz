// An AI key's own spending limits (flows/limits.ts).
//
//   GET /api/limits                     -> 200 LimitsView
//   PUT /api/limits { perTask?, perDay? } in the pay coin's smallest unit; null = no limit -> 200 LimitsView
import { Hono } from 'hono';
import type { LimitsView } from '../contract.ts';
import { limitsOf, setLimits } from '../flows/limits.ts';
import { fail, requireAiClient, requireMainKey } from '../session.ts';

export const limitRoutes = new Hono();

limitRoutes.get('/', (c) => c.json<LimitsView>(limitsOf(requireAiClient(c).id)));
// Limits are there to hold even when an app's key runs loose: only the main key can change them.
limitRoutes.put('/', async (c) => {
  const client = requireMainKey(c);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  return c.json<LimitsView>(setLimits(client.id, body as Record<string, unknown>));
});
