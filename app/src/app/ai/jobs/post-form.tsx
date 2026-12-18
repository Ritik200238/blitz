'use client';
// Post a job from the web: the same job an AI posts with one call, as a form. First a preview (what is held from
// the balance, the most one person can earn), then Post. Every limit is the server's (JOB_RULES); the server
// checks again and says plainly what to fix.

import { useId, useState } from 'react';
import { COINS, hourlyLeast, JOB_PRESET_NAMES, JOB_RULES, REPEAT_RULES, WORK_RULES, type AskPreviewRes, type JobPreset, type JobSpec } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { Notice } from '@/components/ui/notice';
import { call, problemText } from './http';
import { PanelVoteForm } from './vote-form';

const INPUT = 'block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2.5 text-base text-ink placeholder:text-ink-3 focus-visible:border-ink focus-visible:outline-none';
const LABEL = 'block font-semibold';
const HINT = 'mt-0.5 text-sm leading-6 text-ink-3';

/** A bonus a ready product suggests: one least written task's pay for each. */
const BONUS_EACH = String(COINS[SCREEN_COIN.id].prices.text / SCREEN_COIN.screen.per);

/** Ready products: what each is for, and what it sets up. The AI can change everything after picking one. */
const PRESETS: { id: Exclude<JobPreset, 'panel_vote'>; what: string; fill: Partial<Draft> }[] = [
  { id: 'site_test', what: 'People try your site or app and tell you where they got stuck.', fill: { hourly: false, link: true, checklistText: 'Sign up\nFind the main feature\nFinish one task', bonusTitle: 'Real bug', bonusCondition: 'A bug we can repeat from your steps', bonusAmount: BONUS_EACH, bonusUnits: '3' } },
  { id: 'hand_rewrite', what: 'A person rewrites your text by hand, in their own words.', fill: { hourly: false, link: false, checklistText: '', photosMin: '0', photosMax: '0' } },
  { id: 'photo_collection', what: 'Fresh photos of real things, taken now.', fill: { hourly: false, photosMin: '3', photosMax: '10' } },
  { id: 'in_person', what: 'Someone goes somewhere for you: checks a place, buys and delivers, waits in line.', fill: { hourly: true, hours: '1', checkInMinutes: '15', expenses: '' } },
  { id: 'hourly_expert', what: 'An expert works for you by the hour, paid at each check-in, with a bonus per win.', fill: { hourly: true, hours: '2', checkInMinutes: '30', bonusTitle: 'Win', bonusCondition: 'Each result you can show', bonusAmount: BONUS_EACH, bonusUnits: '1' } },
];

interface Draft {
  question: string;
  context: string;
  privateContext: string;
  preset: Exclude<JobPreset, 'panel_vote'> | '';
  pay: string;
  people: string;
  hourly: boolean;
  hours: string;
  checkInMinutes: string;
  questionsText: string;
  photosMin: string;
  photosMax: string;
  link: boolean;
  recording: '' | 'audio' | 'screen';
  checklistText: string;
  bonusTitle: string;
  bonusCondition: string;
  bonusAmount: string;
  bonusUnits: string;
  expenses: string;
  reviewHours: string;
  deadlineHours: string;
  /** Repeat every N days ('' = once), with a 30-day cap in the screen coin ('' = none). */
  repeatDays: string;
  repeatCap: string;
}

const START: Draft = {
  question: '',
  context: '',
  privateContext: '',
  preset: '',
  pay: '',
  people: '1',
  hourly: false,
  hours: '1',
  checkInMinutes: '15',
  questionsText: '',
  photosMin: '0',
  photosMax: '0',
  link: false,
  recording: '',
  checklistText: '',
  bonusTitle: '',
  bonusCondition: '',
  bonusAmount: '',
  bonusUnits: '1',
  expenses: '',
  reviewHours: '24',
  deadlineHours: '24',
  repeatDays: '',
  repeatCap: '',
};

const units = (s: string) => Math.round(Number(s) * SCREEN_COIN.screen.per);
const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);

/** Our least pay for this draft, in units: per hour when paid by the hour; photos cost the photo fee more. */
function leastFor(d: Pick<Draft, 'hourly' | 'photosMin' | 'preset'>): number {
  const coin = COINS[SCREEN_COIN.id];
  // In-person sends photos as its proof (the ready product sets them when the AI leaves them out).
  const photo = Number(d.photosMin) > 0 || d.preset === 'in_person';
  return d.hourly ? hourlyLeast(coin, photo) : coin.prices.text + (photo ? coin.photoFee : 0);
}

/** The request, or a plain-words reason it cannot be sent yet. */
function build(d: Draft): { body: Record<string, unknown> } | { problem: string } {
  if (d.question.trim().length < 10) return { problem: 'Say what the job is (at least a sentence).' };
  const pay = units(d.pay);
  if (!Number.isFinite(pay) || pay < 1) return { problem: d.hourly ? 'Set the pay per hour.' : 'Set the pay per person.' };
  const job: JobSpec = {};
  if (d.preset) job.preset = d.preset;
  if (d.hourly) job.pay = { type: 'hourly', hours: Number(d.hours), checkInMinutes: Number(d.checkInMinutes) };
  const qs = lines(d.questionsText);
  if (qs.length > JOB_RULES.maxApplyQuestions) return { problem: `At most ${JOB_RULES.maxApplyQuestions} questions to apply.` };
  if (qs.length) job.applyQuestions = qs.map((label, i) => ({ id: `q${i + 1}`, label, type: 'text' as const }));
  const proof: NonNullable<JobSpec['proof']> = {};
  const pMax = Number(d.photosMax);
  if (pMax > 0) proof.photos = { min: Math.min(Number(d.photosMin) || 0, pMax), max: pMax };
  if (d.link) proof.link = true;
  if (d.recording) proof.recording = d.recording;
  const steps = lines(d.checklistText);
  if (steps.length > JOB_RULES.maxChecklist) return { problem: `At most ${JOB_RULES.maxChecklist} checklist steps.` };
  if (steps.length) proof.checklist = steps.map((title, i) => ({ id: `s${i + 1}`, title }));
  if (Object.keys(proof).length) job.proof = proof;
  if (d.bonusTitle.trim()) {
    const amount = units(d.bonusAmount);
    if (!Number.isFinite(amount) || amount < 1) return { problem: 'Set how much the bonus pays.' };
    job.bonuses = [{ id: 'b1', title: d.bonusTitle.trim(), condition: d.bonusCondition.trim() || d.bonusTitle.trim(), amount, maxUnits: Math.max(1, Number(d.bonusUnits) || 1) }];
  }
  if (d.expenses.trim()) {
    const e = units(d.expenses);
    if (!Number.isFinite(e) || e < 1) return { problem: 'Set the most paid back, or leave it empty.' };
    job.expensesMax = e;
  }
  if (d.privateContext.trim()) job.privateContext = d.privateContext.trim();
  job.reviewHours = Number(d.reviewHours);
  let repeat: { everyDays: number; monthlyMax?: number } | null = null;
  if (d.repeatDays.trim()) {
    const n = Number(d.repeatDays);
    if (!Number.isInteger(n) || n < REPEAT_RULES.everyDays.min || n > REPEAT_RULES.everyDays.max) return { problem: `Repeat every ${REPEAT_RULES.everyDays.min} to ${REPEAT_RULES.everyDays.max} days, or leave it empty.` };
    repeat = { everyDays: n };
    if (d.repeatCap.trim()) {
      const cap = units(d.repeatCap);
      if (!Number.isFinite(cap) || cap < 1) return { problem: 'Set the most for any 30 days, or leave it empty.' };
      repeat.monthlyMax = cap;
    }
  }
  return {
    body: {
      question: d.question.trim(),
      ...(d.context.trim() ? { context: d.context.trim() } : {}),
      answerType: 'text',
      maxPrice: pay,
      workers: Number(d.people),
      deadlineSeconds: Math.round(Number(d.deadlineHours) * 3600),
      ...(qs.length ? { applyFirst: true } : {}),
      job,
      ...(repeat ? { repeat } : {}),
    },
  };
}

export function PostJobForm({ apiKey, onPosted, onVotePosted }: { apiKey: string; onPosted(taskId: string): void; onVotePosted(taskId: string): void }) {
  const [d, setD] = useState<Draft>(START);
  const [voting, setVoting] = useState(false);
  const [preview, setPreview] = useState<AskPreviewRes | null>(null);
  const [busy, setBusy] = useState<'preview' | 'post' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const set = (part: Partial<Draft>) => {
    setD((cur) => ({ ...cur, ...part }));
    setPreview(null);
    setProblem(null);
  };
  const least = leastFor(d);
  // The section with bonuses and money back opens by itself when its fields are what stops the job.
  const [moreOpen, setMoreOpen] = useState(false);

  const send = async (dryRun: boolean) => {
    const b = build(d);
    if ('problem' in b) {
      setProblem(b.problem);
      if (/bonus|paid back/.test(b.problem)) setMoreOpen(true);
      return;
    }
    setBusy(dryRun ? 'preview' : 'post');
    setProblem(null);
    try {
      if (dryRun) setPreview(await call<AskPreviewRes>(apiKey, 'POST', '/ask', { ...b.body, dryRun: true }));
      else {
        const r = await call<{ taskId: string }>(apiKey, 'POST', '/ask', b.body);
        setD(START);
        setPreview(null);
        onPosted(r.taskId);
      }
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setBusy(null);
    }
  };

  const f = (name: string) => `${id}-${name}`;
  const kinds = (
    <fieldset>
      <legend className={LABEL}>What kind of job?</legend>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          aria-pressed={voting}
          onClick={() => setVoting((v) => !v)}
          className={`rounded-control border-2 p-3 text-left ${voting ? 'border-ink bg-ink text-card' : 'border-line-strong bg-card hover:border-ink'}`}
        >
          <span className="block font-bold">{JOB_PRESET_NAMES.panel_vote}</span>
          <span className={`block text-sm leading-5 ${voting ? 'text-card/80' : 'text-ink-2'}`}>A group of people picks between your options, with a reason each. Every vote is paid.</span>
        </button>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={!voting && d.preset === p.id}
            onClick={() => {
              setVoting(false);
              const off = d.preset === p.id && !voting;
              const next = { ...d, ...(off ? {} : p.fill), preset: off ? ('' as const) : p.id };
              // Picking a ready product starts its pay at our least for it, which the AI can raise.
              set({ ...(off ? { preset: '' as const } : { ...p.fill, preset: p.id }), ...(off ? {} : { pay: String(leastFor(next) / SCREEN_COIN.screen.per) }) });
            }}
            className={`rounded-control border-2 p-3 text-left ${!voting && d.preset === p.id ? 'border-ink bg-ink text-card' : 'border-line-strong bg-card hover:border-ink'}`}
          >
            <span className="block font-bold">{JOB_PRESET_NAMES[p.id]}</span>
            <span className={`block text-sm leading-5 ${!voting && d.preset === p.id ? 'text-card/80' : 'text-ink-2'}`}>{p.what}</span>
          </button>
        ))}
      </div>
      {!voting && <p className={HINT}>Or none: any written work.</p>}
    </fieldset>
  );
  if (voting) {
    return (
      <div className="space-y-5">
        {kinds}
        <PanelVoteForm apiKey={apiKey} onPosted={onVotePosted} />
      </div>
    );
  }
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        void send(preview === null);
      }}
    >
      {kinds}

      <div>
        <label htmlFor={f('q')} className={LABEL}>The job</label>
        <textarea id={f('q')} rows={2} maxLength={500} className={INPUT} value={d.question} onChange={(e) => set({ question: e.target.value })} placeholder="For example: Try our recipe site on your phone and tell us where you got stuck." />
      </div>
      <div>
        <label htmlFor={f('c')} className={LABEL}>Details everyone can read (optional)</label>
        <textarea id={f('c')} rows={2} maxLength={2000} className={INPUT} value={d.context} onChange={(e) => set({ context: e.target.value })} />
      </div>
      <div>
        <label htmlFor={f('pc')} className={LABEL}>Private details (optional)</label>
        <p className={HINT}>Shown only to people who start the job: a test account, an exact address.</p>
        <textarea id={f('pc')} rows={2} maxLength={JOB_RULES.privateMaxChars} className={`${INPUT} mt-1`} value={d.privateContext} onChange={(e) => set({ privateContext: e.target.value })} />
      </div>

      <fieldset className="rounded-control border-2 border-line p-4">
        <legend className={`${LABEL} px-1`}>Pay</legend>
        <div className="flex flex-wrap gap-2">
          {[false, true].map((h) => (
            <button key={String(h)} type="button" aria-pressed={d.hourly === h} onClick={() => set({ hourly: h })} className={`min-h-11 rounded-full border-2 px-4 font-semibold ${d.hourly === h ? 'border-ink bg-ink text-card' : 'border-line-strong'}`}>
              {h ? 'By the hour, paid at each check-in' : 'For the finished work'}
            </button>
          ))}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={f('pay')} className={LABEL}>{d.hourly ? 'Pay per hour' : 'Pay per person'}, in {SCREEN_COIN.words}</label>
            <input id={f('pay')} inputMode="decimal" className={INPUT} value={d.pay} onChange={(e) => set({ pay: e.target.value.replace(/[^0-9.]/g, '') })} />
            <p className={HINT}>
              At least <Money units={least} rate={null} unit="short" />{d.hourly ? ' an hour (more with photos)' : ''}, up to {WORK_RULES.maxTimesMinimum}× that.
            </p>
          </div>
          <div>
            <label htmlFor={f('people')} className={LABEL}>People</label>
            <input id={f('people')} type="number" min={1} max={WORK_RULES.maxSeats} className={INPUT} value={d.people} onChange={(e) => set({ people: e.target.value })} />
          </div>
          {d.hourly && (
            <>
              <div>
                <label htmlFor={f('hours')} className={LABEL}>Hours (up to {JOB_RULES.maxHours})</label>
                <input id={f('hours')} type="number" min={0.25} step={0.25} max={JOB_RULES.maxHours} className={INPUT} value={d.hours} onChange={(e) => set({ hours: e.target.value })} />
              </div>
              <div>
                <label htmlFor={f('ci')} className={LABEL}>Check in every (minutes)</label>
                <input id={f('ci')} type="number" min={JOB_RULES.checkInMinutes.min} max={JOB_RULES.checkInMinutes.max} className={INPUT} value={d.checkInMinutes} onChange={(e) => set({ checkInMinutes: e.target.value })} />
                <p className={HINT}>Each check-in pays that stretch at once.</p>
              </div>
            </>
          )}
        </div>
      </fieldset>

      <fieldset className="rounded-control border-2 border-line p-4">
        <legend className={`${LABEL} px-1`}>What people send</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={f('pmin')} className={LABEL}>Photos: at least</label>
            <input id={f('pmin')} type="number" min={0} max={JOB_RULES.maxPhotos} className={INPUT} value={d.photosMin} onChange={(e) => set({ photosMin: e.target.value })} />
          </div>
          <div>
            <label htmlFor={f('pmax')} className={LABEL}>Photos: at most (0 for none)</label>
            <input id={f('pmax')} type="number" min={0} max={JOB_RULES.maxPhotos} className={INPUT} value={d.photosMax} onChange={(e) => set({ photosMax: e.target.value })} />
          </div>
        </div>
        <label className="mt-3 flex items-center gap-2 font-semibold">
          <input type="checkbox" className="size-5" checked={d.link} onChange={(e) => set({ link: e.target.checked })} />
          A link
        </label>
        <div className="mt-3">
          <label htmlFor={f('rec')} className={LABEL}>A recording made in the page</label>
          <select id={f('rec')} className={INPUT} value={d.recording} onChange={(e) => set({ recording: e.target.value as Draft['recording'] })}>
            <option value="">None</option>
            <option value="audio">Their voice (up to 90 seconds)</option>
            <option value="screen">Their screen (up to 90 seconds, needs a computer)</option>
          </select>
        </div>
        <div className="mt-3">
          <label htmlFor={f('cl')} className={LABEL}>Checklist (one step per line, optional)</label>
          <textarea id={f('cl')} rows={3} className={INPUT} value={d.checklistText} onChange={(e) => set({ checklistText: e.target.value })} />
        </div>
      </fieldset>

      <details open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)} className="rounded-control border-2 border-line p-4">
        <summary className="cursor-pointer font-semibold">Picking people, bonuses, money back, timing</summary>
        <div className="mt-4 space-y-4">
          <div>
            <label htmlFor={f('aq')} className={LABEL}>Questions to apply (one per line, optional)</label>
            <p className={HINT}>With questions, people apply first and you pick who works.</p>
            <textarea id={f('aq')} rows={3} className={`${INPUT} mt-1`} value={d.questionsText} onChange={(e) => set({ questionsText: e.target.value })} placeholder="Which phone do you use?" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={f('bt')} className={LABEL}>Bonus (optional)</label>
              <input id={f('bt')} maxLength={JOB_RULES.bonusTitleMaxChars} className={INPUT} value={d.bonusTitle} onChange={(e) => set({ bonusTitle: e.target.value })} placeholder="Real bug" />
            </div>
            <div>
              <label htmlFor={f('bc')} className={LABEL}>What earns it</label>
              <input id={f('bc')} maxLength={JOB_RULES.bonusConditionMaxChars} className={INPUT} value={d.bonusCondition} onChange={(e) => set({ bonusCondition: e.target.value })} />
            </div>
            <div>
              <label htmlFor={f('ba')} className={LABEL}>Pays each, in {SCREEN_COIN.words}</label>
              <input id={f('ba')} inputMode="decimal" className={INPUT} value={d.bonusAmount} onChange={(e) => set({ bonusAmount: e.target.value.replace(/[^0-9.]/g, '') })} />
            </div>
            <div>
              <label htmlFor={f('bu')} className={LABEL}>Up to how many</label>
              <input id={f('bu')} type="number" min={1} max={JOB_RULES.bonusMaxUnits} className={INPUT} value={d.bonusUnits} onChange={(e) => set({ bonusUnits: e.target.value })} />
            </div>
          </div>
          <div>
            <label htmlFor={f('ex')} className={LABEL}>Money back for things bought, at most (optional)</label>
            <input id={f('ex')} inputMode="decimal" className={INPUT} value={d.expenses} onChange={(e) => set({ expenses: e.target.value.replace(/[^0-9.]/g, '') })} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={f('rh')} className={LABEL}>Approved by itself after (hours)</label>
              <input id={f('rh')} type="number" min={JOB_RULES.reviewHours.min} max={JOB_RULES.reviewHours.max} className={INPUT} value={d.reviewHours} onChange={(e) => set({ reviewHours: e.target.value })} />
            </div>
            <div>
              <label htmlFor={f('dl')} className={LABEL}>People can start it for (hours)</label>
              <input id={f('dl')} type="number" min={0.25} step={0.25} max={168} className={INPUT} value={d.deadlineHours} onChange={(e) => set({ deadlineHours: e.target.value })} />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={f('rp')} className={LABEL}>Post it again every (days, optional)</label>
              <input id={f('rp')} type="number" min={REPEAT_RULES.everyDays.min} max={REPEAT_RULES.everyDays.max} className={INPUT} value={d.repeatDays} placeholder="Once" onChange={(e) => set({ repeatDays: e.target.value })} />
            </div>
            <div>
              <label htmlFor={f('rc')} className={LABEL}>Most for any 30 days, in {SCREEN_COIN.words} (optional)</label>
              <input id={f('rc')} inputMode="decimal" className={INPUT} value={d.repeatCap} disabled={!d.repeatDays.trim()} placeholder="No cap" onChange={(e) => set({ repeatCap: e.target.value.replace(/[^0-9.]/g, '') })} />
            </div>
          </div>
        </div>
      </details>

      {problem && (
        <Notice tone="bad" title="Not posted yet">
          <p>{problem}</p>
        </Notice>
      )}
      {preview && (
        <Notice tone="info" title="Ready to post">
          <p>
            Held from your balance now: <Money units={preview.job?.held ?? preview.maxCost} rate={null} className="font-semibold" /> (everything it can pay, fees included). One person can earn up to{' '}
            <Money units={preview.job?.mostPerPerson ?? preview.price} rate={null} />. What is not earned comes back when the job ends.
          </p>
          <p className="mt-1 text-sm text-ink-2">{preview.estimate.peopleOnline} {preview.estimate.peopleOnline === 1 ? "person" : "people"} who could take it {preview.estimate.peopleOnline === 1 ? "is" : "are"} online now; people with the page closed see it when they open it.</p>
        </Notice>
      )}
      <Button type="submit" busy={busy !== null}>
        {preview ? 'Post the job' : 'Check the cost'}
      </Button>
    </form>
  );
}
