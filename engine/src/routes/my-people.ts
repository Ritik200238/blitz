// An account's own people (accounts/group.ts). Only the main key can change who is in: a key handed to one app
// must not be able to add a stranger who would then see private questions.
//
//   GET    /api/my-people                   who is in
//   POST   /api/my-people/invites           { maxUses? } -> an invite link
//   DELETE /api/my-people/invites/:code     stop a link working
//   DELETE /api/my-people/:handle           take a person out
import { Hono } from 'hono';
import { createInvite, myPeople, removePerson, revokeInvite } from '../accounts/group.ts';
import { config } from '../config.ts';
import type { InviteRes, MyPeopleRes } from '../contract.ts';
import { fail, requireAiClient, requireMainKey } from '../session.ts';

export const myPeopleRoutes = new Hono();

myPeopleRoutes.get('/', (c) => c.json<MyPeopleRes>({ people: myPeople(requireAiClient(c).id) }));

myPeopleRoutes.post('/invites', async (c) => {
  const client = requireMainKey(c);
  const raw = await c.req.text();
  let body: unknown = {};
  if (raw.trim() !== '') {
    try {
      body = JSON.parse(raw);
    } catch {
      return fail(400, 'bad_json', 'The request body must be JSON.');
    }
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  c.header('Cache-Control', 'no-store');
  return c.json<InviteRes>(createInvite(client.id, body as Record<string, unknown>, config.SITE_URL), 201);
});

myPeopleRoutes.delete('/invites/:code', (c) => c.json(revokeInvite(requireMainKey(c).id, c.req.param('code'))));
myPeopleRoutes.delete('/:handle', (c) => c.json(removePerson(requireMainKey(c).id, c.req.param('handle'))));
