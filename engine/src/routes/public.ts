// Public routes, mounted at /api. No login: only things anyone may see.
import { textTasksOn } from '../flows/work.ts';
import { imageBytes, saveImage } from '../flows/images.ts';
import { avatarOf, leaderboard, publicProfiles } from '../accounts/public-profile.ts';
import { reportByToken } from '../flows/report-link.ts';
import { draftQuestion } from '../flows/draft.ts';
import type { DraftRes } from '../contract.ts';
import { jobOf } from '../accounts/job-spec.ts';
import type { LeaderboardRes, OpenJobsRes, ProfilesRes, ReportRes } from '../contract.ts';
import { Hono, type Context } from 'hono';
import { RECEIPTS_PAGE_SIZE, type ConfigRes, type PaymentView, type ReceiptRes, type ReceiptsRes, type SwapProof } from '../contract.ts';
import { masked, paidPaymentViews, paymentView, privateOwners } from '../accounts/views.ts';
import { config } from '../config.ts';
import { PAY } from '../coin.ts';
import { getDb } from '../db.ts';
import { clientIp, fail, isPaused, requireAiClient } from '../session.ts';
import { FailureLimiter, normPubkey, sha256Hex } from '../util.ts';
import { INVITE_CODE } from '../accounts/login.ts';
import { CONFIDENCE_RULES, SKILL_RULES, type AnswerType, type ConfidenceTryRes, type LanguageCode, type OpenTasksRes } from '../contract.ts';
import { decideConfidence, rankAnswers, type Vote } from '../checks/confidence.ts';
import { usualSkill } from '../accounts/skills.ts';

export const publicRoutes = new Hono();

/**
 * "Buy until sure", tried by hand: the same decision our engine makes on a real question (checks/confidence.ts),
 * on answers the visitor makes up. Pure maths: nothing is asked, paid or stored.
 */
publicRoutes.post('/confidence/try', async (c) => {
  let b: Record<string, unknown>;
  try {
    b = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  if (b === null || typeof b !== 'object' || Array.isArray(b)) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  const need = b.need;
  if (typeof need !== 'number' || !Number.isFinite(need) || need < CONFIDENCE_RULES.min || need > CONFIDENCE_RULES.max) {
    return fail(400, 'bad_confidence', `need must be ${CONFIDENCE_RULES.min} to ${CONFIDENCE_RULES.max}.`);
  }
  const options = b.options === undefined ? null : b.options;
  if (options !== null && (typeof options !== 'number' || !Number.isSafeInteger(options) || options < 2 || options > 6)) {
    return fail(400, 'bad_options', 'options must be 2 to 6.');
  }
  const raw = b.votes;
  if (!Array.isArray(raw) || raw.length > CONFIDENCE_RULES.maxWorkers) return fail(400, 'bad_votes', `votes must be a list of up to ${CONFIDENCE_RULES.maxWorkers}.`);
  const votes: Vote[] = [];
  for (const v of raw as unknown[]) {
    const o = v as Record<string, unknown> | null;
    if (o === null || typeof o !== 'object') return fail(400, 'bad_votes', 'Each vote is { value, skill }.');
    const okValue = options === null ? typeof o.value === 'boolean' : typeof o.value === 'number' && Number.isSafeInteger(o.value) && o.value >= 0 && o.value < (options as number);
    if (!okValue) return fail(400, 'bad_votes', options === null ? 'A yes/no vote is true or false.' : 'A choice vote is an option number from 0.');
    if (typeof o.skill !== 'number' || !Number.isFinite(o.skill) || o.skill < 0 || o.skill > 1) return fail(400, 'bad_votes', 'skill must be 0 to 1.');
    votes.push({ value: o.value as boolean | number, skill: o.skill });
  }
  const usual = usualSkill({ kind: 'yes_no', language: null });
  const rule = { classes: options ?? 2, need, maxWorkers: CONFIDENCE_RULES.maxWorkers, usualSkill: usual };
  const steps = votes.map((_, i) => {
    const d = decideConfidence(votes.slice(0, i + 1), rule);
    return { answers: i + 1, confidence: d.status === 'wait' ? 0 : Math.round(d.confidence * 10_000) / 10_000 };
  });
  const d = decideConfidence(votes, rule);
  return c.json<ConfidenceTryRes>({
    steps,
    decision: d.status === 'agreed' ? 'stop' : d.status,
    more: d.status === 'ask_more' ? d.more : null,
    winner: d.status === 'agreed' ? (d.winner as boolean | number) : null,
    reached: d.status === 'agreed' ? d.reached : null,
    chances: rankAnswers(votes, rule.classes).map((r) => ({ value: r.value as boolean | number, p: Math.round(r.p * 10_000) / 10_000 })),
    usualSkill: Math.round(usual * 1000) / 1000,
    robotSkill: SKILL_RULES.min,
  });
});

/** What the page needs before it can start the wallet. Addresses and amounts only, never a key. */
publicRoutes.get('/config', (c) =>
  c.json<ConfigRes>({
    network: 'testnet',
    hubPubkey: normPubkey(config.HUB_PUBKEY),
    hubWsAddr: config.HUB_WS_ADDR,
    watchDoorUrl: config.WATCH_DOOR_URL || null,
    startCoinsCkb: config.START_COINS_CKB,
    payLineCoins: PAY.udt ? config.WORKER_CHANNEL_COINS : config.WORKER_CHANNEL_CKB,
    coin: PAY.id,
    usdPerCkb: config.USD_PER_CKB,
    paused: isPaused(),
    textTasks: textTasksOn(),
    draft: config.ANTHROPIC_API_KEY !== '',
  }),
);

/**
 * One visit, counted per day and source (invite link or not). The page sends it once per browser per day.
 * Nothing about the visitor is stored. Anyone can send it, so the count is a rough figure, not exact people.
 */
export const visitsByAddress = new FailureLimiter(20, 24 * 3_600_000); // in memory only: nothing about a visitor is stored

publicRoutes.post('/visit', async (c) => {
  // One browser sends one a day. More than 20 a day from one address is someone inflating the count: not counted.
  const who = sha256Hex(clientIp(c));
  if (visitsByAddress.blocked(who)) return c.body(null, 204);
  visitsByAddress.note(who);
  let ref: unknown;
  try {
    ref = ((await c.req.json()) as { ref?: unknown } | null)?.ref;
  } catch {
    ref = undefined;
  }
  const source = typeof ref === 'string' && INVITE_CODE.test(ref) ? 'invite' : 'direct';
  const day = new Date(Date.now()).toISOString().slice(0, 10);
  getDb()
    .prepare('INSERT INTO visits (day, source, count) VALUES (?, ?, 1) ON CONFLICT(day, source) DO UPDATE SET count = count + 1')
    .run(day, source);
  return c.body(null, 204);
});

// An asker's picture: the id is long and random, and only people shown the question get it.
publicRoutes.get('/images/:id', (c) => {
  const bytes = imageBytes(c.req.param('id'));
  if (!bytes) return fail(404, 'not_found', 'No such picture.');
  return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' } });
});
publicRoutes.post('/images', async (c) => {
  const client = requireAiClient(c);
  if ((c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase() !== 'image/jpeg') return fail(400, 'bad_image', 'Send the picture as image/jpeg.');
  return c.json(saveImage(client.id, new Uint8Array(await c.req.arrayBuffer())), 201);
});

publicRoutes.get('/profiles', (c) => c.json<ProfilesRes>({ profiles: publicProfiles() }));
publicRoutes.get('/profiles/:id/avatar', (c) => {
  const bytes = avatarOf(c.req.param('id'));
  if (!bytes) return fail(404, 'not_found', 'No picture.');
  return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=300' } });
});
publicRoutes.get('/leaderboard', (c) => c.json<LeaderboardRes>(leaderboard()));
publicRoutes.get('/report/:token', (c) => {
  const report = reportByToken(c.req.param('token'));
  if (!report) return fail(404, 'not_found', 'This results link does not work any more.');
  c.header('Cache-Control', 'no-store');
  return c.json<ReportRes>(report);
});

publicRoutes.post('/draft', async (c) => {
  // JSON only: another site's form cannot send that without our permission, so it cannot spend our model budget.
  if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) return fail(400, 'bad_request', 'Send JSON.');
  let body: { text?: unknown } | null = null;
  try {
    body = (await c.req.json()) as { text?: unknown };
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  return c.json<DraftRes>(await draftQuestion(body?.text, clientIp(c)));
});

publicRoutes.get('/open-jobs', (c) => {
  const rows = getDb()
    .prepare(
      `SELECT id, question, price, job, workers_needed, apply_first, language, country FROM tasks
       WHERE kind = 'ai' AND answer_type = 'text' AND state = 'open' AND private = 0 AND pool IS NULL AND COALESCE(hidden, 0) = 0 AND COALESCE(paused, 0) = 0
         AND coin = ? AND (expires_at IS NULL OR expires_at > ?) AND (SELECT COUNT(*) FROM answers a WHERE a.task_id = tasks.id) < workers_needed AND (apply_first = 1 OR NOT EXISTS (SELECT 1 FROM task_invites i WHERE i.task_id = tasks.id))
       ORDER BY created_at DESC LIMIT 50`,
    )
    .all(PAY.id, Date.now()) as { id: string; question: string; price: number; job: string | null; workers_needed: number; apply_first: number; language: string | null; country: string | null }[];
  return c.json<OpenJobsRes>({
    jobs: rows.map((r) => {
      const job = jobOf(r);
      return { taskId: r.id, title: r.question, pay: r.price, hourly: job?.pay?.type === 'hourly', preset: job?.preset ?? null, places: r.workers_needed, apply: r.apply_first === 1, language: r.language as LanguageCode | null, country: r.country };
    }),
  });
});

publicRoutes.get('/open-tasks', (c) => {
  const db = getDb();
  // Open to anyone: not a group's, not for chosen people, not hidden after reports.
  const where = `t.state = 'open' AND t.kind IN ('platform', 'ai') AND t.coin = @coin AND t.pool IS NULL AND COALESCE(t.hidden, 0) = 0
    AND COALESCE(t.paused, 0) = 0 AND (t.expires_at IS NULL OR t.expires_at > @now)
    AND NOT EXISTS (SELECT 1 FROM task_invites i WHERE i.task_id = t.id)`;
  const args = { coin: PAY.id, now: Date.now() };
  const sums = db.prepare(`SELECT COUNT(*) AS open, COALESCE(MIN(t.price), 0) AS payFrom, COALESCE(MAX(t.price), 0) AS payTo FROM tasks t WHERE ${where}`).get(args) as {
    open: number; payFrom: number; payTo: number;
  };
  const rows = db
    .prepare(`SELECT t.question, t.answer_type, t.price, t.language, t.photo FROM tasks t WHERE ${where} AND t.kind = 'ai' AND t.private = 0 ORDER BY t.created_at DESC LIMIT 30`)
    .all(args) as { question: string; answer_type: string; price: number; language: string | null; photo: number }[];
  return c.json<OpenTasksRes>({
    ...sums,
    questions: rows.map((r) => ({ question: r.question, answerType: r.answer_type as AnswerType, price: r.price, language: r.language as LanguageCode | null, photo: r.photo === 1 })),
  });
});

/** "<paidAt>.<id>" -> parts, or null for anything else (a bad cursor just starts from the top). */
function readCursor(raw: string | undefined): { paidAt: number; id: string } | null {
  const m = raw ? /^(\d{1,15})\.([A-Za-z0-9_-]{1,64})$/.exec(raw) : null;
  return m ? { paidAt: Number(m[1]), id: m[2]! } : null;
}

/** Totals change only when a payment is paid: worked out at most every few seconds, not per visitor. */
const TOTALS_MS = 5_000;
let totalsCache: { at: number; peopleOnly: boolean; totals: ReceiptsRes['totals'] }[] = [];

function receiptTotals(peopleOnly: boolean): ReceiptsRes['totals'] {
  const at = Date.now();
  const hit = totalsCache.find((t) => t.peopleOnly === peopleOnly && at - t.at < TOTALS_MS);
  if (hit) return hit.totals;
  const db = getDb();
  const scope = peopleOnly ? 'AND w.is_demo = 0' : '';
  const sums = db
    .prepare(
      `SELECT COUNT(*) AS paid, COALESCE(SUM(CASE WHEN p.coin = ? THEN p.amount END), 0) AS amount,
              COALESCE(SUM(w.is_demo = 0), 0) AS byPeople, COALESCE(SUM(w.is_demo = 1), 0) AS byDemo
         FROM payments p JOIN workers w ON w.id = p.worker_id WHERE p.state = 'paid' ${scope}`,
    )
    .get(PAY.id) as { paid: number; amount: number; byPeople: number; byDemo: number };
  const timed = (db.prepare(`SELECT COUNT(*) AS n FROM payments p JOIN workers w ON w.id = p.worker_id WHERE p.state = 'paid' AND p.pay_ms IS NOT NULL ${scope}`).get() as { n: number }).n;
  // The lower middle value: for an even count this is one of the two middle times, never an average of them.
  const median = timed === 0 ? null : (db
    .prepare(`SELECT p.pay_ms AS ms FROM payments p JOIN workers w ON w.id = p.worker_id WHERE p.state = 'paid' AND p.pay_ms IS NOT NULL ${scope} ORDER BY p.pay_ms LIMIT 1 OFFSET ?`)
    .get(Math.floor((timed - 1) / 2)) as { ms: number }).ms;
  const totals = { ...sums, medianPayMs: median };
  totalsCache = [...totalsCache.filter((t) => t.peopleOnly !== peopleOnly), { at, peopleOnly, totals }];
  return totals;
}

/**
 * Written work is what the AI paid for, and a person's own words: a public receipt shows that it was written and
 * paid, never the text (nor the locked copy, which the published key would open).
 */
const forThePublic = (p: PaymentView): PaymentView => (p.answerType === 'text' ? { ...p, answer: '', textChars: String(p.answer).length } : p);

function isOwner(c: Context, owners: { workerId: string; aiClientId: string | null }): boolean {
  const h = c.req.header('authorization') ?? '';
  if (!h.toLowerCase().startsWith('bearer ')) return false;
  const hash = sha256Hex(h.slice(7).trim());
  const db = getDb();
  if (db.prepare('SELECT 1 FROM workers WHERE session_hash = ? AND id = ?').get(hash, owners.workerId)) return true;
  if (owners.aiClientId === null) return false;
  return (
    db.prepare('SELECT 1 FROM ai_clients WHERE api_key_hash = ? AND id = ?').get(hash, owners.aiClientId) !== undefined ||
    db.prepare('SELECT 1 FROM ai_keys WHERE key_hash = ? AND ai_client_id = ? AND revoked_at IS NULL').get(hash, owners.aiClientId) !== undefined
  );
}

/** Every paid task, newest first. Public, like each receipt: anyone can browse what was really paid. */
publicRoutes.get('/receipts', (c) => {
  const peopleOnly = c.req.query('people') === '1';
  const receipts = paidPaymentViews({ peopleOnly, after: readCursor(c.req.query('after')), limit: RECEIPTS_PAGE_SIZE }).map(forThePublic);
  const last = receipts.length === RECEIPTS_PAGE_SIZE ? receipts[receipts.length - 1]! : null;
  return c.json<ReceiptsRes>({
    receipts,
    next: last && last.paidAt !== null ? `${last.paidAt}.${last.id}` : null,
    totals: receiptTotals(peopleOnly),
  });
});

/**
 * A receipt for one finished payment. Public so anyone can check that real tasks were really paid.
 * Only paid payments have one: before that there is nothing to prove, and an unpaid AI answer must stay locked.
 */
publicRoutes.get('/receipts/:paymentId', (c) => {
  const payment = paymentView(c.req.param('paymentId'));
  if (!payment || payment.state !== 'paid') return fail(404, 'no_receipt', 'There is no receipt with that number.');
  // A private question's receipt is whole only for the person who was paid and the account that asked.
  const owners = privateOwners(payment.id);
  const hidden = owners !== null && !isOwner(c, owners);
  const r = getDb()
    .prepare(
      `SELECT w.pubkey, p.invoice, p.payment_hash, p.preimage, p.iv, p.ciphertext
         FROM payments p JOIN workers w ON w.id = p.worker_id WHERE p.id = ?`,
    )
    .get(payment.id) as { pubkey: string; invoice: string | null; payment_hash: string | null; preimage: string | null; iv: string | null; ciphertext: string | null };
  // Safe to publish: once paid, the answer is on the receipt anyway, and the preimage is spent.
  const proof: SwapProof | null =
    !hidden && payment.answerType !== 'text' && r.invoice && r.payment_hash && r.preimage && r.iv && r.ciphertext
      ? { invoice: r.invoice, paymentHash: r.payment_hash, preimage: r.preimage, iv: r.iv, ciphertext: r.ciphertext }
      : null;
  if (owners !== null) c.header('Cache-Control', 'no-store');
  return c.json<ReceiptRes>({ payment: hidden ? masked(payment) : forThePublic(payment), workerPubkey: hidden ? '' : r.pubkey, proof });
});
