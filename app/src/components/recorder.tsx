'use client';
// Records the person's voice, or their screen, and sends it as proof. Nothing is sent until they press send.

import { useEffect, useRef, useState } from 'react';
import { failureMessage } from '@/lib/api';
import { Button } from './ui/button';

const MAX_SECONDS = 90;

export function Recorder({ kind, upload, onRecorded, disabled }: { kind: 'audio' | 'screen'; upload(blob: Blob): Promise<string>; onRecorded(id: string): void; disabled?: boolean }) {
  const [state, setState] = useState<'idle' | 'recording' | 'sending' | 'done'>('idle');
  const [seconds, setSeconds] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const saved = useRef(false);
  // The newest callbacks: the rest of the form changes while a recording runs, and an old callback would undo that.
  const calls = useRef({ upload, onRecorded });
  calls.current = { upload, onRecorded };
  const canScreen = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;
  const can = typeof window !== 'undefined' && 'MediaRecorder' in window && !!navigator.mediaDevices?.getUserMedia && (kind === 'audio' || canScreen);

  useEffect(() => {
    if (state !== 'recording') return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [state]);
  useEffect(() => {
    if (state === 'recording' && seconds >= MAX_SECONDS) recorder.current?.stop();
  }, [state, seconds]);
  useEffect(() => () => recorder.current?.stream.getTracks().forEach((t) => t.stop()), []);

  const start = async () => {
    setProblem(null);
    try {
      const stream = kind === 'audio' ? await navigator.mediaDevices.getUserMedia({ audio: true }) : await navigator.mediaDevices.getDisplayMedia({ video: true });
      const chunks: Blob[] = [];
      // A low rate keeps a minute and a half well under the size our server takes.
      const r = new MediaRecorder(stream, { audioBitsPerSecond: 48_000, videoBitsPerSecond: 500_000 });
      recorder.current = r;
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: r.mimeType });
        setState('sending');
        try {
          calls.current.onRecorded(await calls.current.upload(blob));
          setUrl(URL.createObjectURL(blob));
          saved.current = true;
          setState('done');
        } catch (e) {
          // The take saved before this one, if any, still stands.
          setProblem(failureMessage(e));
          setState(saved.current ? 'done' : 'idle');
        }
      };
      // The browser's own "stop sharing" button ends it too.
      stream.getTracks().forEach((t) => t.addEventListener('ended', () => r.state === 'recording' && r.stop()));
      setSeconds(0);
      r.start();
      setState('recording');
    } catch {
      setProblem(kind === 'audio' ? 'The microphone could not be used. Allow it for this site and try again.' : 'The screen could not be recorded.');
    }
  };

  if (!can) {
    return <p className="rounded-control bg-wait-soft p-3 text-sm font-semibold text-wait">This browser cannot record {kind === 'audio' ? 'sound' : 'the screen'}. Try a computer with Chrome.</p>;
  }
  return (
    <div className="rounded-control border-2 border-line-strong p-4">
      <p className="font-bold">{kind === 'audio' ? 'Your voice recording' : 'Your screen recording'}</p>
      <p className="text-sm text-ink-3">Up to {MAX_SECONDS} seconds. {kind === 'screen' ? 'Show only what the job asks: never passwords or private messages.' : ''}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {state === 'recording' ? (
          <Button size="md" onClick={() => recorder.current?.stop()}>Stop ({seconds} s)</Button>
        ) : (
          <Button size="md" variant="secondary" busy={state === 'sending'} disabled={disabled} onClick={() => void start()}>
            {state === 'done' ? 'Record again' : 'Start recording'}
          </Button>
        )}
        {state === 'done' && <span className="text-sm font-semibold text-money">Saved. It is sent with your answer.</span>}
      </div>
      {url && state !== 'recording' && (kind === 'audio' ? <audio controls src={url} className="mt-3 w-full" /> : <video controls src={url} className="mt-3 w-full rounded-control" />)}
      {problem && <p role="alert" className="mt-2 text-sm text-bad">{problem}</p>}
    </div>
  );
}
