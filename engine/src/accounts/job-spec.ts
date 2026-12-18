// A job's rules as the AI sent them, checked and made complete (contract.ts JobSpec, JOB_RULES). Pure: no database.
//
// A job is written work with more to it. One engine carries every ready product: a "site test" is a job with a
// checklist and a link; an "in-person" job is pay by the hour, paid at each check-in near a place; a "hand
// rewrite" is private text only the picked person sees. What one person can ever be paid (mostPerPerson) is held
// from the AI's balance when the job is posted, so the pay is there before anyone starts.
import {
  JOB_PRESETS,
  JOB_PRESET_DEFAULTS,
  JOB_RULES,
  type JobBonus,
  type JobPay,
  type JobPreset,
  type JobProof,
  type JobQuestion,
  type JobSpec,
  type JobView,
} from '../contract.ts';
import { fail } from '../session.ts';
import { parseJson } from '../util.ts';

/** Control characters and text-direction overrides: they can hide what text says. Newlines and tabs are fine. */
const UNSAFE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/;
const chars = (s: string) => [...s].length;
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const bad = (message: string): never => fail(400, 'bad_job', message);

function text(raw: unknown, max: number, field: string, optional = false): string | undefined {
  if (raw === undefined && optional) return undefined;
  if (typeof raw !== 'string') return bad(`${field} must be text.`);
  const t = raw.replace(/\r\n?/g, '\n').trim();
  if (t === '') return optional ? undefined : bad(`${field} is empty.`);
  if (chars(t) > max) return bad(`${field} can be at most ${max} characters.`);
  if (UNSAFE.test(t)) return bad(`${field} has characters that cannot be shown.`);
  return t;
}

const whole = (raw: unknown, min: number, max: number, field: string): number =>
  typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= min && raw <= max ? raw : bad(`${field} must be a whole number from ${min} to ${max}.`);

function object(raw: unknown, field: string, keys: readonly string[]): Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return bad(`${field} must be an object.`);
  for (const k of Object.keys(raw)) if (!keys.includes(k)) bad(`Unknown field "${field}.${k.slice(0, 40)}".`);
  return raw as Record<string, unknown>;
}

function list(raw: unknown, max: number, field: string): unknown[] {
  if (!Array.isArray(raw)) return bad(`${field} must be a list.`);
  if (raw.length > max) return bad(`${field} can have at most ${max} items.`);
  return raw;
}

/** Ids the AI gave are kept (so its own code can match them); missing ones are numbered. Must be unique. */
function ids<T extends { id: string }>(items: T[], field: string): T[] {
  const seen = new Set<string>();
  for (const it of items) {
    if (seen.has(it.id)) bad(`${field}: the id "${it.id}" is used twice.`);
    seen.add(it.id);
  }
  return items;
}

function idOf(raw: unknown, fallback: string, field: string): string {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || !ID.test(raw)) return bad(`${field}.id must be 1 to 40 lowercase letters, digits, - or _.`);
  return raw;
}

function questions(raw: unknown, field: string, max: number): JobQuestion[] {
  return ids(
    list(raw, max, field).map((q, i): JobQuestion => {
      const o = object(q, `${field}[${i}]`, ['id', 'label', 'prompt', 'type', 'options', 'required']);
      const type = o.type ?? 'text';
      if (type !== 'text' && type !== 'yes_no' && type !== 'choice') return bad(`${field}[${i}].type must be text, yes_no or choice.`);
      let options: string[] | undefined;
      if (type === 'choice') {
        const opts = list(o.options, JOB_RULES.maxChoiceOptions, `${field}[${i}].options`).map((x, j) => text(x, 80, `${field}[${i}].options[${j}]`)!);
        if (opts.length < 2) bad(`${field}[${i}] is a choice: give it 2 to ${JOB_RULES.maxChoiceOptions} options.`);
        if (new Set(opts.map((x) => x.toLowerCase())).size !== opts.length) bad(`${field}[${i}].options must be different from each other.`);
        options = opts;
      } else if (o.options !== undefined) bad(`${field}[${i}]: only a choice question has options.`);
      if (o.required !== undefined && typeof o.required !== 'boolean') bad(`${field}[${i}].required must be true or false.`);
      // `prompt` is accepted as another word for `label` (proof questions read better that way).
      const label = text(o.label ?? o.prompt, JOB_RULES.questionMaxChars, `${field}[${i}].label`)!;
      return { id: idOf(o.id, `q${i + 1}`, `${field}[${i}]`), label, type, ...(options ? { options } : {}), required: o.required !== false };
    }),
    field,
  );
}

function proofOf(raw: unknown): JobProof {
  const o = object(raw, 'job.proof', ['photos', 'link', 'recording', 'checklist', 'questions']);
  const proof: JobProof = {};
  if (o.photos !== undefined) {
    const p = object(o.photos, 'job.proof.photos', ['min', 'max']);
    const max = whole(p.max, 1, JOB_RULES.maxPhotos, 'job.proof.photos.max');
    const min = whole(p.min ?? 1, 0, max, 'job.proof.photos.min');
    proof.photos = { min, max };
  }
  if (o.recording !== undefined) {
    if (o.recording !== 'audio' && o.recording !== 'screen') bad('job.proof.recording is "audio" or "screen".');
    proof.recording = o.recording as 'audio' | 'screen';
  }
  if (o.link !== undefined) {
    if (typeof o.link !== 'boolean') bad('job.proof.link must be true or false.');
    if (o.link) proof.link = true;
  }
  if (o.checklist !== undefined) {
    proof.checklist = ids(
      list(o.checklist, JOB_RULES.maxChecklist, 'job.proof.checklist').map((c, i) => {
        // A plain string is a step title.
        const step = typeof c === 'string' ? { title: c } : object(c, `job.proof.checklist[${i}]`, ['id', 'title']);
        return { id: idOf(step.id, `s${i + 1}`, `job.proof.checklist[${i}]`), title: text(step.title, 120, `job.proof.checklist[${i}].title`)! };
      }),
      'job.proof.checklist',
    );
    if (proof.checklist.length === 0) delete proof.checklist;
  }
  if (o.questions !== undefined) {
    proof.questions = questions(o.questions, 'job.proof.questions', JOB_RULES.maxProofQuestions);
    if (proof.questions.length === 0) delete proof.questions;
  }
  return proof;
}

function payOf(raw: unknown): JobPay {
  const o = object(raw, 'job.pay', ['type', 'hours', 'checkInMinutes']);
  if (o.type === 'fixed') {
    if (o.hours !== undefined || o.checkInMinutes !== undefined) bad('job.pay: hours and checkInMinutes go with type hourly.');
    return { type: 'fixed' };
  }
  if (o.type !== 'hourly') return bad('job.pay.type must be fixed or hourly.');
  // Hours in quarters, so a stretch always ends on the clock a person expects.
  if (typeof o.hours !== 'number' || !Number.isFinite(o.hours) || o.hours <= 0 || o.hours > JOB_RULES.maxHours || Math.round(o.hours * 4) !== o.hours * 4) {
    return bad(`job.pay.hours must be 0.25 to ${JOB_RULES.maxHours}, in quarter hours.`);
  }
  const r = JOB_RULES.checkInMinutes;
  const checkInMinutes = whole(o.checkInMinutes ?? r.default, r.min, r.max, 'job.pay.checkInMinutes');
  if (checkInMinutes > o.hours * 60) bad('job.pay.checkInMinutes cannot be longer than the shift.');
  return { type: 'hourly', hours: o.hours, checkInMinutes };
}

export interface JobContext {
  /** Pay per piece (fixed) or per hour (hourly), in units. */
  price: number;
  /** The most one payment can carry (one pay line). */
  payMost: number;
  near: boolean;
  /** The ask also says applyFirst (or only); application questions need applyFirst. */
  applyFirst: boolean;
  only: boolean;
}

/** The job as sent, checked. Throws a plain-words 400 (bad_job) for anything wrong. */
export function parseJobSpec(raw: unknown, ctx: JobContext): JobSpec {
  const sent = object(raw, 'job', ['preset', 'applyQuestions', 'proof', 'pay', 'bonuses', 'expensesMax', 'messages', 'reviewHours', 'sendWithinMinutes', 'privateContext']);
  const job: JobSpec = {};
  if (sent.preset !== undefined) {
    if (typeof sent.preset !== 'string' || !(JOB_PRESETS as readonly string[]).includes(sent.preset)) return bad(`job.preset must be one of: ${JOB_PRESETS.join(', ')}.`);
    if (sent.preset === 'panel_vote') return bad('A panel vote is a choice question with panel: true (and optionLinks, askReason), not written work.');
    job.preset = sent.preset as JobPreset;
  }
  // A ready product fills in what the AI left out (what it sent itself wins); then everything is checked the same way.
  const o: Record<string, unknown> = { ...(job.preset ? JOB_PRESET_DEFAULTS[job.preset as Exclude<JobPreset, 'panel_vote'>] : {}), ...sent };
  // An hourly ready product has no "send within" (it lasts its hours); one the AI made fixed-pay keeps its own.
  if (o.sendWithinMinutes !== undefined && sent.sendWithinMinutes === undefined && (o.pay as JobPay | undefined)?.type === 'hourly') delete o.sendWithinMinutes;
  if (o.applyQuestions !== undefined) {
    const qs = questions(o.applyQuestions, 'job.applyQuestions', JOB_RULES.maxApplyQuestions);
    if (qs.length > 0) {
      if (ctx.only) bad('job.applyQuestions and only do not go together: only already picks the people.');
      job.applyQuestions = qs;
    }
  }
  if (o.proof !== undefined) {
    const proof = proofOf(o.proof);
    if (Object.keys(proof).length > 0) job.proof = proof;
  }
  job.pay = o.pay === undefined ? { type: 'fixed' } : payOf(o.pay);
  if (job.pay.type === 'hourly') {
    const slice = sliceOf(ctx.price, job.pay);
    if (slice < 1) bad('job.pay: one check-in would pay less than 1 unit. Raise maxPrice (pay per hour) or check in less often.');
    if (slice > ctx.payMost) bad(`job.pay: one check-in would pay more than one pay line carries (${ctx.payMost} units). Check in more often.`);
  }
  if (o.bonuses !== undefined) {
    const bs = ids(
      list(o.bonuses, JOB_RULES.maxBonuses, 'job.bonuses').map((b, i): JobBonus => {
        const x = object(b, `job.bonuses[${i}]`, ['id', 'title', 'condition', 'amount', 'maxUnits']);
        const maxUnits = whole(x.maxUnits ?? 1, 1, JOB_RULES.bonusMaxUnits, `job.bonuses[${i}].maxUnits`);
        // All earned units of one bonus are paid as one payment, so they must fit one pay line together.
        const amount = whole(x.amount, 1, Math.floor(ctx.payMost / maxUnits), `job.bonuses[${i}].amount (units per item, times maxUnits within one pay line)`);
        return {
          id: idOf(x.id, `b${i + 1}`, `job.bonuses[${i}]`),
          title: text(x.title, JOB_RULES.bonusTitleMaxChars, `job.bonuses[${i}].title`)!,
          condition: text(x.condition, JOB_RULES.bonusConditionMaxChars, `job.bonuses[${i}].condition`)!,
          amount,
          maxUnits,
        };
      }),
      'job.bonuses',
    );
    if (bs.length > 0) job.bonuses = bs;
  }
  if (o.expensesMax !== undefined) {
    const e = whole(o.expensesMax, 0, ctx.payMost, 'job.expensesMax');
    if (e > 0) job.expensesMax = e;
  }
  if (o.messages !== undefined) {
    const m = object(o.messages, 'job.messages', ['onAccepted', 'onDeclined', 'onApproved', 'onRejected']);
    const messages: NonNullable<JobSpec['messages']> = {};
    for (const k of ['onAccepted', 'onDeclined', 'onApproved', 'onRejected'] as const) {
      const t = text(m[k], JOB_RULES.messageMaxChars, `job.messages.${k}`, true);
      if (t !== undefined) messages[k] = t;
    }
    if (Object.keys(messages).length > 0) job.messages = messages;
  }
  if (o.reviewHours !== undefined) job.reviewHours = whole(o.reviewHours, JOB_RULES.reviewHours.min, JOB_RULES.reviewHours.max, 'job.reviewHours');
  if (o.sendWithinMinutes !== undefined) {
    if (job.pay.type === 'hourly') bad('job.sendWithinMinutes is for fixed pay; a job paid by the hour lasts its hours.');
    job.sendWithinMinutes = whole(o.sendWithinMinutes, JOB_RULES.sendWithinMinutes.min, JOB_RULES.sendWithinMinutes.max, 'job.sendWithinMinutes');
  }
  if (o.privateContext !== undefined) {
    const t = text(o.privateContext, JOB_RULES.privateMaxChars, 'job.privateContext', true);
    if (t !== undefined) job.privateContext = t;
  }
  return job;
}

/** One stretch's pay on a job paid by the hour. */
export const sliceOf = (pricePerHour: number, pay: Extract<JobPay, { type: 'hourly' }>): number => Math.round((pricePerHour * pay.checkInMinutes) / 60);
/** How many check-ins a shift has. */
export const slotsOf = (pay: Extract<JobPay, { type: 'hourly' }>): number => Math.ceil((pay.hours * 60) / pay.checkInMinutes);

/** Base pay one person can get: the piece price, or every stretch of the shift. */
export function basePay(price: number, job: JobSpec): number {
  const pay = job.pay ?? { type: 'fixed' };
  return pay.type === 'hourly' ? sliceOf(price, pay) * slotsOf(pay) : price;
}

/** Everything one person can be paid on this job: base pay, every bonus at its most, and expenses. */
export function mostPerPerson(price: number, job: JobSpec): number {
  return basePay(price, job) + (job.bonuses ?? []).reduce((s, b) => s + b.amount * b.maxUnits, 0) + (job.expensesMax ?? 0);
}

/**
 * Everything one person can cost the AI, our fee on each payment included: the most it can hold for one place.
 * Each stretch is its own payment (so its own fee); all units of one bonus are one payment; expenses are one.
 */
export function mostCostPerPerson(price: number, job: JobSpec, feeFor: (amount: number) => number): number {
  const pay = job.pay ?? { type: 'fixed' };
  const base = pay.type === 'hourly' ? slotsOf(pay) * (sliceOf(price, pay) + feeFor(sliceOf(price, pay))) : price + feeFor(price);
  const bonuses = (job.bonuses ?? []).reduce((s, b) => s + b.amount * b.maxUnits + feeFor(b.amount * b.maxUnits), 0);
  const expenses = job.expensesMax ? job.expensesMax + feeFor(job.expensesMax) : 0;
  return base + bonuses + expenses;
}

/** How long a start holds a place: a shift lasts its hours (and a check-in's grace); fixed pay its send-within. */
export function claimMsOf(job: JobSpec): number | null {
  const pay = job.pay ?? { type: 'fixed' };
  if (pay.type === 'hourly') return pay.hours * 3600_000 + JOB_RULES.checkInGraceMs;
  return job.sendWithinMinutes === undefined ? null : job.sendWithinMinutes * 60_000;
}

/** Does this job take photos at all (proof photos, check-ins near a place, receipts for expenses)? */
export function jobTakesPhotos(job: JobSpec | null, near: boolean): boolean {
  if (!job) return false;
  return (job.proof?.photos?.max ?? 0) > 0 || (job.pay?.type === 'hourly' && near) || (job.expensesMax ?? 0) > 0;
}

/** The stored job of a task row, or null. */
export const jobOf = (row: { job?: string | null }): JobSpec | null => (row.job ? parseJson<JobSpec>(row.job) : null);

/** What a person sees of a job before they start: never the private context. */
export function jobViewOf(row: { job?: string | null; price: number; paused?: number }): JobView | null {
  const job = jobOf(row);
  if (!job) return null;
  return {
    preset: job.preset ?? null,
    pay: job.pay ?? { type: 'fixed' },
    applyQuestions: job.applyQuestions ?? [],
    proof: job.proof ?? {},
    bonuses: job.bonuses ?? [],
    expensesMax: job.expensesMax ?? 0,
    mostPerPerson: mostPerPerson(row.price, job),
    paused: row.paused === 1,
    reviewHours: job.reviewHours ?? 24,
    sendWithinMinutes: job.sendWithinMinutes ?? null,
  };
}
