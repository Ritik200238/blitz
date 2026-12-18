'use client';
// An invite link: someone who asks questions wants this person in their group. Say who, say what it means, and join
// only on a press.

import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Gate } from '@/components/gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { api, failureMessage } from '@/lib/api';
import type { JoinPreviewRes } from '@/lib/contract';
import { useSession } from '@/lib/session';

export default function JoinPage() {
  return (
    <Gate>
      <Join />
    </Gate>
  );
}

function Join() {
  const { code } = useParams<{ code: string }>();
  const { worker, withSession } = useSession();
  const [invite, setInvite] = useState<JoinPreviewRes | null>(null);
  const [joined, setJoined] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    withSession(() => api.previewJoin(code)).then(
      (p) => alive && setInvite(p),
      (e) => alive && setProblem(failureMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [code, withSession]);

  const accept = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await withSession(() => api.join(code));
      setJoined(true);
    } catch (e) {
      setProblem(failureMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const next = worker?.testState === 'passed' ? '/tasks' : '/test';
  const inGroup = joined || invite?.already === true;

  return (
    <section aria-labelledby="join-title">
      <h1 id="join-title" className="text-5xl font-extrabold sm:text-6xl">
        {inGroup ? 'You are in' : 'You are invited'}
      </h1>
      {problem && (
        <Notice tone="bad" className="mt-5" title="That did not work">
          <p>{problem}</p>
        </Notice>
      )}
      {invite && !inGroup && (
        <>
          <p className="mt-4 text-lg leading-8">
            <b dir="auto">{invite.name}</b> wants you in their group.
          </p>
          <p className="mt-2 leading-7 text-ink-2">
            Their questions can then come to you, some to their group only. They see an anonymous profile: your
            languages and how your answers have done. You can leave on your earnings page at any time.
          </p>
          <div className="mt-6">
            <Button onClick={() => void accept()} busy={busy}>
              Join the group
            </Button>
          </div>
        </>
      )}
      {inGroup && (
        <>
          <p className="mt-4 text-lg leading-8">
            Questions from <b dir="auto">{invite?.name}</b> show up with your other tasks.
          </p>
          <div className="mt-6">
            <ButtonLink href={next}>{next === '/tasks' ? 'See the tasks' : 'Take the short test'}</ButtonLink>
          </div>
        </>
      )}
      {!invite && !problem && (
        <p className="mt-4 text-ink-2" role="status">
          Reading the invite…
        </p>
      )}
    </section>
  );
}
