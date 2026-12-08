'use client';
// Admin, Tasks tab: add a task (normal, hidden check or test question) and cancel open ones.
import { useCallback, useEffect, useState } from 'react';
import type { AdminAddTaskReq, AdminAddTaskRes, AdminTask, AdminTaskKind, AdminTasksRes, JAnswerType, JAnswerValue } from '../inside/judge-api';
import { SHANNONS_PER_CKB } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';
import { ANSWER_TYPE_WORDS, ApiFailure, BTN_DANGER, BTN_PRIMARY, CARD, INPUT, LABEL, PILL, api, dayAndClock, pay } from '../inside/client';

const KIND_WORDS: Record<AdminTask['kind'], string> = { platform: 'Normal task', golden: 'Hidden check', test: 'Test question', ai: 'Asked by an AI' };
// Our normal price comes from the shared contract, so this hint can never drift from what the server uses.
const defaultPriceCkb = (type: JAnswerType) => SCREEN_COIN.prices[type] / SHANNONS_PER_CKB;

function answerWords(t: AdminTask): string {
  if (t.knownAnswer === null) return '';
  if (t.answerType === 'yes_no') return t.knownAnswer ? 'Yes' : 'No';
  if (t.answerType === 'choice' && typeof t.knownAnswer === 'number') return t.options?.[t.knownAnswer] ?? `option ${t.knownAnswer + 1}`;
  return String(t.knownAnswer);
}

export function TasksTab({ password, onProblem }: { password: string; onProblem: (e: unknown) => void }) {
  const [data, setData] = useState<AdminTasksRes | null>(null);
  const [kind, setKind] = useState<AdminTaskKind>('platform');
  const [question, setQuestion] = useState('');
  const [context, setContext] = useState('');
  const [answerType, setAnswerType] = useState<JAnswerType>('yes_no');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [priceCkb, setPriceCkb] = useState('');
  const [majority, setMajority] = useState(false);
  const [known, setKnown] = useState('');
  const [busy, setBusy] = useState(false);
  const [formProblem, setFormProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setData(await api<AdminTasksRes>('/admin/tasks', { adminPassword: password })); } catch (e) { onProblem(e); }
  }, [password, onProblem]);
  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    setFormProblem(null);
    setDone(null);
    const body: AdminAddTaskReq = { kind, question, answerType };
    if (context.trim()) body.context = context;
    if (answerType === 'choice') body.options = options;
    if (priceCkb.trim()) {
      const n = Number(priceCkb);
      if (!Number.isFinite(n)) { setFormProblem(`The price must be a number of ${SCREEN_COIN.symbol}.`); return; }
      body.price = Math.round(n * 100_000_000);
    }
    if (kind === 'platform') body.workersNeeded = majority ? 3 : 1;
    else {
      let value: JAnswerValue | null = null;
      if (answerType === 'yes_no') value = known === 'yes' ? true : known === 'no' ? false : null;
      else if (known.trim() !== '' && Number.isFinite(Number(known))) value = Number(known);
      if (value === null) { setFormProblem('Choose the right answer for this question.'); return; }
      body.knownAnswer = value;
    }
    setBusy(true);
    try {
      const res = await api<AdminAddTaskRes>('/admin/tasks', { adminPassword: password }, { method: 'POST', body });
      setDone(`Added: “${res.task.question}” at ${pay(res.task.price)} per worker.`);
      setQuestion(''); setContext(''); setKnown(''); setOptions(['', '']); setPriceCkb('');
      await load();
    } catch (e) {
      if (e instanceof ApiFailure && e.status !== 401) setFormProblem(e.message); else onProblem(e);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (t: AdminTask) => {
    const waiting = t.answers - t.paid;
    const warn = waiting > 0 ? `\n\n${waiting} answer(s) are already in and not paid. Those workers will not be paid for this task.` : '';
    if (!window.confirm(`Cancel this task? Workers will no longer see it.\n\n“${t.question}”${warn}`)) return;
    try { await api(`/admin/tasks/${encodeURIComponent(t.id)}/cancel`, { adminPassword: password }, { method: 'POST' }); await load(); } catch (e) { onProblem(e); }
  };

  return (
    <div className="flex flex-col gap-5">
      <form className={`${CARD} flex flex-col gap-4`} onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <h2 className="font-display text-xl font-semibold">Add a task</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={LABEL} htmlFor="t-kind">What is it?</label>
            <select id="t-kind" className={INPUT} value={kind} onChange={(e) => { setKind(e.target.value as AdminTaskKind); setKnown(''); }}>
              <option value="platform">Normal task (workers are paid)</option>
              <option value="golden">Hidden check (we know the answer)</option>
              <option value="test">Test question (for new workers)</option>
            </select>
          </div>
          <div>
            <label className={LABEL} htmlFor="t-type">How is it answered?</label>
            <select id="t-type" className={INPUT} value={answerType} onChange={(e) => { setAnswerType(e.target.value as JAnswerType); setKnown(''); }}>
              <option value="yes_no">Yes / no</option>
              <option value="choice">Pick one option</option>
              <option value="number">A number</option>
            </select>
          </div>
        </div>
        <div>
          <label className={LABEL} htmlFor="t-q">Question</label>
          <input id="t-q" className={INPUT} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300} placeholder="Is this sentence polite?" />
        </div>
        <div>
          <label className={LABEL} htmlFor="t-c">Extra text the worker should read (optional)</label>
          <textarea id="t-c" className={`${INPUT} h-20 py-2`} value={context} onChange={(e) => setContext(e.target.value)} maxLength={1000} />
        </div>
        {answerType === 'choice' && (
          <fieldset>
            <legend className={LABEL}>Options (2 to 6)</legend>
            <div className="flex flex-col gap-2">
              {options.map((o, i) => (
                <div key={i} className="flex gap-2">
                  <input className={INPUT} aria-label={`Option ${i + 1}`} value={o} maxLength={80} placeholder={`Option ${i + 1}`}
                    onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} />
                  {options.length > 2 && <button type="button" className={BTN_DANGER} onClick={() => { setOptions(options.filter((_, j) => j !== i)); setKnown(''); }}>Remove</button>}
                </div>
              ))}
              {options.length < 6 && <button type="button" className="self-start text-sm font-semibold text-ink-2 underline underline-offset-2" onClick={() => setOptions([...options, ''])}>Add an option</button>}
            </div>
          </fieldset>
        )}
        {kind !== 'platform' && (
          <div>
            <label className={LABEL} htmlFor="t-known">The right answer (never shown to workers or judges)</label>
            {answerType === 'yes_no' && (
              <select id="t-known" className={INPUT} value={known} onChange={(e) => setKnown(e.target.value)}>
                <option value="">Choose…</option><option value="yes">Yes</option><option value="no">No</option>
              </select>
            )}
            {answerType === 'choice' && (
              <select id="t-known" className={INPUT} value={known} onChange={(e) => setKnown(e.target.value)}>
                <option value="">Choose…</option>
                {options.map((o, i) => <option key={i} value={String(i)}>{o.trim() || `Option ${i + 1}`}</option>)}
              </select>
            )}
            {answerType === 'number' && <input id="t-known" className={INPUT} inputMode="decimal" value={known} onChange={(e) => setKnown(e.target.value)} placeholder="4" />}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={LABEL} htmlFor="t-price">Pay per worker, in {SCREEN_COIN.symbol} (optional)</label>
            <input id="t-price" className={INPUT} inputMode="decimal" value={priceCkb} onChange={(e) => setPriceCkb(e.target.value)} placeholder={`${defaultPriceCkb(answerType)} (our normal price)`} />
          </div>
          {kind === 'platform' && (
            <label className="flex items-center gap-2 self-end pb-2 text-sm text-ink">
              <input type="checkbox" className="h-5 w-5" checked={majority} onChange={(e) => setMajority(e.target.checked)} />
              Ask 3 workers; the majority answer wins
            </label>
          )}
        </div>
        {formProblem && <p className="rounded-control bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">{formProblem}</p>}
        {done && <p className="rounded-control bg-money-soft px-3 py-2 text-sm text-money" role="status">{done}</p>}
        <button type="submit" className={`${BTN_PRIMARY} self-start`} disabled={busy || !question.trim()}>{busy ? 'Adding…' : 'Add task'}</button>
      </form>

      <section className={CARD}>
        <h2 className="font-display text-xl font-semibold">Tasks</h2>
        {data && (
          <p className="mb-3 text-sm text-ink-2">
            Open now: {data.open.platform} normal · {data.open.golden} hidden checks · {data.open.test} test questions · {data.open.ai} from AIs.
            {data.open.test < 6 && <span className="text-wait"> A new worker needs 3 test questions, and 3 different ones for a second try: keep at least 6 open.</span>}
          </p>
        )}
        {!data ? <p className="text-sm text-ink-3">Loading…</p> : data.tasks.length === 0 ? <p className="text-sm text-ink-2">No tasks yet. Add the first one above.</p> : (
          <ul className="flex flex-col">
            {data.tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-start justify-between gap-3 border-t border-line py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink">{t.question}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                    <span className={`${PILL} bg-sunk text-ink-2`}>{KIND_WORDS[t.kind]}</span>
                    {t.askedByDemoAi && <span className={`${PILL} bg-wait-soft text-wait`}>demo</span>}
                    {t.judgeCodeLabel && <span className={`${PILL} bg-sunk text-ink-2`}>judge: {t.judgeCodeLabel}</span>}
                    <span className={`${PILL} ${t.state === 'open' ? 'bg-money-soft text-money' : 'bg-sunk text-ink-2'}`}>{t.state}</span>
                    <span>{ANSWER_TYPE_WORDS[t.answerType]}</span>
                    <span className="font-mono">{pay(t.price)}</span>
                    <span>{t.workersNeeded} worker{t.workersNeeded === 1 ? '' : 's'}</span>
                    <span>{t.answers} answered · {t.paid} paid</span>
                    <span>{dayAndClock(t.createdAt)}</span>
                  </p>
                  {t.options && <p className="mt-1 text-xs text-ink-2">Options: {t.options.join(' · ')}</p>}
                  {t.knownAnswer !== null && <p className="mt-1 text-xs text-ink-2">Right answer: <span className="font-semibold">{answerWords(t)}</span></p>}
                </div>
                {t.state === 'open' && <button type="button" className={BTN_DANGER} onClick={() => void cancel(t)}>Cancel</button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
