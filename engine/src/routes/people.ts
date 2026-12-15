// The people directory, for AI keys (accounts/people.ts).
//
//   GET /api/people?language=es&kind=yes_no&online=1&limit=50   anonymous profiles, best first  -> 200 PeopleRes
//   GET /api/people/:id                                          one profile                     -> 200 PersonView
//   GET /api/people/marks                                        my favourites and blocked       -> 200 MarksRes
//   PUT /api/people/:id/mark { mark: favourite|blocked|null }    keep or block a person          -> 200 MarkRes
//   GET /api/people?country=BR&city=Recife&service=translat         filter on what people chose to show
//   POST /api/people/:id/services/:serviceId/book { note, hours?, sendWithinMinutes? }  book a service -> 202 AskRes
//
// Every call needs `Authorization: Bearer <api key>`.
import { bookService } from '../flows/book.ts';
import { expireOverdueAsks } from '../flows/ask.ts';
import { Hono } from 'hono';
import type { AskRes, MarkRes, MarksRes, PeopleRes, PersonView } from '../contract.ts';
import { listPeople, markPerson, marksOf, personByHandle } from '../accounts/people.ts';
import { readJsonObject } from '../accounts/http.ts';
import { fail, isPaused, requireAiClient } from '../session.ts';

export const peopleRoutes = new Hono();

peopleRoutes.get('/', (c) => {
  requireAiClient(c);
  const limit = c.req.query('limit');
  return c.json<PeopleRes>({
    people: listPeople({
      language: c.req.query('language'),
      kind: c.req.query('kind'),
      online: c.req.query('online') === '1' || c.req.query('online') === 'true',
      limit: limit === undefined ? undefined : Number(limit),
      country: c.req.query('country'),
      city: c.req.query('city'),
      service: c.req.query('service'),
    }),
  });
});

// Before '/:id', or "marks" would be read as a handle.
peopleRoutes.get('/marks', (c) => c.json<MarksRes>(marksOf(requireAiClient(c).id)));

peopleRoutes.put('/:id/mark', async (c) => {
  const client = requireAiClient(c);
  return c.json<MarkRes>(markPerson(client.id, c.req.param('id'), await readJsonObject(c)));
});

peopleRoutes.get('/:id', (c) => {
  requireAiClient(c);
  return c.json<PersonView>(personByHandle(c.req.param('id')));
});

// Book a service a person offers: a written job only they can take, at their rate (flows/book.ts).
peopleRoutes.post('/:id/services/:serviceId/book', async (c) => {
  const client = requireAiClient(c);
  if (isPaused()) fail(503, 'paused', 'New questions are paused for a moment. Try again soon.');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  expireOverdueAsks();
  return c.json<AskRes>(bookService(client.id, c.req.param('id'), c.req.param('serviceId'), body as Record<string, unknown>), 202);
});
