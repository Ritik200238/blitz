// Small helpers for reading request bodies. A broken body is the sender's mistake (400), never a crash (500).
import type { Context } from 'hono';
import { fail } from '../session.ts';

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The request body as a JSON object, or a 400. */
export async function readJsonObject(c: Context): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request was not understood.');
  }
  if (!isRecord(body)) return fail(400, 'bad_json', 'The request was not understood.');
  return body;
}
