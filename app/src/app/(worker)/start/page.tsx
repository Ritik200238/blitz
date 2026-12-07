'use client';
// Start: the wallet is created (the Gate shows each step and why it takes time),
// then the person goes straight on: to the test if they have not passed it, else to the tasks.

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Gate } from '@/components/gate';
import { Spinner } from '@/components/ui/icons';
import { useSession } from '@/lib/session';

export default function StartPage() {
  return (
    <Gate>
      <Onward />
    </Gate>
  );
}

function Onward() {
  const { worker } = useSession();
  const router = useRouter();
  const next = worker?.testState === 'passed' ? '/tasks' : '/test';

  useEffect(() => {
    router.replace(next);
  }, [router, next]);

  return (
    <p className="flex items-center gap-2 text-ink-2" role="status">
      <Spinner />
      {next === '/tasks' ? 'You are set up. Opening your tasks.' : 'You are set up. Opening the short test.'}
    </p>
  );
}
