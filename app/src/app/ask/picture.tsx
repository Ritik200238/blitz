'use client';
// Add one picture to a question or an option: chosen from the device, made small here, then uploaded.

import { useId, useState } from 'react';
import { imageUrl } from '@/components/charts';
import { shrinkPhoto } from '@/lib/photo';

export function Picture({ value, onChange, upload, label }: { value: string | null; onChange(id: string | null): void; upload(picture: Blob): Promise<string>; label: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const choose = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setProblem(null);
    try {
      onChange(await upload(await shrinkPhoto(file)));
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        {value && <img src={imageUrl(value)} alt="" className="size-20 rounded-control border border-line object-cover" />}
        <label htmlFor={id} className="inline-flex min-h-11 cursor-pointer items-center rounded-full border-2 border-line-strong bg-card px-4 text-sm font-bold focus-within:border-ink hover:bg-sunk">
          {busy ? 'Uploading…' : value ? 'Change picture' : label}
          <input id={id} type="file" accept="image/*" className="sr-only" disabled={busy} onChange={(e) => void choose(e.target.files?.[0])} />
        </label>
        {value && (
          <button type="button" onClick={() => onChange(null)} className="min-h-11 text-sm font-bold underline underline-offset-2">
            Remove
          </button>
        )}
      </div>
      {problem && <p role="alert" className="mt-1 text-sm text-bad">{problem}</p>}
    </div>
  );
}
