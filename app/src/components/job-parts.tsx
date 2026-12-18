'use client';
// The parts of a job a person sees and fills in (a job is written work with more to it: contract.ts JobSpec):
// what it pays and asks for, the questions to apply, the proof to send (photos, a link, a checklist, answers,
// bonuses earned), and on a job paid by the hour the shift itself: check in every few minutes and each check-in
// is paid within about a second, plus money back for things bought for the job.

import { Recorder } from './recorder';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api, ApiFailure, failureMessage } from '@/lib/api';
import { JOB_PRESET_NAMES, JOB_RULES, type AnswerRes, type JobAnswers, type JobProofReq, type JobQuestion, type JobView, type MyWorkView, type TaskView } from '@/lib/contract';
import { shareLocation, LocationError } from '@/lib/location';
import { PhotoError, shrinkPhoto } from '@/lib/photo';
import { SCREEN_COIN } from '@/lib/format';
import { useSession } from '@/lib/session';
import { clockText, useSecondsLeft } from './task-tags';
import { TEXTAREA } from './write-pad';
import { Button } from './ui/button';
import { Money } from './ui/money';
import { Notice } from './ui/notice';
import { CheckIcon, MinusIcon, PlusIcon } from './ui/icons';

const INPUT =
  'block w-full rounded-control border-2 border-line-strong bg-card px-4 py-3 text-base text-ink placeholder:text-ink-3 ' +
  'focus-visible:border-ink focus-visible:outline-none disabled:opacity-60';

type Hourly = Extract<JobView['pay'], { type: 'hourly' }>;
export const isHourly = (job: JobView | null): job is JobView & { pay: Hourly } => job?.pay.type === 'hourly';
const slices = (price: number, pay: Hourly) => ({ each: Math.round((price * pay.checkInMinutes) / 60), count: Math.ceil((pay.hours * 60) / pay.checkInMinutes) });

// ---------------------------------------------------------------------------------------------
// What the job is
// ---------------------------------------------------------------------------------------------

/** A tag for the task list: the ready product's name, or "Paid while you work" on a shift. */
export function JobTag({ job }: { job: JobView }) {
  return (
    <span className="flex flex-wrap gap-2">
      {job.preset && <span className="rounded-full bg-ink px-2.5 py-0.5 text-xs font-bold text-card">{JOB_PRESET_NAMES[job.preset]}</span>}
      {isHourly(job) && <span className="rounded-full bg-money-soft px-2.5 py-0.5 text-xs font-bold text-money">Paid while you work</span>}
      {job.bonuses.length > 0 && <span className="rounded-full bg-sun px-2.5 py-0.5 text-xs font-bold text-ink">Bonuses</span>}
    </span>
  );
}

/** Everything the job pays and asks for, in plain words, before and while doing it. */
export function JobFacts({ task, rate, privateContext }: { task: TaskView; rate: number | null; privateContext?: string | null }) {
  const job = task.job!;
  const proof = job.proof;
  const asks: string[] = [];
  if (proof.photos) asks.push(proof.photos.min === proof.photos.max ? `${proof.photos.min} photo${proof.photos.min === 1 ? '' : 's'}` : `${proof.photos.min} to ${proof.photos.max} photos`);
  if (proof.link) asks.push('a link (for example a screen recording)');
  if (proof.checklist?.length) asks.push(`a checklist of ${proof.checklist.length} steps`);
  if (proof.questions?.length) asks.push(`${proof.questions.length} short question${proof.questions.length === 1 ? '' : 's'}`);
  return (
    <section aria-label="About this job" className="mt-4 space-y-3 rounded-control bg-sunk p-4 text-sm leading-6">
      {isHourly(job) ? (
        <p>
          <strong>Paid while you work.</strong> <Money units={task.price} rate={rate} className="font-semibold" /> an hour for up to{' '}
          {job.pay.hours} {job.pay.hours === 1 ? 'hour' : 'hours'}. You check in every {job.pay.checkInMinutes} minutes
          {task.near ? ' with a photo where you are' : ' with a line on what you did'}, and each check-in pays{' '}
          <Money units={slices(task.price, job.pay).each} rate={rate} className="font-semibold" /> within about a second. A missed check-in is not paid.
        </p>
      ) : (
        <p>
          Pays <Money units={task.price} rate={rate} className="font-semibold" /> when the AI approves your work.
          {asks.length > 0 && <> Send it with {asks.join(', ')}.</>}
        </p>
      )}
      {job.bonuses.length > 0 && (
        <div>
          <p className="font-semibold">Bonuses you can earn on top</p>
          <ul className="mt-1 space-y-1">
            {job.bonuses.map((b) => (
              <li key={b.id} className="flex flex-wrap justify-between gap-x-3">
                <span dir="auto" className="min-w-0 break-words">
                  <strong>{b.title}</strong>: {b.condition}
                </span>
                <span className="shrink-0 font-semibold">
                  <Money units={b.amount} rate={rate} unit="short" />
                  {b.maxUnits > 1 ? ` each, up to ${b.maxUnits}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {job.expensesMax > 0 && (
        <p>
          Things you buy for the job are paid back, up to <Money units={job.expensesMax} rate={rate} className="font-semibold" />, with a photo of the receipt.
        </p>
      )}
      <p className="text-ink-3">
        All of this is already set aside by the AI, so the pay is there: up to <Money units={job.mostPerPerson} rate={rate} /> for one person.
      </p>
      {privateContext && (
        <div className="rounded-control border-2 border-ink bg-card p-3">
          <p className="font-semibold">Only for you, now that you started</p>
          <p dir="auto" className="mt-1 whitespace-pre-line break-words">{privateContext}</p>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Questions (to apply, or with the work)
// ---------------------------------------------------------------------------------------------

export function QuestionsForm({ questions, answers, onChange, disabled }: { questions: JobQuestion[]; answers: JobAnswers; onChange(a: JobAnswers): void; disabled?: boolean }) {
  const base = useId();
  const set = (id: string, v: string | boolean | number | undefined) => {
    const next = { ...answers };
    if (v === undefined || v === '') delete next[id];
    else next[id] = v;
    onChange(next);
  };
  return (
    <div className="space-y-4">
      {questions.map((q) => {
        const label = `${base}-${q.id}`;
        const v = answers[q.id];
        return (
          <fieldset key={q.id}>
            <legend id={label} dir="auto" className="font-semibold">
              {q.label}
              {q.required === false && <span className="font-normal text-ink-3"> (optional)</span>}
            </legend>
            {q.type === 'text' && (
              <input
                dir="auto"
                aria-labelledby={label}
                className={`${INPUT} mt-2`}
                maxLength={JOB_RULES.answerMaxChars}
                value={typeof v === 'string' ? v : ''}
                disabled={disabled}
                onChange={(e) => set(q.id, e.target.value)}
              />
            )}
            {q.type === 'yes_no' && (
              <div className="mt-2 flex gap-2">
                {[true, false].map((b) => (
                  <Choice key={String(b)} on={v === b} disabled={disabled} onClick={() => set(q.id, b)}>
                    {b ? 'Yes' : 'No'}
                  </Choice>
                ))}
              </div>
            )}
            {q.type === 'choice' && (
              <div className="mt-2 flex flex-wrap gap-2">
                {(q.options ?? []).map((o, i) => (
                  <Choice key={o} on={v === i} disabled={disabled} onClick={() => set(q.id, i)}>
                    {o}
                  </Choice>
                ))}
              </div>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}

function Choice({ on, disabled, onClick, children }: { on: boolean; disabled?: boolean; onClick(): void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`hit min-h-11 rounded-full border-2 px-4 font-semibold ${on ? 'border-ink bg-ink text-card' : 'border-line-strong bg-card text-ink hover:border-ink'} disabled:opacity-60`}
    >
      {children}
    </button>
  );
}

export const missingAnswers = (questions: JobQuestion[], answers: JobAnswers) => questions.filter((q) => q.required !== false && answers[q.id] === undefined);

// ---------------------------------------------------------------------------------------------
// Photos: several, each taken now and uploaded at once (refused while the person is still there)
// ---------------------------------------------------------------------------------------------

interface Shot { photoId: string; preview: string }

export function PhotoSet({ taskId, max, photos, onChange, disabled, label, hint }: {
  taskId: string;
  max: number;
  photos: Shot[];
  onChange(p: Shot[]): void;
  disabled?: boolean;
  label: string;
  hint?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(photos);
  latest.current = photos;
  const picked = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const jpeg = await shrinkPhoto(file);
      const saved = await api.uploadPhoto(taskId, jpeg, file.lastModified);
      onChange([...latest.current, { photoId: saved.photoId, preview: URL.createObjectURL(jpeg) }].slice(0, max));
    } catch (err) {
      setError(err instanceof PhotoError ? err.message : failureMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <p className="font-semibold">{label}</p>
      {hint && <p className="mt-0.5 text-sm leading-6 text-ink-2">{hint}</p>}
      {photos.length > 0 && (
        <ul className="mt-2 grid grid-cols-3 gap-2" aria-label="Photos added">
          {photos.map((p, i) => (
            <li key={p.photoId} className="relative overflow-hidden rounded-control bg-sunk">
              {/* eslint-disable-next-line @next/next/no-img-element -- a local blob preview */}
              <img src={p.preview} alt={`Photo ${i + 1}`} className="block aspect-square w-full object-cover" />
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange(photos.filter((x) => x.photoId !== p.photoId))}
                className="absolute right-1 top-1 rounded-full bg-ink px-2 py-0.5 text-xs font-bold text-card"
              >
                Remove<span className="sr-only"> photo {i + 1}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-2 text-sm font-semibold text-bad">{error}</p>}
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void picked(f);
        }}
      />
      {photos.length < max && (
        <Button variant="secondary" size="md" className="mt-2" busy={busy} disabled={disabled} onClick={() => input.current?.click()}>
          {photos.length === 0 ? 'Take photo' : 'Add another photo'}
        </Button>
      )}
      <p className="mt-1 text-xs text-ink-3">
        {photos.length} of {max}. No faces, no number plates, nothing inside anyone’s home. Hidden data such as your location is removed.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Proof sent with the work
// ---------------------------------------------------------------------------------------------

export interface ProofDraft {
  photos: Shot[];
  link: string;
  checklist: Record<string, { done: boolean | null; note: string }>;
  answers: JobAnswers;
  bonusClaims: Record<string, number>;
  recordingId: string | null;
}
export const emptyProof = (): ProofDraft => ({ photos: [], link: '', checklist: {}, answers: {}, bonusClaims: {}, recordingId: null });

/** What still has to be filled in before the work can go, in plain words; null when it can. */
export function proofMissing(job: JobView, d: ProofDraft): string | null {
  const p = job.proof;
  if (p.photos && d.photos.length < p.photos.min) return `Add ${p.photos.min - d.photos.length} more photo${p.photos.min - d.photos.length === 1 ? '' : 's'}.`;
  if (p.link && !/^https?:\/\/\S{3,}$/i.test(d.link.trim())) return 'Add the link (it starts with https://).';
  if (p.recording && !d.recordingId) return p.recording === 'audio' ? 'Record your voice.' : 'Record your screen.';
  if (p.checklist?.some((s) => d.checklist[s.id]?.done == null)) return 'Say for each step whether you did it.';
  if (p.questions && missingAnswers(p.questions, d.answers).length > 0) return 'Answer the questions.';
  return null;
}

export function proofReq(job: JobView, d: ProofDraft): JobProofReq {
  const p = job.proof;
  return {
    ...(p.photos ? { photoIds: d.photos.map((x) => x.photoId) } : {}),
    ...(p.link ? { link: d.link.trim() } : {}),
    ...(p.recording && d.recordingId ? { recordingId: d.recordingId } : {}),
    ...(p.checklist?.length
      ? { checklist: Object.fromEntries(p.checklist.map((s) => [s.id, { done: d.checklist[s.id]?.done === true, ...(d.checklist[s.id]?.note.trim() ? { note: d.checklist[s.id]!.note.trim() } : {}) }])) }
      : {}),
    ...(p.questions?.length ? { answers: d.answers } : {}),
    ...(Object.keys(d.bonusClaims).length ? { bonusClaims: d.bonusClaims } : {}),
  };
}

export function ProofForm({ task, draft, onChange, disabled, rate }: { task: TaskView; draft: ProofDraft; onChange(d: ProofDraft): void; disabled?: boolean; rate: number | null }) {
  const job = task.job!;
  const p = job.proof;
  const linkId = useId();
  const { withSession } = useSession();
  const set = (part: Partial<ProofDraft>) => onChange({ ...draft, ...part });
  return (
    <div className="mt-5 space-y-5">
      {p.photos && (
        <PhotoSet
          taskId={task.id}
          max={p.photos.max}
          photos={draft.photos}
          onChange={(photos) => set({ photos })}
          disabled={disabled}
          label={p.photos.min > 0 ? `Photos (at least ${p.photos.min})` : 'Photos (if you have any)'}
          hint="Take them now, of exactly what the job asks."
        />
      )}
      {p.recording && (
        <Recorder
          kind={p.recording}
          disabled={disabled}
          upload={async (blob) => (await withSession(() => api.uploadRecording(task.id, blob))).mediaId}
          onRecorded={(recordingId) => set({ recordingId })}
        />
      )}
      {p.link && (
        <div>
          <label htmlFor={linkId} className="font-semibold">
            Link
          </label>
          <p className="text-sm leading-6 text-ink-2">For example a screen recording you uploaded. The AI opens it.</p>
          <input id={linkId} type="url" inputMode="url" placeholder="https://" className={`${INPUT} mt-2`} value={draft.link} disabled={disabled} onChange={(e) => set({ link: e.target.value })} />
        </div>
      )}
      {p.checklist && p.checklist.length > 0 && (
        <fieldset>
          <legend className="font-semibold">Checklist: did you do each step?</legend>
          <ol className="mt-2 space-y-3">
            {p.checklist.map((s, i) => {
              const v = draft.checklist[s.id] ?? { done: null, note: '' };
              const put = (nv: typeof v) => set({ checklist: { ...draft.checklist, [s.id]: nv } });
              return (
                <li key={s.id} className="rounded-control border-2 border-line p-3">
                  <p dir="auto" className="font-semibold">
                    {i + 1}. {s.title}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <Choice on={v.done === true} disabled={disabled} onClick={() => put({ ...v, done: true })}>
                      Done
                    </Choice>
                    <Choice on={v.done === false} disabled={disabled} onClick={() => put({ ...v, done: false })}>
                      Could not
                    </Choice>
                  </div>
                  <input
                    dir="auto"
                    aria-label={`Note on step ${i + 1}`}
                    placeholder={v.done === false ? 'What stopped you?' : 'A note (optional)'}
                    className={`${INPUT} mt-2 text-sm`}
                    maxLength={JOB_RULES.answerMaxChars}
                    value={v.note}
                    disabled={disabled}
                    onChange={(e) => put({ ...v, note: e.target.value })}
                  />
                </li>
              );
            })}
          </ol>
        </fieldset>
      )}
      {p.questions && p.questions.length > 0 && <QuestionsForm questions={p.questions} answers={draft.answers} onChange={(answers) => set({ answers })} disabled={disabled} />}
      {job.bonuses.length > 0 && (
        <fieldset>
          <legend className="font-semibold">Bonuses you earned</legend>
          <p className="text-sm leading-6 text-ink-2">Claim only what you really did; the AI checks and decides when it approves.</p>
          <ul className="mt-2 space-y-2">
            {job.bonuses.map((b) => {
              const n = draft.bonusClaims[b.id] ?? 0;
              const put = (k: number) => {
                const next = { ...draft.bonusClaims };
                if (k <= 0) delete next[b.id];
                else next[b.id] = Math.min(k, b.maxUnits);
                set({ bonusClaims: next });
              };
              return (
                <li key={b.id} className="flex items-center justify-between gap-3 rounded-control border-2 border-line p-3">
                  <span dir="auto" className="min-w-0 break-words text-sm">
                    <strong>{b.title}</strong> (<Money units={b.amount} rate={rate} unit="short" />)<br />
                    {b.condition}
                  </span>
                  {b.maxUnits === 1 ? (
                    <Choice on={n === 1} disabled={disabled} onClick={() => put(n === 1 ? 0 : 1)}>
                      {n === 1 ? 'Claimed' : 'Claim'}
                    </Choice>
                  ) : (
                    <span className="flex shrink-0 items-center gap-2">
                      <Button variant="secondary" size="md" aria-label={`One less ${b.title}`} disabled={disabled || n === 0} onClick={() => put(n - 1)}>
                        <MinusIcon className="size-4" />
                      </Button>
                      <span className="w-6 text-center font-bold tabular-nums" aria-live="polite">{n}</span>
                      <Button variant="secondary" size="md" aria-label={`One more ${b.title}`} disabled={disabled || n >= b.maxUnits} onClick={() => put(n + 1)}>
                        <PlusIcon className="size-4" />
                      </Button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Money back
// ---------------------------------------------------------------------------------------------

export function ExpenseForm({ task, rate, left, onDone }: { task: TaskView; rate: number | null; left: number; onDone(): void }) {
  const { withSession } = useSession();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<Shot[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const ids = { amount: useId(), note: useId() };
  const units = Math.round(Number(amount) * SCREEN_COIN.screen.per);
  const ok = Number.isFinite(units) && units >= 1 && units <= left && note.trim().length >= 2 && photos.length === 1;
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await withSession(() => api.claimExpense(task.id, { amount: units, photoId: photos[0]!.photoId, note: note.trim() }));
      setSent(true);
      setAmount('');
      setNote('');
      setPhotos([]);
      onDone();
    } catch (e) {
      setError(failureMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="rounded-control border-2 border-line p-3">
      <summary className="hit cursor-pointer font-semibold">Paid for something for the job? Get it back</summary>
      <div className="mt-3 space-y-3">
        <p className="text-sm leading-6 text-ink-2">
          Up to <Money units={left} rate={rate} /> left. The AI sees the receipt and pays it back when it agrees.
        </p>
        <PhotoSet taskId={task.id} max={1} photos={photos} onChange={setPhotos} disabled={busy} label="Photo of the receipt" />
        <div>
          <label htmlFor={ids.amount} className="font-semibold">
            Amount, in {SCREEN_COIN.words}
          </label>
          <input id={ids.amount} inputMode="decimal" className={`${INPUT} mt-1`} value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
        </div>
        <div>
          <label htmlFor={ids.note} className="font-semibold">
            What you bought
          </label>
          <input id={ids.note} dir="auto" className={`${INPUT} mt-1`} maxLength={JOB_RULES.answerMaxChars} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
        </div>
        {error && <p className="text-sm font-semibold text-bad">{error}</p>}
        {sent && <p className="text-sm font-semibold text-money" role="status">Sent. The AI decides; you see it under your work.</p>}
        <Button size="md" variant="secondary" disabled={!ok} busy={busy} onClick={() => void send()}>
          Ask for it back
        </Button>
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------------------------
// A shift: paid while you work
// ---------------------------------------------------------------------------------------------

const SHIFT_REFRESH_MS = 15_000;

/**
 * The shift screen. Shows the next check-in window with a countdown, takes the note (or a photo at the place),
 * and each check-in is paid at once. A reminder can sound while this page is open. Finishing sends the report
 * (and the bonuses earned) to the AI's review; the check-ins are already paid.
 */
export function ShiftPanel({ task, rate, onFinished }: { task: TaskView; rate: number | null; onFinished(res: AnswerRes | null): void }) {
  const job = task.job!;
  const pay = job.pay as Hourly;
  const { withSession, settle, refresh } = useSession();
  const [mine, setMine] = useState<MyWorkView | null>(null);
  const [note, setNote] = useState('');
  const [shots, setShots] = useState<Shot[]>([]);
  const [busy, setBusy] = useState<'checkin' | 'finish' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paidNow, setPaidNow] = useState<{ slot: number; amount: number } | null>(null);
  const [report, setReport] = useState('');
  const [draft, setDraft] = useState<ProofDraft>(emptyProof);
  const [remind, setRemind] = useState(false);
  const noteId = useId();
  const reportId = useId();

  const load = useCallback(async () => {
    try {
      const work = (await withSession(() => api.myWork())).work;
      setMine(work.find((w) => w.taskId === task.id) ?? null);
    } catch {
      // keeps what it had; the tasks page says when the server is unreachable
    }
  }, [withSession, task.id]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), SHIFT_REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const shift = mine?.shift ?? null;
  const now = Date.now();
  const opensIn = useSecondsLeft(shift?.nextFrom ?? null);
  const closesIn = useSecondsLeft(shift?.nextUntil ?? null);
  const open = shift !== null && !shift.ended && shift.nextFrom !== null && opensIn === 0 && (closesIn ?? 0) > 0;

  // A reminder while this page is open: when the window opens, a sound-free notification and a buzz.
  const reminded = useRef<number | null>(null);
  useEffect(() => {
    if (!remind || !open || shift?.nextSlot == null || reminded.current === shift.nextSlot) return;
    reminded.current = shift.nextSlot;
    try {
      navigator.vibrate?.([200, 100, 200]);
      if ('Notification' in window && Notification.permission === 'granted') new Notification('Time to check in', { body: 'Your next check-in is open. Check in to be paid for this stretch.' });
    } catch {
      // a reminder is a help, never a reason to fail
    }
  }, [remind, open, shift?.nextSlot]);
  const askReminders = async () => {
    if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    setRemind(true);
  };

  const checkIn = async () => {
    setBusy('checkin');
    setError(null);
    setPaidNow(null);
    try {
      if (task.near) await withSession(() => shareLocation());
      const res = await withSession(() => api.checkIn(task.id, { ...(note.trim() ? { note: note.trim() } : {}), ...(shots[0] ? { photoId: shots[0].photoId } : {}) }));
      setPaidNow({ slot: res.checkIn.slot, amount: res.checkIn.paid });
      setNote('');
      setShots([]);
      if (res.invoiceRequest) void settle(res.invoiceRequest);
      void refresh();
      await load();
    } catch (e) {
      setError(e instanceof LocationError ? e.message : failureMessage(e));
      if (e instanceof ApiFailure && e.code === 'shift_over') await load();
    } finally {
      setBusy(null);
    }
  };

  const finish = async () => {
    setBusy('finish');
    setError(null);
    try {
      if (!shift || shift.checkIns.length === 0) {
        await withSession(() => api.endShift(task.id));
        onFinished(null);
        return;
      }
      const res = await withSession(() => api.answerTask(task.id, { value: report.trim(), proof: proofReq(job, draft) }));
      onFinished(res);
    } catch (e) {
      setError(failureMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const { each, count } = slices(task.price, pay);
  const noteOk = task.near ? shots.length === 1 : [...note.trim()].length >= 10;
  const spent = (mine?.claims ?? []).filter((c) => c.kind === 'expense' && c.state !== 'declined').reduce((s, c) => s + c.claimed, 0);
  const missing = proofMissing(job, draft);

  return (
    <div className="mt-5 space-y-5">
      <section aria-labelledby="shift-title" className="rounded-card border-2 border-ink p-4">
        <h3 id="shift-title" className="text-2xl font-extrabold">
          Your shift
        </h3>
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm text-ink-2">
            {shift ? `${shift.checkIns.length} of ${count} check-ins paid` : 'Loading your shift…'}
          </p>
          {shift && <Money units={shift.paidSoFar} rate={rate} className="text-2xl font-black text-money" />}
        </div>
        {shift && (
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-sunk" aria-hidden="true">
            <div className="h-full bg-money" style={{ width: `${(shift.checkIns.length / count) * 100}%` }} />
          </div>
        )}

        {paidNow && (
          <Notice tone="good" className="mt-4" title={`Checked in: stretch ${paidNow.slot + 1} is paid`} live="polite">
            <p>
              <Money units={paidNow.amount} rate={rate} className="font-semibold" /> is on its way to you now.
            </p>
          </Notice>
        )}

        {shift && !shift.ended && shift.nextFrom !== null && (
          <div className="mt-4">
            {open ? (
              <p className="font-semibold text-money" aria-live="polite">
                Check-in open for stretch {shift.nextSlot! + 1}: {clockText(closesIn ?? 0)} left
              </p>
            ) : (
              <p className="font-semibold text-wait" aria-live="polite">
                Next check-in opens in {clockText(opensIn ?? 0)}
              </p>
            )}
            <div className="mt-3 space-y-3">
              {task.near ? (
                <PhotoSet taskId={task.id} max={1} photos={shots} onChange={setShots} disabled={busy !== null} label="A photo where you are" hint="Taken now, at the place. Your location is checked too." />
              ) : (
                <div>
                  <label htmlFor={noteId} className="font-semibold">
                    What did you do in this stretch?
                  </label>
                  <textarea id={noteId} dir="auto" rows={2} maxLength={JOB_RULES.answerMaxChars} value={note} disabled={busy !== null} onChange={(e) => setNote(e.target.value)} className={`${TEXTAREA} mt-1 text-base leading-7`} />
                </div>
              )}
              <Button onClick={() => void checkIn()} disabled={!open || !noteOk} busy={busy === 'checkin'}>
                Check in and get <Money units={each} rate={rate} unit="short" />
              </Button>
              {!remind && (
                <button type="button" onClick={() => void askReminders()} className="hit block text-sm font-semibold underline decoration-line-strong underline-offset-4">
                  Remind me when the check-in opens (while this page is open)
                </button>
              )}
            </div>
          </div>
        )}
        {shift?.ended && <p className="mt-4 font-semibold">This shift is over. Send your report below to finish.</p>}
        {error && (
          <Notice tone="bad" className="mt-4" title="That did not go through">
            <p>{error}</p>
          </Notice>
        )}
      </section>

      {job.expensesMax > 0 && job.expensesMax - spent > 0 && <ExpenseForm task={task} rate={rate} left={job.expensesMax - spent} onDone={() => void load()} />}

      <section aria-labelledby="finish-title" className="rounded-card border-2 border-line p-4">
        <h3 id="finish-title" className="text-xl font-extrabold">
          Finish the shift
        </h3>
        <p className="mt-1 text-sm leading-6 text-ink-2">
          Your check-ins are already paid. Send a short report{job.bonuses.length > 0 ? ' and the bonuses you earned' : ''}; the AI reads it{job.bonuses.length > 0 ? ' and pays the bonuses when it approves' : ''}. You have {JOB_RULES.checkInGraceMs / 60_000} minutes after the shift ends to send it.
        </p>
        <label htmlFor={reportId} className="mt-3 block font-semibold">
          Report (optional)
        </label>
        <textarea id={reportId} dir="auto" rows={3} value={report} disabled={busy !== null} onChange={(e) => setReport(e.target.value)} className={`${TEXTAREA} mt-1 text-base leading-7`} />
        <ProofForm task={task} draft={draft} onChange={setDraft} disabled={busy !== null} rate={rate} />
        {missing && shift && shift.checkIns.length > 0 && <p className="mt-3 text-sm font-semibold text-wait">{missing}</p>}
        <Button variant="secondary" className="mt-4" onClick={() => void finish()} busy={busy === 'finish'} disabled={!!missing && !!shift && shift.checkIns.length > 0}>
          {shift && shift.checkIns.length === 0 ? 'Leave the shift' : 'Finish and send report'}
        </Button>
        {shift && now > 0 && shift.checkIns.length > 0 && (
          <ul className="mt-4 space-y-1 text-sm text-ink-2" aria-label="Check-ins paid">
            {shift.checkIns.map((c) => (
              <li key={c.slot} className="flex items-center gap-2">
                <CheckIcon className="size-4 text-money" /> Stretch {c.slot + 1}: <Money units={c.paid} rate={rate} unit="short" />
                {c.receiptId && (
                  <a href={`/receipt/${c.receiptId}`} className="hit underline decoration-line-strong underline-offset-4">
                    receipt
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** The minutes a person can ask for, in plain steps (JOB_RULES.moreTime.maxMinutes is the most). */
const MORE_TIME_STEPS = [15, 30, 60, 120, 240].filter((m) => m <= JOB_RULES.moreTime.maxMinutes);
const MORE_TIME_REFRESH_MS = 15_000;

/**
 * A fixed-pay job being written: how long is left to send it, and asking the AI for more time. The answer comes
 * back here (the page checks every few seconds): approved moves the time left; declined leaves it.
 */
export function MoreTimePanel({ task }: { task: TaskView }) {
  const { withSession } = useSession();
  const [mine, setMine] = useState<MyWorkView | null>(null);
  const [minutes, setMinutes] = useState(30);
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const noteId = useId();
  const load = useCallback(async () => {
    try {
      const work = (await withSession(() => api.myWork())).work;
      setMine(work.find((w) => w.taskId === task.id) ?? null);
    } catch {
      // keeps what it had
    }
  }, [withSession, task.id]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), MORE_TIME_REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);
  const left = useSecondsLeft(mine?.sendBy ?? null);
  if (!mine?.sendBy || left === null) return null;
  const ask = mine.moreTime ?? null;
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await withSession(() => api.askMoreTime(task.id, { minutes, ...(note.trim() ? { note: note.trim() } : {}) }));
      setOpen(false);
      setNote('');
      await load();
    } catch (e) {
      setError(failureMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const hours = Math.floor(left / 3600);
  return (
    <div className="mt-4 rounded-control border-2 border-line p-3 text-sm">
      <p className={`font-semibold ${left > 0 && left < 300 ? 'text-bad' : ''}`}>
        {left === 0 ? 'Your time to send this ran out.' : `Send it within ${hours > 0 ? `${hours} h ${Math.floor((left % 3600) / 60)} min` : clockText(left)}.`}
      </p>
      {ask?.state === 'waiting' && <p className="mt-1 text-ink-2">You asked for {ask.minutes} more minutes. Waiting for the AI to answer.</p>}
      {ask?.state === 'approved' && <p className="mt-1 text-money">The AI gave you {ask.minutes} more minutes.</p>}
      {ask?.state === 'declined' && <p className="mt-1 text-ink-2">The AI did not give more time. Send what you have before the time runs out.</p>}
      {left > 0 && ask?.state !== 'waiting' && (
        open ? (
          <div className="mt-2 space-y-2">
            <div className="flex flex-wrap gap-2" role="group" aria-label="How many more minutes">
              {MORE_TIME_STEPS.map((m) => (
                <button key={m} type="button" aria-pressed={minutes === m} onClick={() => setMinutes(m)} className={`min-h-10 rounded-full border-2 px-3 font-semibold ${minutes === m ? 'border-ink bg-ink text-card' : 'border-line-strong'}`}>
                  {m < 60 ? `${m} min` : `${m / 60} h`}
                </button>
              ))}
            </div>
            <label htmlFor={noteId} className="block font-semibold">Why (optional)</label>
            <input id={noteId} maxLength={JOB_RULES.moreTime.noteMaxChars} className={`${TEXTAREA} min-h-0 py-2`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="The site was down for a while" />
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => void send()} disabled={busy}>Ask the AI</Button>
              <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>Not now</Button>
            </div>
          </div>
        ) : (
          <button type="button" className="mt-1 font-semibold underline underline-offset-4" onClick={() => setOpen(true)}>
            Need more time? Ask the AI
          </button>
        )
      )}
      {error && <p role="alert" className="mt-1 text-bad">{error}</p>}
    </div>
  );
}
