'use client';
// "This should not be asked": a person reports a task. It leaves their list at once (engine flows/reports.ts).

import { useId, useState } from 'react';
import { api, failureMessage } from '@/lib/api';
import { REPORT_REASON_MAX_CHARS } from '@/lib/contract';
import { useSession } from '@/lib/session';
import { Button } from './ui/button';

export function ReportTask({ taskId, onReported }: { taskId: string; onReported: () => void }) {
  const { withSession } = useSession();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();

  const send = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await withSession(() => api.reportTask(taskId, reason.trim()));
      onReported();
    } catch (e) {
      setProblem(failureMessage(e));
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 text-sm">
      {!open ? (
        <button type="button" className="hit font-semibold text-ink-3 underline underline-offset-2" onClick={() => setOpen(true)}>
          Should this not be asked? Report it
        </button>
      ) : (
        <div className="grid gap-2">
          <label htmlFor={id} className="font-semibold">
            What is wrong with it?
          </label>
          <textarea
            id={id}
            rows={2}
            maxLength={REPORT_REASON_MAX_CHARS}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2.5 text-base text-ink focus-visible:border-ink focus-visible:outline-none"
          />
          <div className="flex flex-wrap gap-2">
            <Button size="md" busy={busy} disabled={!reason.trim()} onClick={() => void send()}>
              Report this task
            </Button>
            <Button size="md" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
              Not now
            </Button>
          </div>
        </div>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-bad">
          {problem}
        </p>
      )}
    </div>
  );
}
