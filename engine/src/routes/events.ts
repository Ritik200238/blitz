// Events for an AI key (flows/events-feed.ts).
//
//   GET    /api/events?after=<id>&limit=<1-100>   what happened, oldest first     -> 200 AiEventsRes
//   GET    /api/webhook                           the address events go to       -> 200 WebhookRes
//   PUT    /api/webhook { url }                   set it; a new signing secret   -> 200 WebhookRes (secret shown once)
//   DELETE /api/webhook                           stop sending                   -> 200 WebhookRes
//   POST   /api/webhook/test                      send a "ping" event            -> 202 { id }
//
// Every call needs `Authorization: Bearer <api key>`.
import { Hono } from 'hono';
import type { AiEventsRes, WebhookRes } from '../contract.ts';
import { checkWebhookUrl, clearWebhook, eventsAfter, ping, setWebhook, webhookOf } from '../flows/events-feed.ts';
import { fail, requireAiClient } from '../session.ts';

export const eventRoutes = new Hono();

eventRoutes.get('/events', (c) => {
  const client = requireAiClient(c);
  const after = Number(c.req.query('after') ?? 0);
  const limit = Number(c.req.query('limit') ?? 50);
  if (!Number.isSafeInteger(after) || after < 0) return fail(400, 'bad_after', 'after must be an event id (0 for the start).');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return fail(400, 'bad_limit', 'limit must be 1 to 100.');
  const events = eventsAfter(client.id, after, limit);
  return c.json<AiEventsRes>({ events, next: events.at(-1)?.id ?? after });
});

eventRoutes.get('/webhook', (c) => c.json<WebhookRes>({ url: webhookOf(requireAiClient(c).id) }));

eventRoutes.put('/webhook', async (c) => {
  const client = requireAiClient(c);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  const url = await checkWebhookUrl((body as { url?: unknown } | null)?.url);
  return c.json<WebhookRes>({ url, secret: setWebhook(client.id, url) });
});

eventRoutes.delete('/webhook', (c) => {
  clearWebhook(requireAiClient(c).id);
  return c.json<WebhookRes>({ url: null });
});

eventRoutes.post('/webhook/test', (c) => c.json({ id: ping(requireAiClient(c).id) }, 202));
