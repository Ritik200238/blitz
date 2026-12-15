// An account's extra API keys (flows/keys.ts). Reading works with any of its keys; changing needs the main key.
//
//   GET    /api/keys              -> 200 KeysRes
//   POST   /api/keys   { name }   -> 201 NewKeyRes (the key is shown this once)
//   DELETE /api/keys/:id          -> 200 KeyView (switched off at once)
import { Hono } from 'hono';
import type { KeysRes, KeyView, NewKeyRes } from '../contract.ts';
import { addKey, keysOf, revokeKey } from '../flows/keys.ts';
import { fail, requireAiClient, requireMainKey } from '../session.ts';

export const keyRoutes = new Hono();

keyRoutes.get('/', (c) => {
  const client = requireAiClient(c);
  return c.json<KeysRes>(keysOf(client.id, client.key_id));
});

keyRoutes.post('/', async (c) => {
  const client = requireMainKey(c);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  return c.json<NewKeyRes>(addKey(client.id, body as Record<string, unknown>), 201);
});

keyRoutes.delete('/:id', (c) => c.json<KeyView>(revokeKey(requireMainKey(c).id, c.req.param('id'))));
