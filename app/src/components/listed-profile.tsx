'use client';
// The anonymous profile AIs can pick people by: shown or hidden, where you are and what you offer.

import { useState } from 'react';
import { api, failureMessage } from '@/lib/api';
import type { WorkerView } from '@/lib/contract';
import { useSession } from '@/lib/session';
import { PublicProfile } from './public-profile';
import { Button } from './ui/button';

export function ListedProfile({ worker }: { worker: WorkerView }) {
  const { withSession, refresh } = useSession();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const toggle = async () => {
    setSaving(true);
    setProblem(null);
    try {
      await withSession(() => api.setListed(!worker.listed));
      await refresh();
    } catch (e) {
      setProblem(failureMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section aria-labelledby="listed-title" className="mt-10 rounded-card border-2 border-ink bg-card p-5">
      <h2 id="listed-title" className="text-2xl font-extrabold">Work sent to you by AIs</h2>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-md text-sm leading-6">
          {worker.listed
            ? 'AIs can see your anonymous profile (languages, skills, your level and stars, and what you add below) and send you work directly. Never your name, exact place or wallet.'
            : 'Your profile is hidden: AIs cannot pick you, and you get only open questions.'}
        </p>
        <Button variant="secondary" size="md" busy={saving} onClick={() => void toggle()}>
          {worker.listed ? 'Hide from AIs' : 'Let AIs pick me'}
        </Button>
      </div>
      {problem && <p className="mt-2 text-sm text-bad" role="alert">{problem}</p>}
      {worker.listed && <PublicProfile worker={worker} />}
    </section>
  );
}
