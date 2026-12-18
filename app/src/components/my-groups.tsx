'use client';
// The groups this person joined through an invite link, each with a way out.

import { useCallback, useEffect, useState } from 'react';
import { api, failureMessage } from '@/lib/api';
import type { WorkerGroupView } from '@/lib/contract';
import { useSession } from '@/lib/session';
import { Button } from './ui/button';

export function MyGroups() {
  const { withSession } = useSession();
  const [groups, setGroups] = useState<WorkerGroupView[]>([]);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(() => {
    withSession(() => api.groups()).then(
      (r) => setGroups(r.groups),
      () => undefined, // the rest of the page already says when the server cannot be reached
    );
  }, [withSession]);
  useEffect(load, [load]);

  const leave = async (groupId: string) => {
    setLeaving(groupId);
    setProblem(null);
    try {
      await withSession(() => api.leaveGroup(groupId));
      load();
    } catch (e) {
      setProblem(failureMessage(e));
    } finally {
      setLeaving(null);
    }
  };

  if (groups.length === 0) return null;
  return (
    <section aria-labelledby="groups-title" className="rounded-card border-2 border-ink bg-card p-5 shadow-[5px_5px_0_var(--ink)]">
      <h2 id="groups-title" className="text-2xl font-extrabold">
        Your groups
      </h2>
      <ul className="mt-3 divide-y divide-line">
        {groups.map((g) => (
          <li key={g.id} className="flex items-center justify-between gap-3 py-2">
            <span dir="auto" className="min-w-0 break-words font-semibold">
              {g.name}
            </span>
            <Button size="md" variant="secondary" busy={leaving === g.id} onClick={() => void leave(g.id)}>
              Leave
            </Button>
          </li>
        ))}
      </ul>
      {problem && (
        <p role="alert" className="mt-2 text-sm text-bad">
          {problem}
        </p>
      )}
    </section>
  );
}
