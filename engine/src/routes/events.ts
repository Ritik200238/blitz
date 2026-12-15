// Events for an AI key (flows/events-feed.ts).
//
//   GET    /api/events?after=<id>&limit=<1-100>   what happened, oldest first     -> 200 AiEventsRes
//   GET    /api/webhook                           the address events go to       -> 200 WebhookRes
//   PUT    /api/webhook { url }                   set it; a new signing secret   -> 200 WebhookRes (secret shown once)
//   DELETE /api/webhook                           stop sending                   -> 200 WebhookRes
//   POST   /api/webhook/test                      send a "ping" event to every address -> 202 { id }
//   GET    /api/webhooks                          every address (main + extra)   -> 200 WebhooksRes
//   POST   /api/webhooks { url, types? }          one more address; a filter     -> 201 AddWebhookRes (secret shown once)
//   DELETE /api/webhooks/:id                      remove one                     -> 200 WebhooksRes
//   GET    /api/webhooks/deliveries?limit=        the latest sends, newest first -> 200 DeliveriesRes
//
// Every call needs `Authorization: Bearer <api key>`.
import { Hono } from 'hono';
import { WEBHOOK_RULES, type AddWebhookRes, type AiEventsRes, type DeliveriesRes, type WebhookRes, type WebhooksRes } from '../contract.ts';
import { addWebhook, checkTypes, checkWebhookUrl, clearWebhook, deliveriesOf, eventsAfter, ping, removeWebhook, setWebhook, webhookOf, webhooksOf, webhookTypesOf } from '../flows/events-feed.ts';
import { fail, requireAiClient, requireMainKey } from '../session.ts';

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

eventRoutes.get('/webhook', (c) => {
  const id = requireAiClient(c).id;
  return c.json<WebhookRes>({ url: webhookOf(id), types: webhookTypesOf(id) });
});

async function jsonBody(c: { req: { json(): Promise<unknown> } }): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  return body as Record<string, unknown>;
}

// Where events go (and the signing secret) is the account's to change: main key only.
eventRoutes.put('/webhook', async (c) => {
  const client = requireMainKey(c);
  const body = await jsonBody(c);
  const types = checkTypes(body.types);
  const url = await checkWebhookUrl(body.url);
  return c.json<WebhookRes>({ url, types, secret: setWebhook(client.id, url, types) });
});

eventRoutes.delete('/webhook', (c) => {
  clearWebhook(requireMainKey(c).id);
  return c.json<WebhookRes>({ url: null });
});

eventRoutes.post('/webhook/test', (c) => c.json({ id: ping(requireAiClient(c).id) }, 202));

eventRoutes.get('/webhooks', (c) => c.json<WebhooksRes>({ webhooks: webhooksOf(requireAiClient(c).id) }));
eventRoutes.post('/webhooks', async (c) => {
  const client = requireMainKey(c);
  const body = await jsonBody(c);
  const types = checkTypes(body.types);
  const url = await checkWebhookUrl(body.url);
  return c.json<AddWebhookRes>(addWebhook(client.id, url, types), 201);
});
eventRoutes.get('/webhooks/deliveries', (c) => {
  const client = requireAiClient(c);
  const limit = Number(c.req.query('limit') ?? 50);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > WEBHOOK_RULES.deliveriesMax) return fail(400, 'bad_limit', `limit must be 1 to ${WEBHOOK_RULES.deliveriesMax}.`);
  return c.json<DeliveriesRes>({ deliveries: deliveriesOf(client.id, limit) });
});
eventRoutes.delete('/webhooks/:id', (c) => {
  const client = requireMainKey(c);
  removeWebhook(client.id, c.req.param('id'));
  return c.json<WebhooksRes>({ webhooks: webhooksOf(client.id) });
});
