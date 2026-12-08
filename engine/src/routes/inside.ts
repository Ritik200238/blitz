// The Inside view API, mounted at /api/inside. For judges (with a judge code) and admins.
//
// READ-ONLY BY CONSTRUCTION. Every route here is a GET, and everything it uses lives in engine/src/judge/:
//  - the database is read through ro-db.ts, which refuses any statement that could change a row;
//  - the wallets are asked through hub-read.ts, which refuses every method that is not a read;
//  - this file imports nothing that can pay, open a pay line or write (no fiber/, no flows/, no events).
// engine/tests/judge/readonly.test.ts checks all three, so a later change cannot quietly break the rule.
import { Hono } from 'hono';
import { now } from '../db.ts';
import { judgeCodeCheck, requireJudgeOrAdmin } from '../judge/access.ts';
import { FEED_DEFAULT_LIMIT, FEED_MAX_LIMIT, insideFeed } from '../judge/feed.ts';
import { insideFunnel } from '../judge/funnel.ts';
import { insidePayLines } from '../judge/paylines.ts';
import { insideSummary } from '../judge/summary.ts';
import { insideWatcher } from '../judge/watcher.ts';

export const insideRoutes = new Hono();

/** A whole number from the query string, kept inside [min, max]; anything else gives the fallback. */
function intParam(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || !/^\d{1,15}$/.test(raw)) return fallback;
  return Math.min(max, Math.max(min, Number(raw)));
}

// No login: the code itself is the secret. Used by the judge link page to check a code before saving it.
insideRoutes.get('/judge-code/:code', (c) => c.json(judgeCodeCheck(c.req.param('code'))));

insideRoutes.get('/funnel', (c) => {
  requireJudgeOrAdmin(c);
  return c.json(insideFunnel(now(), intParam(c.req.query('days'), 7, 1, 90)));
});

insideRoutes.get('/summary', (c) => {
  requireJudgeOrAdmin(c);
  return c.json(insideSummary(now()));
});

insideRoutes.get('/feed', (c) => {
  requireJudgeOrAdmin(c);
  const after = intParam(c.req.query('after'), 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = intParam(c.req.query('limit'), FEED_DEFAULT_LIMIT, 1, FEED_MAX_LIMIT);
  return c.json(insideFeed(after, limit));
});

insideRoutes.get('/paylines', async (c) => {
  requireJudgeOrAdmin(c);
  return c.json(await insidePayLines(now()));
});

insideRoutes.get('/watcher', async (c) => {
  requireJudgeOrAdmin(c);
  return c.json(await insideWatcher(now()));
});
