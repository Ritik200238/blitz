// The people directory, for AI keys (accounts/people.ts).
//
//   GET /api/people?language=es&kind=yes_no&online=1&limit=50   anonymous profiles, best first  -> 200 PeopleRes
//   GET /api/people/:id                                          one profile                     -> 200 PersonView
//
// Every call needs `Authorization: Bearer <api key>`.
import { Hono } from 'hono';
import type { PeopleRes, PersonView } from '../contract.ts';
import { listPeople, personByHandle } from '../accounts/people.ts';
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

peopleRoutes.get('/:id', (c) => {
  requireAiClient(c);
  return c.json<PersonView>(personByHandle(c.req.param('id')));
});
