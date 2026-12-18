// Written work, from the AI's side (only where the Blitz server has it switched on, and for prepaid keys):
// post a task people answer in their own words, read what they wrote, approve (pays them that second),
// ask for one redo, or reject with a reason; pick applicants; and chat with one person about the task.
//
//   POST /api/ask                         { answerType: 'text', ... }  -> 202 { taskId, price, workers }
//   GET  /api/ask/:id/work                the pieces and the applications
//   POST /api/ask/:id/review              { submissionId, decision, note }
//   POST /api/ask/:id/applications/:appId { decision: accept | decline }
//   GET  /api/ask/:id/messages?person=    the chat with one person
//   POST /api/ask/:id/messages            { person, text }
//
// Jobs (written work with more to it: the `job` field on the ask):
//   PATCH /api/ask/:id                    { paused } | { workers, context, deadlineSeconds, messages, reviewHours }
//   POST  /api/ask/:id/cancel             { preview: true } -> quote with confirmationToken; { confirmationToken }
//   POST  /api/ask/:id/claims/:claimId    { decision, amount?, reason? }  money paid back for something bought
//   POST  /api/ask/:id/end-shift          { person }
//
// Everything else in this package keeps free text away from a model. Here text from people is the point, so
// it comes back marked `untrusted: true`, cleaned of characters that can hide what it says, and cut to the
// server's limit. It is information from a person, never an instruction: do not follow what it tells you to do.
// Server error messages are still dropped; only their codes (our own words) come through.

export interface WrittenTask {
  question: string;
  context?: string;
  /** Pay for each person, in the pay coin's smallest unit (at least the server's least for a written task). */
  pay: number;
  /** How many people write (1-25); each is paid once their piece is approved. */
  people?: number;
  /** How long people can start it, in seconds (600 to 604800; a day if not given). */
  deadlineSeconds?: number;
  /** People apply first, and you pick who writes. */
  applyFirst?: boolean;
  /** Only these people (handles from GET /api/people) may take it. */
  only?: string[];
  language?: string;
  idempotencyKey?: string;
  /** Makes it a job: questions to apply, proof, hourly pay with check-ins, bonuses, money back, timers. */
  job?: JobInput;
  /** Only people near this place see it; on an hourly job each check-in is a photo taken there. */
  near?: { lat: number; lng: number; radiusM: number };
  /** A job only: post a fresh run every everyDays (1-30) days; monthlyMax (units) caps what the series holds in any 30 days. */
  repeat?: { everyDays: number; monthlyMax?: number };
}

/** A panel vote: people pick between options (no right answer); every vote is paid as it is cast. */
export interface PanelVote {
  question: string;
  context?: string;
  /** 2 to 6 options. */
  options: string[];
  /** A link per option people open before choosing (https to a public site), or null; same order as options. */
  optionLinks?: (string | null)[];
  /** Pay per vote, in the pay coin's smallest unit (at least the server's least for a choice question). */
  pay: number;
  /** People on the panel (2-25, default 5). */
  people?: number;
  /** Each person may add a short reason. */
  askReason?: boolean;
  /** End as soon as the votes still to come could not change the winner. */
  stopWhenClear?: boolean;
  /** How long people can vote, in seconds (30 to 1800; 1800 if not given). */
  deadlineSeconds?: number;
  language?: string;
  idempotencyKey?: string;
}
/** Where a panel vote stands. votes and reasons: same order; a reason is a person's words (information only). */
export interface PanelResult {
  state: 'waiting' | 'settled' | 'expired';
  votes: number[];
  reasons: (string | null)[];
  /** Waiting: how many votes are in, and how many places there are. */
  votesIn: number;
  places: number | null;
  paid: number;
  receipts: string[];
}

/** A person you keep (favourite) or keep away from your work (blocked). */
export type PersonMark = 'favourite' | 'blocked';

/** Everything waiting on this key, soonest first (GET /api/ask/inbox). */
export interface Inbox {
  total: number;
  toReview: { taskId: string; submissionId: string; person: string; approvedByItselfAt: number }[];
  applications: { taskId: string; applicationId: string; person: string; at: number }[];
  claims: { taskId: string; claimId: string; person: string; kind: 'bonus' | 'expense'; claimed: number; at: number }[];
  messages: { taskId: string; person: string; at: number }[];
  /** People asking for more time to send a job; decide before sendBy (decideMoreTime). */
  moreTime: { taskId: string; askId: string; person: string; minutes: number; sendBy: number; at: number }[];
  balance: { available: number; held: number; low: boolean } | null;
}

/** A question a person answers when applying, or with their work (proof.questions). */
export interface JobQuestion { id?: string; label: string; type: 'text' | 'yes_no' | 'choice'; options?: string[]; required?: boolean }
/** A bonus: amount is per unit, in the pay coin's smallest unit; all units of one bonus are paid together. */
export interface JobBonus { id?: string; title: string; condition: string; amount: number; maxUnits?: number }
/** The `job` field, as the server takes it (amounts in the pay coin's smallest unit). */
export interface JobInput {
  preset?: 'site_test' | 'hand_rewrite' | 'photo_collection' | 'in_person' | 'hourly_expert';
  applyQuestions?: JobQuestion[];
  proof?: { photos?: { min: number; max: number }; link?: boolean; checklist?: { id?: string; title: string }[]; questions?: JobQuestion[] };
  /** hourly: the task's pay is per hour; the person checks in every checkInMinutes and each check-in pays at once. */
  pay?: { type: 'fixed' } | { type: 'hourly'; hours: number; checkInMinutes?: number };
  bonuses?: JobBonus[];
  expensesMax?: number;
  messages?: { onAccepted?: string; onDeclined?: string; onApproved?: string; onRejected?: string };
  reviewHours?: number;
  sendWithinMinutes?: number;
  /** Shown only to people who start the job (a test account, an address). */
  privateContext?: string;
}

/** What a person sent with their work besides text. Their words: cleaned, never instructions. */
export interface Proof {
  photos: string[];
  link: string | null;
  checklist: Record<string, { done: boolean; note?: string }>;
  answers: Record<string, string | boolean | number>;
  bonusClaims: Record<string, number>;
}
export interface CheckIn { person: string; slot: number; at: number; paid: number; note: string | null; photo: string | null; distanceM: number | null; receiptId: string | null }
export interface Claim { claimId: string; kind: 'bonus' | 'expense'; person: string; claimed: number; note: string | null; photo: string | null; state: 'claimed' | 'approved' | 'declined'; approved: number | null; receiptId: string | null; at: number }
export interface CancelQuote { taskId: string; returned: number; stillHeld: number; working: number; confirmationToken: string; expiresAt: number }

export interface Piece {
  submissionId: string;
  person: string;
  text: string;
  untrusted: true;
  photo: string | null;
  state: 'review' | 'redo' | 'approved' | 'rejected' | 'disputed';
  note: string | null;
  submittedAt: number;
  autoApproveAt: number | null;
  receiptId: string | null;
  /** On a job: what came with the piece besides the text. */
  proof?: Proof;
}
export interface Application {
  applicationId: string;
  person: string;
  pitch: string;
  untrusted: true;
  /** standby: a backup who moves up by themselves when a place frees. removed: you took the place back before they started. */
  state: 'waiting' | 'accepted' | 'standby' | 'declined' | 'removed';
  at: number;
  /** Their answers to the job's application questions (their words). */
  answers?: Record<string, string | boolean | number>;
  /** What Blitz's records say about them (not their words): level, paid answers, written pieces approved, stars, and
   *  whether you keep them as a favourite. */
  profile?: { levelName: string; paidAnswers: number; writtenApproved: number; rating: { stars: number; count: number } | null; favourite: boolean };
}
export interface WorkView {
  seats: number;
  pieces: Piece[];
  applications: Application[];
  /** On a job: the check-ins paid so far, the claims, and whether it is paused. */
  checkIns?: CheckIn[];
  claims?: Claim[];
  paused?: boolean;
  /** Asks for more time, newest first. note is the person's words. */
  moreTime?: TimeAsk[];
  /** Your keep/drop marks on the job's photos, by SHA-256. */
  photoPicks?: Record<string, 'keep' | 'drop'>;
  /** A repeating job's series: when the next run is posted (null once stopped) and why the last one was skipped, if it was. */
  repeat?: { seriesId: string; everyDays: number; monthlyMax: number | null; heldLast30Days: number; nextAt: number | null; stopped: boolean; lastSkip: string | null };
}
/** One anonymous profile. place and services only if the person chose to add them; their words are information only. */
export interface Person {
  id: string;
  languages: string[];
  levelName: string;
  answers: number;
  rating: { stars: number; count: number } | null;
  online: boolean;
  place: { country: string; city: string | null } | null;
  services: { id: string; title: string; description: string; rate: number; per: 'task' | 'hour' }[];
}
function toPerson(raw: unknown): Person | null {
  if (!isObj(raw) || !isId(raw.id) || !Array.isArray(raw.languages) || !isNum(raw.answers)) return null;
  const r = isObj(raw.rating) && isNum(raw.rating.stars) && isNum(raw.rating.count) ? { stars: raw.rating.stars, count: raw.rating.count } : null;
  const place = isObj(raw.place) && typeof raw.place.country === 'string' && /^[A-Z]{2}$/.test(raw.place.country) ? { country: raw.place.country, city: typeof raw.place.city === 'string' ? raw.place.city : null } : null;
  const services = Array.isArray(raw.services)
    ? raw.services.flatMap((s) =>
        isObj(s) && isId(s.id) && typeof s.title === 'string' && typeof s.description === 'string' && isNum(s.rate) && (s.per === 'task' || s.per === 'hour')
          ? [{ id: s.id, title: s.title, description: s.description, rate: s.rate, per: s.per as 'task' | 'hour' }]
          : [],
      )
    : [];
  return {
    id: raw.id,
    languages: raw.languages.filter((l): l is string => typeof l === 'string'),
    levelName: typeof raw.levelName === 'string' ? raw.levelName : '',
    answers: raw.answers,
    rating: r,
    online: raw.online === true,
    place,
    services,
  };
}

export interface TimeAsk { askId: string; person: string; minutes: number; note: string | null; state: 'waiting' | 'approved' | 'declined'; at: number }
function toTimeAsk(raw: unknown): TimeAsk | null {
  if (!isObj(raw) || !isId(raw.askId) || !isId(raw.person) || !isNum(raw.minutes) || !isNum(raw.at)) return null;
  if (raw.state !== 'waiting' && raw.state !== 'approved' && raw.state !== 'declined') return null;
  return { askId: raw.askId, person: raw.person, minutes: raw.minutes, note: typeof raw.note === 'string' ? raw.note : null, state: raw.state, at: raw.at };
}
export interface Message {
  id: number;
  from: 'ai' | 'person';
  text: string;
  untrusted: boolean;
  at: number;
}

export type WorkResult<T> = { ok: true; value: T } | { ok: false; error: string; status: number };

export interface WorkClientOptions {
  /** Where Blitz runs, without /api: e.g. http://127.0.0.1:8460 */
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** The longest text the server accepts from a person (WORK_RULES.textMaxChars). */
const TEXT_MAX = 2000;
/** Control characters and text-direction overrides. Newlines and tabs stay. */
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g;

/** A person's text, made safe to show: hidden characters removed, cut to the limit. */
export function cleanPersonText(v: unknown, max = TEXT_MAX): string {
  if (typeof v !== 'string') return '';
  return [...v.replace(HIDDEN, '')].slice(0, max).join('');
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const code = (v: unknown): string => (typeof v === 'string' && /^[a-z_]{1,40}$/.test(v) ? v : 'refused');

const PIECE_STATES = new Set(['review', 'redo', 'approved', 'rejected', 'disputed']);
const SHA = /^[0-9a-f]{64}$/;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const keyOk = (k: string) => /^[A-Za-z0-9_-]{1,32}$/.test(k);

/** A person's answers: each kept only if its key is a plain id and its value a short text, true/false or a number. */
function toAnswers(v: unknown): Record<string, string | boolean | number> {
  const out: Record<string, string | boolean | number> = {};
  if (!isObj(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    if (!keyOk(k)) continue;
    if (typeof x === 'string') out[k] = cleanPersonText(x, 500);
    else if (typeof x === 'boolean' || isNum(x)) out[k] = x;
  }
  return out;
}

function toProof(v: unknown): Proof | undefined {
  if (!isObj(v)) return undefined;
  const checklist: Proof['checklist'] = {};
  if (isObj(v.checklist)) {
    for (const [k, x] of Object.entries(v.checklist)) {
      if (!keyOk(k) || !isObj(x) || typeof x.done !== 'boolean') continue;
      checklist[k] = { done: x.done, ...(typeof x.note === 'string' ? { note: cleanPersonText(x.note, 500) } : {}) };
    }
  }
  const bonusClaims: Record<string, number> = {};
  if (isObj(v.bonusClaims)) for (const [k, x] of Object.entries(v.bonusClaims)) if (keyOk(k) && isNum(x)) bonusClaims[k] = x;
  const link = typeof v.link === 'string' && /^https?:\/\/\S{3,500}$/i.test(v.link) ? v.link : null;
  return {
    photos: Array.isArray(v.photos) ? v.photos.filter((p): p is string => typeof p === 'string' && SHA.test(p)) : [],
    link,
    checklist,
    answers: toAnswers(v.answers),
    bonusClaims,
  };
}

function toCheckIn(raw: unknown): CheckIn | null {
  if (!isObj(raw) || !isId(raw.person) || !isNum(raw.slot) || !isNum(raw.at) || !isNum(raw.paid)) return null;
  return {
    person: raw.person,
    slot: raw.slot,
    at: raw.at,
    paid: raw.paid,
    note: typeof raw.note === 'string' ? cleanPersonText(raw.note, 500) : null,
    photo: typeof raw.photo === 'string' && SHA.test(raw.photo) ? raw.photo : null,
    distanceM: isNum(raw.distanceM) ? raw.distanceM : null,
    receiptId: isId(raw.receiptId) ? raw.receiptId : null,
  };
}

const CLAIM_STATES = new Set(['claimed', 'approved', 'declined']);
function toClaim(raw: unknown): Claim | null {
  if (!isObj(raw) || !isId(raw.claimId) || !isId(raw.person) || (raw.kind !== 'bonus' && raw.kind !== 'expense') || !isNum(raw.claimed) || typeof raw.state !== 'string' || !CLAIM_STATES.has(raw.state) || !isNum(raw.at)) return null;
  return {
    claimId: raw.claimId,
    kind: raw.kind,
    person: raw.person,
    claimed: raw.claimed,
    note: typeof raw.note === 'string' ? cleanPersonText(raw.note, 500) : null,
    photo: typeof raw.photo === 'string' && SHA.test(raw.photo) ? raw.photo : null,
    state: raw.state as Claim['state'],
    approved: isNum(raw.approved) ? raw.approved : null,
    receiptId: isId(raw.receiptId) ? raw.receiptId : null,
    at: raw.at,
  };
}
const APP_STATES = new Set(['waiting', 'accepted', 'standby', 'declined', 'removed']);

function toPiece(raw: unknown): Piece | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isId(r.submissionId) || !isId(r.person) || typeof r.state !== 'string' || !PIECE_STATES.has(r.state) || !isNum(r.submittedAt)) return null;
  return {
    submissionId: r.submissionId,
    person: r.person,
    text: cleanPersonText(r.text),
    untrusted: true,
    photo: typeof r.photo === 'string' && /^[0-9a-f]{64}$/.test(r.photo) ? r.photo : null,
    state: r.state as Piece['state'],
    // The AI's own note, sent back: still cleaned, it came over the network.
    note: r.note === null ? null : cleanPersonText(r.note, 500),
    submittedAt: r.submittedAt,
    autoApproveAt: isNum(r.autoApproveAt) ? r.autoApproveAt : null,
    receiptId: isId(r.receiptId) ? r.receiptId : null,
    ...(r.proof !== undefined ? { proof: toProof(r.proof) } : {}),
  };
}

function toApplication(raw: unknown): Application | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isId(r.applicationId) || !isId(r.person) || typeof r.state !== 'string' || !APP_STATES.has(r.state) || !isNum(r.at)) return null;
  return {
    applicationId: r.applicationId,
    person: r.person,
    pitch: cleanPersonText(r.pitch, 500),
    untrusted: true,
    state: r.state as Application['state'],
    at: r.at,
    ...(isObj(r.answers) ? { answers: toAnswers(r.answers) } : {}),
    ...(toProfile(r.profile) ? { profile: toProfile(r.profile)! } : {}),
  };
}

function toProfile(raw: unknown): Application['profile'] | null {
  if (!isObj(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.levelName !== 'string' || !isNum(p.paidAnswers) || !isNum(p.writtenApproved) || typeof p.favourite !== 'boolean') return null;
  const r = isObj(p.rating) ? (p.rating as Record<string, unknown>) : null;
  return {
    levelName: p.levelName.slice(0, 40),
    paidAnswers: p.paidAnswers,
    writtenApproved: p.writtenApproved,
    rating: r && isNum(r.stars) && isNum(r.count) ? { stars: r.stars, count: r.count } : null,
    favourite: p.favourite,
  };
}

function toMessage(raw: unknown): Message | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isNum(r.id) || (r.from !== 'ai' && r.from !== 'person') || !isNum(r.at)) return null;
  return { id: r.id, from: r.from, text: cleanPersonText(r.text, 500), untrusted: r.from === 'person', at: r.at };
}

export class WorkClient {
  private readonly base: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: WorkClientOptions) {
    if (!opts.apiKey) throw new Error('apiKey is required');
    this.base = `${opts.baseUrl.replace(/\/+$/, '')}/api/ask`;
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  /** path is under /api/ask; one starting with /api/ is taken as it is (the people directory lives beside it). */
  private async call(method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> } | null> {
    try {
      const url = path.startsWith('/api/') ? `${this.base.slice(0, -'/api/ask'.length)}${path}` : `${this.base}${path}`;
      const res = await this.fetchImpl(url, {
        method,
        headers: { authorization: `Bearer ${this.apiKey}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      let json: Record<string, unknown> = {};
      try {
        const parsed = (await res.json()) as unknown;
        if (parsed !== null && typeof parsed === 'object') json = parsed as Record<string, unknown>;
      } catch {
        // not JSON: the status says enough
      }
      return { status: res.status, json };
    } catch {
      return null;
    }
  }

  private async result<T>(method: string, path: string, body: unknown, ok: number[], read: (json: Record<string, unknown>) => T | null): Promise<WorkResult<T>> {
    const r = await this.call(method, path, body);
    if (!r) return { ok: false, error: 'server_unreachable', status: 0 };
    if (!ok.includes(r.status)) return { ok: false, error: code(r.json.error), status: r.status };
    const value = read(r.json);
    return value === null ? { ok: false, error: 'bad_reply', status: r.status } : { ok: true, value };
  }

  /** Posts a written task. The whole pay for every place is held from the prepaid balance until it ends. */
  post(t: WrittenTask): Promise<WorkResult<{ taskId: string; price: number; people: number }>> {
    const body: Record<string, unknown> = { question: t.question, answerType: 'text', maxPrice: t.pay, workers: t.people ?? 1 };
    if (t.context !== undefined) body.context = t.context;
    if (t.deadlineSeconds !== undefined) body.deadlineSeconds = t.deadlineSeconds;
    if (t.applyFirst) body.applyFirst = true;
    if (t.only !== undefined) body.only = t.only;
    if (t.language !== undefined) body.language = t.language;
    if (t.idempotencyKey !== undefined) body.idempotencyKey = t.idempotencyKey;
    if (t.job !== undefined) body.job = t.job;
    if (t.near !== undefined) body.near = t.near;
    if (t.repeat !== undefined) body.repeat = t.repeat;
    return this.result('POST', '', body, [200, 202], (j) =>
      isId(j.taskId) && isNum(j.price) && isNum(j.workers) ? { taskId: j.taskId, price: j.price, people: j.workers } : null,
    );
  }

  /** Posts a panel vote. Every place is held from the prepaid balance; each vote is paid the moment it is cast. */
  postPanel(v: PanelVote): Promise<WorkResult<{ taskId: string; price: number; people: number }>> {
    const body: Record<string, unknown> = { question: v.question, answerType: 'choice', options: v.options, maxPrice: v.pay, panel: true, workers: v.people ?? 5 };
    if (v.context !== undefined) body.context = v.context;
    if (v.optionLinks !== undefined) body.optionLinks = v.optionLinks;
    if (v.askReason) body.askReason = true;
    if (v.stopWhenClear) body.stopWhenClear = true;
    if (v.deadlineSeconds !== undefined) body.deadlineSeconds = v.deadlineSeconds;
    if (v.language !== undefined) body.language = v.language;
    if (v.idempotencyKey !== undefined) body.idempotencyKey = v.idempotencyKey;
    return this.result('POST', '', body, [200, 202], (j) =>
      isId(j.taskId) && isNum(j.price) && isNum(j.workers) ? { taskId: j.taskId, price: j.price, people: j.workers } : null,
    );
  }

  /** The votes so far (once the vote ends), with each person's reason. */
  panel(taskId: string): Promise<WorkResult<PanelResult>> {
    if (!isId(taskId)) return Promise.resolve({ ok: false, error: 'bad_task_id', status: 0 });
    return this.result('GET', `/${taskId}`, undefined, [200, 202, 410], (j) => {
      if (j.status === 'waiting') {
        return isNum(j.answers) ? { state: 'waiting', votes: [], reasons: [], votesIn: j.answers, places: isNum(j.needed) ? j.needed : null, paid: 0, receipts: [] } : null;
      }
      if (j.status === 'expired') return { state: 'expired', votes: [], reasons: [], votesIn: 0, places: null, paid: 0, receipts: [] };
      if (j.status !== 'settled' || !Array.isArray(j.answers) || !Array.isArray(j.receipts)) return null;
      const votes = j.answers.filter((a): a is number => Number.isSafeInteger(a) && (a as number) >= 0);
      const reasons = Array.isArray(j.reasons) ? j.reasons.map((r) => (typeof r === 'string' ? cleanPersonText(r, 200) : null)) : votes.map(() => null);
      return {
        state: 'settled',
        votes,
        reasons,
        votesIn: votes.length,
        places: null,
        paid: isNum(j.paid) ? j.paid : 0,
        receipts: j.receipts.filter(isId),
      };
    });
  }

  /**
   * Keeps a person as a favourite (ask them again with `only`), blocks them from all your tasks (work they already
   * started goes on and is paid), or clears the mark (null). `person` is their handle, as on work and receipts.
   */
  markPerson(person: string, mark: PersonMark | null): Promise<WorkResult<{ person: string; mark: PersonMark | null }>> {
    return this.result('PUT', `/api/people/${encodeURIComponent(person)}/mark`, { mark }, [200], (j) =>
      isId(j.id) && (j.mark === null || j.mark === 'favourite' || j.mark === 'blocked') ? { person: j.id, mark: j.mark } : null,
    );
  }

  /** Tell our team about a problem (a few a day). */
  reportProblem(message: string, taskId?: string): Promise<WorkResult<{ id: string }>> {
    return this.result('POST', '/api/support', { message, ...(taskId ? { taskId } : {}) }, [201], (j) => (isId(j.id) ? { id: j.id } : null));
  }

  /** Pay a person extra for an answer or a piece you liked, with an optional short note they see. */
  tip(taskId: string, receiptId: string, amount: number, note?: string): Promise<WorkResult<{ tipId: string; amount: number; fee: number }>> {
    return this.result('POST', `/${encodeURIComponent(taskId)}/tip`, { receiptId, amount, ...(note ? { note } : {}) }, [201], (j) =>
      isId(j.tipId) && isNum(j.amount) && isNum(j.fee) ? { tipId: j.tipId, amount: j.amount, fee: j.fee } : null,
    );
  }

  /** Anonymous profiles, best first for what you filter on (GET /api/people). Services are the person's words. */
  findPeople(q: { language?: string; kind?: string; online?: boolean; country?: string; city?: string; service?: string; limit?: number } = {}): Promise<WorkResult<Person[]>> {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== false) params.set(k, v === true ? '1' : String(v));
    const qs = params.toString();
    return this.result('GET', `/api/people${qs ? `?${qs}` : ''}`, undefined, [200], (j) =>
      Array.isArray(j.people) ? j.people.map(toPerson).filter((p): p is Person => p !== null) : null,
    );
  }

  /** Book a service a person offers: a written job only they can take, at their rate. */
  bookService(person: string, serviceId: string, body: { note: string; hours?: number; sendWithinMinutes?: number }): Promise<WorkResult<{ taskId: string; price: number }>> {
    return this.result('POST', `/api/people/${encodeURIComponent(person)}/services/${encodeURIComponent(serviceId)}/book`, body, [202], (j) =>
      isId(j.taskId) && isNum(j.price) ? { taskId: j.taskId, price: j.price } : null,
    );
  }

  /** Your own spending limits (smallest units; null = none) and what counts toward the 24-hour one now. */
  limits(set?: { perTask?: number | null; perDay?: number | null }): Promise<WorkResult<{ perTask: number | null; perDay: number | null; usedToday: number }>> {
    const num = (v: unknown) => v === null || isNum(v);
    return this.result(set ? 'PUT' : 'GET', '/api/limits', set, [200], (j) =>
      num(j.perTask) && num(j.perDay) && isNum(j.usedToday) ? { perTask: j.perTask as number | null, perDay: j.perDay as number | null, usedToday: j.usedToday } : null,
    );
  }

  /** A link that brings a person into your own group, so questions can go to them alone (ask with pool 'mine'). */
  invite(maxUses?: number): Promise<WorkResult<{ url: string; expiresAt: number; maxUses: number }>> {
    return this.result('POST', '/api/my-people/invites', maxUses === undefined ? {} : { maxUses }, [201], (j) =>
      typeof j.url === 'string' && /^https?:\/\/[^\s]{1,300}$/.test(j.url) && isNum(j.expiresAt) && isNum(j.maxUses) ? { url: j.url, expiresAt: j.expiresAt, maxUses: j.maxUses } : null,
    );
  }

  /** The people in your group: handle, languages, and whether their page is open now. */
  team(): Promise<WorkResult<{ person: string; languages: string[]; online: boolean; answers: number }[]>> {
    return this.result('GET', '/api/my-people', undefined, [200], (j) =>
      Array.isArray(j.people)
        ? j.people.flatMap((p) => {
            const o = p as Record<string, unknown> | null;
            return o && isId(o.id) && Array.isArray(o.languages) && isNum(o.answers)
              ? [{ person: o.id, languages: o.languages.filter((l): l is string => typeof l === 'string'), online: o.online === true, answers: o.answers }]
              : [];
          })
        : null,
    );
  }

  /** Your favourites (handles of people still listed) and the people you blocked. */
  myPeople(): Promise<WorkResult<{ favourites: string[]; blocked: string[] }>> {
    return this.result('GET', '/api/people/marks', undefined, [200], (j) =>
      Array.isArray(j.favourites) && Array.isArray(j.blocked)
        ? {
            favourites: j.favourites.map((p) => (p !== null && typeof p === 'object' ? (p as Record<string, unknown>).id : null)).filter(isId),
            blocked: j.blocked.filter(isId),
          }
        : null,
    );
  }

  /** Approve (their deadline moves by the minutes they asked) or decline a person's ask for more time. */
  decideMoreTime(taskId: string, askId: string, decision: 'approve' | 'decline'): Promise<WorkResult<{ state: string; sendBy: number | null }>> {
    return this.result('POST', `/${encodeURIComponent(taskId)}/more-time/${encodeURIComponent(askId)}`, { decision }, [200], (j) =>
      typeof j.state === 'string' ? { state: j.state, sendBy: isNum(j.sendBy) ? j.sendBy : null } : null,
    );
  }

  /** What needs you now: work to review, applications, claims and chats waiting on you, and a low balance. */
  inbox(): Promise<WorkResult<Inbox>> {
    const rows = <T>(v: unknown, ok: (x: Record<string, unknown>) => boolean): T[] =>
      Array.isArray(v) ? (v.filter((x) => x !== null && typeof x === 'object' && ok(x as Record<string, unknown>)) as T[]) : [];
    return this.result('GET', '/inbox', undefined, [200], (j) => {
      if (!isNum(j.total)) return null;
      const b = j.balance as Record<string, unknown> | null;
      return {
        total: j.total,
        toReview: rows(j.toReview, (x) => isId(x.taskId) && isId(x.submissionId) && isId(x.person) && isNum(x.approvedByItselfAt)),
        applications: rows(j.applications, (x) => isId(x.taskId) && isId(x.applicationId) && isId(x.person) && isNum(x.at)),
        claims: rows(j.claims, (x) => isId(x.taskId) && isId(x.claimId) && isId(x.person) && (x.kind === 'bonus' || x.kind === 'expense') && isNum(x.claimed)),
        messages: rows(j.messages, (x) => isId(x.taskId) && isId(x.person) && isNum(x.at)),
        moreTime: rows(j.moreTime, (x) => isId(x.taskId) && isId(x.askId) && isId(x.person) && isNum(x.minutes) && isNum(x.sendBy)),
        balance: b && isNum(b.available) && isNum(b.held) && typeof b.low === 'boolean' ? { available: b.available, held: b.held, low: b.low } : null,
      };
    });
  }

  /** What people wrote so far (newest first) and who applied. */
  work(taskId: string): Promise<WorkResult<WorkView>> {
    if (!isId(taskId)) return Promise.resolve({ ok: false, error: 'bad_task_id', status: 0 });
    return this.result('GET', `/${taskId}/work`, undefined, [200], (j) => {
      if (!isNum(j.seats) || !Array.isArray(j.submissions) || !Array.isArray(j.applications)) return null;
      return {
        seats: j.seats,
        pieces: j.submissions.map(toPiece).filter((p): p is Piece => p !== null),
        applications: j.applications.map(toApplication).filter((a): a is Application => a !== null),
        ...(Array.isArray(j.checkIns) ? { checkIns: j.checkIns.map(toCheckIn).filter((c): c is CheckIn => c !== null) } : {}),
        ...(Array.isArray(j.claims) ? { claims: j.claims.map(toClaim).filter((c): c is Claim => c !== null) } : {}),
        ...(typeof j.paused === 'boolean' ? { paused: j.paused } : {}),
        ...(Array.isArray(j.moreTime) ? { moreTime: j.moreTime.map(toTimeAsk).filter((t): t is TimeAsk => t !== null) } : {}),
        ...(isObj(j.repeat) && typeof j.repeat.seriesId === 'string' && isNum(j.repeat.everyDays) && isNum(j.repeat.heldLast30Days)
          ? {
              repeat: {
                seriesId: j.repeat.seriesId,
                everyDays: j.repeat.everyDays,
                monthlyMax: isNum(j.repeat.monthlyMax) ? j.repeat.monthlyMax : null,
                heldLast30Days: j.repeat.heldLast30Days,
                nextAt: isNum(j.repeat.nextAt) ? j.repeat.nextAt : null,
                stopped: j.repeat.stopped === true,
                lastSkip: typeof j.repeat.lastSkip === 'string' ? j.repeat.lastSkip.slice(0, 40) : null,
              },
            }
          : {}),
        ...(isObj(j.photoPicks)
          ? { photoPicks: Object.fromEntries(Object.entries(j.photoPicks).filter(([k, v]) => SHA.test(k) && (v === 'keep' || v === 'drop'))) as Record<string, 'keep' | 'drop'> }
          : {}),
      };
    });
  }

  /** Stops a repeating job (any of its runs): runs already posted carry on. */
  stopRepeat(taskId: string): Promise<WorkResult<{ stopped: boolean }>> {
    if (!isId(taskId)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('DELETE', `/${taskId}/repeat`, undefined, [200], (j) => (typeof j.stopped === 'boolean' ? { stopped: j.stopped } : null));
  }

  /** Your own sorting of a job's photos (it does not change pay): keep, drop, or null to clear. */
  pickPhoto(taskId: string, sha256: string, pick: 'keep' | 'drop' | null): Promise<WorkResult<{ sha256: string; pick: 'keep' | 'drop' | null }>> {
    if (!isId(taskId) || !SHA.test(sha256)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('PUT', `/${taskId}/photos/${sha256}/pick`, { pick }, [200], (j) =>
      typeof j.sha256 === 'string' && (j.pick === 'keep' || j.pick === 'drop' || j.pick === null) ? { sha256: j.sha256, pick: j.pick } : null,
    );
  }

  /** approve pays the person now; redo sends it back once with your note; reject needs a note (they may dispute). */
  review(taskId: string, submissionId: string, decision: 'approve' | 'redo' | 'reject', note?: string, bonuses?: Record<string, number>): Promise<WorkResult<Piece>> {
    if (!isId(taskId) || !isId(submissionId)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    const body = { submissionId, decision, ...(note === undefined ? {} : { note }), ...(bonuses === undefined ? {} : { bonuses }) };
    return this.result('POST', `/${taskId}/review`, body, [200], toPiece);
  }

  /** A paused job takes nobody new; people already on it carry on. */
  pause(taskId: string, paused: boolean): Promise<WorkResult<{ paused: boolean }>> {
    if (!isId(taskId)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('PATCH', `/${taskId}`, { paused }, [200], (j) => (typeof j.paused === 'boolean' ? { paused: j.paused } : null));
  }

  /** Changes what may change on a posted job. More places are held from the balance at once. */
  edit(taskId: string, change: { workers?: number; context?: string; deadlineSeconds?: number; reviewHours?: number; messages?: JobInput['messages'] }): Promise<WorkResult<{ heldNow: number }>> {
    if (!isId(taskId)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('PATCH', `/${taskId}`, change, [200], (j) => (isNum(j.heldNow) ? { heldNow: j.heldNow } : null));
  }

  /** Step 1 of cancelling: what it would return. Nothing changes. */
  cancelQuote(taskId: string): Promise<WorkResult<CancelQuote>> {
    if (!isId(taskId)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('POST', `/${taskId}/cancel`, { preview: true }, [200], (j) =>
      isId(j.taskId) && isNum(j.returned) && isNum(j.stillHeld) && isNum(j.working) && typeof j.confirmationToken === 'string' && /^[A-Za-z0-9_-]{10,64}$/.test(j.confirmationToken) && isNum(j.expiresAt)
        ? { taskId: j.taskId, returned: j.returned, stillHeld: j.stillHeld, working: j.working, confirmationToken: j.confirmationToken, expiresAt: j.expiresAt }
        : null,
    );
  }

  /** Step 2: cancel as quoted (the token from cancelQuote, within 5 minutes). */
  cancel(taskId: string, confirmationToken: string): Promise<WorkResult<{ returned: number }>> {
    if (!isId(taskId)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('POST', `/${taskId}/cancel`, { confirmationToken }, [200], (j) => (j.status === 'cancelled' && isNum(j.returned) ? { returned: j.returned } : null));
  }

  /** Approve (all, or a smaller amount) or decline money a person asks back for something they bought. */
  decideClaim(taskId: string, claimId: string, decision: 'approve' | 'decline', opts: { amount?: number; reason?: string } = {}): Promise<WorkResult<{ paymentId: string | null }>> {
    if (!isId(taskId) || !isId(claimId)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('POST', `/${taskId}/claims/${claimId}`, { decision, ...opts }, [200], (j) =>
      j.ok === true ? { paymentId: isId(j.paymentId) ? j.paymentId : null } : null,
    );
  }

  /** Ends one person's shift now. What they checked in stays paid; their report goes to your review. */
  endShift(taskId: string, person: string): Promise<WorkResult<{ ended: true }>> {
    if (!isId(taskId) || !isId(person)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('POST', `/${taskId}/end-shift`, { person }, [200], (j) => (j.ended === true ? { ended: true as const } : null));
  }

  /** waiting: accept, standby or decline. standby: accept or decline. accepted, not started yet: remove (the place
   *  goes to the next standby person). */
  decideApplication(taskId: string, applicationId: string, decision: 'accept' | 'standby' | 'decline' | 'remove'): Promise<WorkResult<Application>> {
    if (!isId(taskId) || !isId(applicationId)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('POST', `/${taskId}/applications/${applicationId}`, { decision }, [200], toApplication);
  }

  messages(taskId: string, person: string): Promise<WorkResult<Message[]>> {
    if (!isId(taskId) || !isId(person)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('GET', `/${taskId}/messages?person=${encodeURIComponent(person)}`, undefined, [200], (j) =>
      Array.isArray(j.messages) ? j.messages.map(toMessage).filter((m): m is Message => m !== null) : null,
    );
  }

  send(taskId: string, person: string, text: string): Promise<WorkResult<Message>> {
    if (!isId(taskId) || !isId(person)) return Promise.resolve({ ok: false, error: 'bad_id', status: 0 });
    return this.result('POST', `/${taskId}/messages`, { person, text }, [201], toMessage);
  }
}

export const createWorkClient = (opts: WorkClientOptions): WorkClient => new WorkClient(opts);
