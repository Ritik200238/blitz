'use client';
// The photo for a photo task: take it, see it, retake it. It is shrunk on the phone, uploaded at once (so a
// refused photo is known while the person is still standing there), and sent with the answer.

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { api, ApiFailure, failureMessage } from '@/lib/api';
import { PHOTO_RULES } from '@/lib/contract';
import { PhotoError, shrinkPhoto } from '@/lib/photo';
import { Button } from './ui/button';
import { Notice } from './ui/notice';

interface PhotoCaptureProps {
  taskId: string;
  /** The uploaded photo's id, or null while there is none to send. */
  onPhoto(photoId: string | null): void;
  /** The task closed before the photo arrived: the answer can go without it, for the small time fee. */
  onClosed(): void;
  disabled?: boolean;
}

export function PhotoCapture({ taskId, onPhoto, onClosed, disabled }: PhotoCaptureProps) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const picked = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // so picking again after a refusal fires again
    if (!file) return;
    setBusy(true);
    setSent(false);
    setError(null);
    onPhoto(null);
    try {
      const jpeg = await shrinkPhoto(file);
      setPreview(URL.createObjectURL(jpeg));
      const saved = await api.uploadPhoto(taskId, jpeg, file.lastModified);
      setSent(true);
      onPhoto(saved.photoId);
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'task_closed') onClosed();
      setError(err instanceof PhotoError ? err.message : failureMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby={`photo-${taskId}`} className="border-2 border-dashed border-line-strong p-4">
      <h3 id={`photo-${taskId}`} className="font-semibold">
        Add a photo as proof
      </h3>
      <p className="mt-1 text-sm leading-6 text-ink-2">
        Take it now, of exactly what is asked. <strong className="text-ink">No faces, no number plates, nothing inside
        anyone’s home.</strong> Hidden data such as your location is removed. We delete the photo{' '}
        {PHOTO_RULES.keepDays} days after you are paid; the AI that asked keeps its copy.
      </p>

      {preview && (
        <figure className="mx-auto mt-4 max-w-xs bg-white p-2 pb-3 shadow-[0_10px_26px_rgb(0_0_0/0.14)]">
          {/* eslint-disable-next-line @next/next/no-img-element -- a local blob preview */}
          <img src={preview} alt="The photo you just took" className="block w-full" />
          <figcaption className="pt-2 text-center font-mono text-xs text-ink-3" aria-live="polite">
            {busy ? 'sending…' : sent ? 'ready to send with your answer' : 'not accepted'}
          </figcaption>
        </figure>
      )}

      {error && (
        <Notice tone="bad" className="mt-4" title="That photo cannot be used">
          <p>{error}</p>
        </Notice>
      )}

      <input ref={input} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => void picked(e)} />
      <Button variant="secondary" className="mt-4" busy={busy} disabled={disabled} onClick={() => input.current?.click()}>
        {preview ? 'Take another photo' : 'Take photo'}
      </Button>
    </section>
  );
}
