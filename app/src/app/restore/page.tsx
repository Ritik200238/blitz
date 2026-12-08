'use client';
// Restore a wallet from its backup file. Deliberately outside the worker screens: no wallet is running here,
// so the keys can be changed safely.

import Link from 'next/link';
import { useState } from 'react';
import { restoreWallet, type RestoreResult } from '@/wallet/backup';

const SAID: Record<Exclude<RestoreResult, 'restored'>, string> = {
  already_here: 'That wallet is already the one in this browser. Nothing changed.',
  bad_file: 'That file is not a Blitz wallet backup.',
  other_tab: 'Blitz is open in another tab. Close it, then choose the file again.',
};

export default function RestorePage() {
  const [said, setSaid] = useState<string | null>(null);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setSaid(null);
    if (file.size > 4_000) {
      setSaid(SAID.bad_file);
      return;
    }
    const result = await restoreWallet(await file.text());
    // A full load, so the wallet starts fresh with the restored keys.
    if (result === 'restored') window.location.assign('/tasks');
    else setSaid(SAID[result]);
  };

  return (
    <main className="mx-auto max-w-md px-4 py-10">
      <h1 className="text-3xl font-black tracking-tight">Restore a wallet</h1>
      <p className="mt-3 leading-7 text-ink-2">
        Choose your backup file. This browser then opens that wallet. A wallet already here is kept, not deleted.
      </p>
      <label className="mt-6 block rounded-card border-2 border-dashed border-line-strong p-5 text-sm font-semibold">
        Backup file
        <input
          type="file"
          accept="application/json,.json"
          className="mt-3 block w-full text-sm font-normal"
          onChange={(e) => {
            void choose(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </label>
      {said && (
        <p className="mt-3 text-sm font-semibold leading-6" role="status">
          {said}
        </p>
      )}
      <p className="mt-6 text-sm">
        <Link href="/" className="underline underline-offset-2">
          Back to the front page
        </Link>
      </p>
    </main>
  );
}
