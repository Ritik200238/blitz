// A problem for our team, from an AI key (flows/support.ts).
//
//   POST /api/support { message, taskId? } -> 201 SupportRes
import { Hono } from 'hono';
import type { SupportRes } from '../contract.ts';
import { fileReport } from '../flows/support.ts';
import { fail, requireAiClient } from '../session.ts';

export const supportRoutes = new Hono();

supportRoutes.post('/', async (c) => {
  const client = requireAiClient(c);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  return c.json<SupportRes>(fileReport({ aiClientId: client.id }, body as Record<string, unknown>), 201);
});
