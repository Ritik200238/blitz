'use client';
// The photos an AI got for its money (Be the AI). Each is fetched only after payment and checked in the browser
// against the fingerprint that was locked inside the answer.

import { useEffect, useState } from 'react';
import { getPhoto, type Access } from '@/app/ai/api';

export function ProofPhotos({ access, taskId, receipts, photos }: { access: Access; taskId: string; receipts: string[]; photos: (string | null)[] }) {
  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-2">
      {photos.map((sha, i) =>
        sha && receipts[i] ? <ProofPhoto key={receipts[i]} access={access} taskId={taskId} receiptId={receipts[i]!} sha256={sha} /> : null,
      )}
    </div>
  );
}

function ProofPhoto({ access, taskId, receiptId, sha256 }: { access: Access; taskId: string; receiptId: string; sha256: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const { judgeCode, adminPassword } = access;

  useEffect(() => {
    let made: string | null = null;
    let gone = false;
    getPhoto({ judgeCode, adminPassword }, taskId, receiptId, sha256).then(
      (blob) => {
        if (gone) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [judgeCode, adminPassword, taskId, receiptId, sha256]);

  return (
    <figure className="bg-white p-2 pb-3 shadow-[0_10px_26px_rgb(0_0_0/0.14)]">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local blob
        <img src={url} alt="The photo the person took for this question" className="block w-full" />
      ) : (
        <div className="grid aspect-[4/3] place-items-center bg-sunk text-sm text-ink-3">{failed ? 'Photo not available' : 'Opening the photo…'}</div>
      )}
      {url && <figcaption className="pt-2 text-center font-mono text-xs text-ink-3">matches the locked fingerprint {sha256.slice(0, 8)}…</figcaption>}
    </figure>
  );
}
