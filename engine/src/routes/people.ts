// The people directory, for AI keys (accounts/people.ts).
//
//   GET /api/people?language=es&kind=yes_no&online=1&limit=50   anonymous profiles, best first  -> 200 PeopleRes
//   GET /api/people/:id                                          one profile                     -> 200 PersonView
//   GET /api/people/marks                                        my favourites and blocked       -> 200 MarksRes
//   PUT /api/people/:id/mark { mark: favourite|blocked|null }    keep or block a person          -> 200 MarkRes
//
// Every call needs `Authorization: Bearer <api key>`.
import { Hono } from 'hono';
import type { MarkRes, MarksRes, PeopleRes, PersonView } from '../contract.ts';
import { listPeople, markPerson, marksOf, personByHandle } from '../accounts/people.ts';
import { readJsonObject } from '../accounts/http.ts';
import { requireAiClient } from '../session.ts';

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
