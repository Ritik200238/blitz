'use client';
// "Something wrong? Tell us": a person sends our team a problem (POST /api/worker/support). We read every one.

import { useId, useState } from 'react';
import { api, failureMessage } from '@/lib/api';
import { SUPPORT_RULES } from '@/lib/contract';
import { useSession } from '@/lib/session';
import { Button } from './ui/button';

export function TellUs() {
  const { withSession } = useSession();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const id = useId();
  const send = async () => {
    setBusy(true);
    setNote(null);
    try {
      await withSession(() => api.reportProblem(text.trim()));
      setText('');
      setOpen(false);
      setNote('Sent. Thank you: our team reads every message.');
    } catch (e) {
      setNote(failureMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="text-sm">
      {!open ? (
        <button type="button" className="hit font-semibold underline underline-offset-2" onClick={() => setOpen(true)}>
          Something wrong? Tell us
        </button>
      ) : (
        <div className="grid gap-2">
          <label htmlFor={id} className="font-semibold">
            What happened?
          </label>
          <textarea id={id} rows={3} maxLength={SUPPORT_RULES.messageMaxChars} value={text} onChange={(e) => setText(e.target.value)} className="block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2.5 text-base text-ink focus-visible:border-ink focus-visible:outline-none" />
          <div className="flex flex-wrap gap-2">
            <Button size="md" busy={busy} disabled={!text.trim()} onClick={() => void send()}>
              Send to our team
            </Button>
            <Button size="md" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
              Not now
            </Button>
          </div>
        </div>
      )}
      {note && (
        <p role="status" className="mt-2">
          {note}
        </p>
      )}
    </div>
  );
}
