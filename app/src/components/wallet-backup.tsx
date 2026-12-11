'use client';
// "Back up this wallet": a small file with the wallet's keys, saved by the person, never sent to us.

import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { backupText } from '@/wallet/backup';

export function WalletBackup() {
  const [said, setSaid] = useState<string | null>(null);

  const save = () => {
    const text = backupText();
    if (!text) {
      setSaid('There is no wallet in this browser yet.');
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'blitz-wallet-backup.json';
    a.click();
    URL.revokeObjectURL(url);
    setSaid('Saved. Keep the file private: whoever has it can take the money in this wallet.');
  };

  return (
    <div className="rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card p-5">
      <h2 className="text-2xl font-extrabold">Back up this wallet</h2>
      <p className="mt-2 text-sm leading-6 text-ink-2">
        Your wallet lives only in this browser. Save its backup file, and you can open the same wallet in another
        browser. We never see the file.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <Button size="md" variant="secondary" onClick={save}>
          Save backup file
        </Button>
        <Link href="/restore" className="hit text-sm font-semibold underline underline-offset-2">
          Restore a backup
        </Link>
      </div>
      {said && (
        <p className="mt-2 text-sm leading-6" role="status">
          {said}
        </p>
      )}
    </div>
  );
}
