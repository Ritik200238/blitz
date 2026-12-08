// The sign-up funnel for the Inside view: how many people reach each step, from opening the site to their
// first pay, and how long each step usually takes. Read-only (ro-db.ts), like everything in judge/.
//
// People: workers who signed up in the window, not our demo worker. A step counts once per person, the first
// time it happened (from the events table), whenever that was. Visits are counted per browser per day by the
// page itself (POST /api/visit), so they are a rough top of the funnel, not exact people.
import type { FunnelGroup, FunnelRes, FunnelStep } from './judge-api.ts';
import { roAll, roGet } from './ro-db.ts';
import { median } from './summary.ts';

const DAY_MS = 86_400_000;

/** The steps after "made a wallet", each with the event that marks it. */
const STEP_EVENTS: { key: FunnelStep['key']; label: string; event: string }[] = [
  { key: 'test', label: 'Passed the 3-question test', event: 'test.passed' },
  { key: 'coins', label: 'Got starting coins', event: 'coins.confirmed' },
  { key: 'payline', label: 'Pay line ready', event: 'payline.ready' },
  { key: 'paid', label: 'First pay', event: 'payment.paid' },
];

interface PersonRow {
  id: string;
  created_at: number;
  invited: number;
}

/** First time each event happened, per worker. */
function firstTimes(event: string, ids: string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  // In chunks: SQLite limits the number of ? in one statement.
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = roAll<{ worker_id: string; at: number }>(
      `SELECT worker_id, MIN(at) AS at FROM events WHERE type = ? AND worker_id IN (${chunk.map(() => '?').join(',')}) GROUP BY worker_id`,
      event,
      ...chunk,
    );
    for (const r of rows) out.set(r.worker_id, r.at);
  }
  return out;
}

const pct = (part: number, whole: number): number | null => (whole === 0 ? null : Math.round((part / whole) * 1000) / 10);

function group(people: PersonRow[], times: Map<string, number>[], visits: number): FunnelGroup {
  const made = people.length;
  // Wallet vs visits is rough (visits are per browser per day, and an invited person may sign up days after the
  // visit that counted as an invite), so it is capped at 100%.
  const steps: FunnelStep[] = [
    { key: 'visit', label: 'Opened the site (visits, rough)', people: visits, percentOfStart: null, percentOfPrevious: null, medianMsFromPrevious: null },
    { key: 'wallet', label: 'Made a wallet (signed up)', people: made, percentOfStart: null, percentOfPrevious: visits === 0 ? null : Math.min(100, pct(made, visits) as number), medianMsFromPrevious: null },
  ];
  // Time of the step before, per person: starts at sign-up.
  let before = new Map(people.map((p) => [p.id, p.created_at]));
  let previous = made;
  STEP_EVENTS.forEach((s, i) => {
    const at = times[i];
    const reached = people.filter((p) => at.has(p.id));
    const gaps = reached
      .map((p) => (before.has(p.id) ? (at.get(p.id) as number) - (before.get(p.id) as number) : null))
      .filter((g): g is number => g !== null && g >= 0)
      .sort((a, b) => a - b);
    steps.push({
      key: s.key,
      label: s.label,
      people: reached.length,
      percentOfStart: pct(reached.length, made),
      percentOfPrevious: pct(reached.length, previous),
      medianMsFromPrevious: median(gaps),
    });
    before = new Map(reached.map((p) => [p.id, at.get(p.id) as number]));
    previous = reached.length;
  });
  return { visits, steps };
}

/** Midnight UTC of the day `at` falls on. */
const utcDayStart = (at: number): number => Math.floor(at / DAY_MS) * DAY_MS;

export function insideFunnel(at: number, days: number): FunnelRes {
  // Whole UTC days, today included, for both sign-ups and visits (visits are only counted per day).
  const since = utcDayStart(at) - (days - 1) * DAY_MS;
  const people = roAll<PersonRow>(
    'SELECT id, created_at, (invited_by IS NOT NULL) AS invited FROM workers WHERE is_demo = 0 AND created_at >= ? ORDER BY created_at',
    since,
  );
  const ids = people.map((p) => p.id);
  const times = STEP_EVENTS.map((s) => firstTimes(s.event, ids));
  const sinceDay = new Date(since).toISOString().slice(0, 10);
  const visit = (source: string | null) =>
    roGet<{ n: number }>(`SELECT COALESCE(SUM(count), 0) AS n FROM visits WHERE day >= ? ${source ? 'AND source = ?' : ''}`, ...(source ? [sinceDay, source] : [sinceDay]))
      ?.n ?? 0;
  const invited = people.filter((p) => p.invited === 1);
  const direct = people.filter((p) => p.invited !== 1);
  const topInviters = roAll<{ invites: number }>(
    `SELECT COUNT(*) AS invites FROM workers w WHERE w.is_demo = 0 AND w.created_at >= ? AND w.invited_by IS NOT NULL
     GROUP BY w.invited_by ORDER BY invites DESC LIMIT 5`,
    since,
  ).map((r) => r.invites);
  return {
    generatedAt: at,
    days,
    all: group(people, times, visit(null)),
    byInvite: group(invited, times, visit('invite')),
    direct: group(direct, times, visit('direct')),
    topInviterCounts: topInviters,
  };
}
