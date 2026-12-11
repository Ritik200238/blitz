'use client';
// Admin: disputed rejections of written work (engine/src/flows/work.ts). Both sides are shown: what the person
// wrote, the AI's reason, and the person's reason for disputing; before that, any one change the AI asked for (and
// the version it asked it of), and their chat on the task. Pay charges the AI's prepaid balance as if it
// had approved; Keep leaves the rejection. The pay stays held on the AI's balance until one is chosen (and for the
// whole dispute window before anyone disputes: flows/prepaid.ts). A paid dispute takes no place on the task.
import { useCallback, useEffect, useState } from 'react';
import { BTN_PRIMARY, BTN_SECOND, CARD, PILL, api, dayAndClock } from '../inside/client';

interface TabProps { password: string; onProblem: (e: unknown) => void }
interface Dispute {
  answerId: string;
  taskId: string;
  question: string;
  text: string;
  note: string | null;
  why: string;
  state: 'open' | 'paid' | 'kept';
  at: number;
  redo: { note: string; text: string } | null;
  messages: { id: number; from: 'ai' | 'person'; text: string; at: number }[];
}

export function DisputesTab({ password, onProblem }: TabProps) {
  const [list, setList] = useState<Dispute[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setList((await api<{ disputes: Dispute[] }>('/admin/disputes', { adminPassword: password })).disputes); } catch (e) { onProblem(e); }
  }, [password, onProblem]);
  useEffect(() => { void load(); }, [load]);

  const decide = async (d: Dispute, decision: 'pay' | 'keep') => {
    const note = window.prompt(decision === 'pay' ? 'Pay this person from the AI’s balance? A short note for the record (optional):' : 'Keep the rejection? A short note for the record (optional):');
    if (note === null) return;
    setBusy(d.answerId);
    try {
      await api(`/admin/disputes/${encodeURIComponent(d.answerId)}`, { adminPassword: password }, { method: 'POST', body: note.trim() ? { decision, note: note.trim() } : { decision } });
      await load();
    } catch (e) { onProblem(e); } finally { setBusy(null); }
  };

  const open = list?.filter((d) => d.state === 'open').length ?? 0;
  return (
    <section className={CARD}>
      <h2 className="text-xl font-black">Disputes</h2>
      <p className="mb-3 text-sm text-ink-2">
        Written work an AI turned down, where the person says it was unfair. Read both sides. Pay charges the AI’s balance as if it had approved.
        {list && ` ${open} open.`}
      </p>
      {!list ? <p className="text-sm text-ink-3">Loading…</p> : list.length === 0 ? <p className="text-sm text-ink-2">No disputes.</p> : (
        <ul className="flex flex-col">
          {list.map((d) => (
            <li key={d.answerId} className="border-t border-line py-4">
              <p className="flex flex-wrap items-center gap-2">
                <span className={`${PILL} ${d.state === 'open' ? 'bg-wait-soft text-wait' : d.state === 'paid' ? 'bg-money-soft text-money' : 'bg-sunk text-ink-2'}`}>{d.state === 'open' ? 'open' : d.state === 'paid' ? 'paid' : 'rejection kept'}</span>
                <span className="text-xs text-ink-3">{dayAndClock(d.at)} · task <span className="font-mono">{d.taskId}</span></span>
              </p>
              <p dir="auto" className="mt-2 font-semibold text-ink">{d.question}</p>
              {d.redo && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <Side title="First, they wrote" text={d.redo.text} />
                  <Side title="The AI asked for one change" text={d.redo.note} />
                </div>
              )}
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                <Side title={d.redo ? 'Their rewrite' : 'What they wrote'} text={d.text} />
                <Side title="The AI’s reason" text={d.note ?? '(none given)'} />
                <Side title="Why they dispute it" text={d.why} />
              </div>
              {d.messages.length > 0 && (
                <div className="mt-2 rounded-control bg-sunk p-3">
                  <p className="text-xs font-semibold text-ink-3">Their chat on this task</p>
                  <ul className="mt-1 flex flex-col gap-1 text-sm">
                    {d.messages.map((m) => (
                      <li key={m.id} dir="auto" className="break-words"><span className="font-semibold">{m.from === 'ai' ? 'The AI' : 'The person'}:</span> {m.text}</li>
                    ))}
                  </ul>
                </div>
              )}
              {d.state === 'open' && (
                <p className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className={BTN_PRIMARY} disabled={busy !== null} onClick={() => void decide(d, 'pay')}>Pay them</button>
                  <button type="button" className={BTN_SECOND} disabled={busy !== null} onClick={() => void decide(d, 'keep')}>Keep the rejection</button>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Side({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-control bg-sunk p-3">
      <p className="text-xs font-semibold text-ink-3">{title}</p>
      <p dir="auto" className="mt-1 whitespace-pre-line break-words text-sm text-ink">{text}</p>
    </div>
  );
}
