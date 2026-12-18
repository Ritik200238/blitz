'use client';
// One question and what came back: who is still being waited for, or the split, how sure it is, what it cost, the
// reasons, the photos and the receipts. A demo robot's answer is always named as the robot's.

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Chart, Reasons } from '@/components/charts';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/icons';
import type { AnswerFormat, AnswerType, AskStatusRes } from '@/lib/contract';
import { priceWords } from '@/lib/format';
import { askApi } from './api';

export interface Asked {
  taskId: string;
  question: string;
  answerType: AnswerType;
  format: AnswerFormat | null;
  options: string[] | null;
  image: string | null;
  optionImages: (string | null)[] | null;
  panel: boolean;
  photo: boolean;
}

export function Result({ apiKey, asked, onDone }: { apiKey: string; asked: Asked; onDone: () => void }) {
  const [status, setStatus] = useState<AskStatusRes | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [online, setOnline] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const running = status === null || status.status === 'waiting';

  useEffect(() => {
    let on = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const s = await askApi.status(apiKey, asked.taskId);
        if (!on) return;
        setStatus(s);
        setProblem(null);
        if (s.status === 'waiting') {
          timer = setTimeout(look, 2_000);
          askApi.estimate().then((e) => on && setOnline(e.peopleOnline), () => undefined);
        } else onDone();
      } catch (e) {
        if (!on) return;
        setProblem((e as Error).message);
        timer = setTimeout(look, 5_000);
      }
    };
    void look();
    return () => {
      on = false;
      clearTimeout(timer);
    };
    // onDone only refreshes the history list: a new function must not restart the polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, asked.taskId]);

  // Told by the browser when it ends, if the asker asked for that and is looking at something else.
  const ended = status !== null && status.status !== 'waiting';
  useEffect(() => {
    if (ended && document.hidden) void tell(asked.question);
  }, [ended, asked.question]);

  const paidIds = status?.status === 'settled' ? status.receipts.join(',') : null;
  useEffect(() => {
    if (!asked.photo || paidIds === null || paidIds === '') return;
    let on = true;
    void Promise.all(paidIds.split(',').map((id) => askApi.photo(apiKey, asked.taskId, id))).then((urls) => on && setPhotos(urls.filter((u): u is string => u !== null)));
    return () => {
      on = false;
    };
  }, [apiKey, asked.taskId, asked.photo, paidIds]);
  /** Per answer: our demo robot's, not a person's. */
  const robots = status?.status === 'settled' ? (status.demo ?? []) : [];

  const cancel = async () => {
    setBusy(true);
    try {
      await askApi.cancel(apiKey, asked.taskId);
      setStatus({ status: 'expired' });
      onDone();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Result" aria-live="polite" className="hard rounded-card border-2 border-ink bg-card p-5 sm:p-6">
      <p dir="auto" className="break-words text-xl font-bold leading-7">{asked.question}</p>

      {running && (
        <div className="mt-4">
          <p className="flex items-center gap-2 font-semibold">
            <Spinner />
            {status?.status === 'waiting' ? `${status.answers} of ${status.needed} answers in` : 'Sending'}
          </p>
          <Notify question={asked.question} />
          <p className="mt-1 text-sm leading-6 text-ink-2">
            {online === null ? '' : online > 0 ? `${online} ${online === 1 ? 'person is' : 'people are'} online now. ` : 'Nobody is online right now. With a free test key our demo robot may answer, and the result will say so. '}
            You can leave this page: the question stays in your list below.
          </p>
          {status?.status === 'waiting' && status.confidence !== undefined && <p className="mt-1 text-sm">So far {Math.round(status.confidence * 100)}% sure.</p>}
          <Button variant="quiet" size="md" className="mt-2 -ml-3" busy={busy} onClick={() => void cancel()}>
            Take the question back
          </Button>
        </div>
      )}

      {status?.status === 'expired' && <p className="mt-4 font-semibold">Ended with no answer. Nothing was paid for one.</p>}
      {status?.status === 'no_agreement' && <p className="mt-4 font-semibold">People did not agree, so there is no result. Nothing was paid.</p>}

      {status?.status === 'settled' && (
        <div className="mt-4 space-y-4">
          {robots.some(Boolean) && (
            <p className="rounded-control bg-wait-soft p-3 text-sm font-semibold text-wait">
              {robots.every(Boolean) ? 'Our demo robot answered: no person was online. This is not a real opinion.' : 'Some of these answers came from our demo robot, not a person.'}
            </p>
          )}
          <Chart data={{ answerType: asked.answerType, format: asked.format, options: asked.options, image: asked.image, optionImages: asked.optionImages, answers: status.answers ?? [] }} />
          {status.confidence !== undefined && (
            <p className="font-semibold">
              {Math.round(status.confidence * 100)}% sure
              {status.confidenceReached === false && <span className="font-normal text-ink-2">, short of what you asked: the budget or time ran out</span>}
            </p>
          )}
          <Reasons reasons={status.reasons} />
          {photos.length > 0 && (
            <div className="grid grid-cols-2 gap-3">
              {photos.map((u) => (
                <img key={u} src={u} alt="Photo sent with an answer" className="w-full rounded-control border border-line" />
              ))}
            </div>
          )}
          <p className="border-t border-line pt-3 text-sm">
            Paid <b className="tabular-nums">{priceWords(status.paid)}</b>.{' '}
            {status.receipts.map((id, i) => (
              <Link key={id} href={`/receipt/${id}`} target="_blank" className="mr-3 inline-flex min-h-11 items-center font-semibold underline underline-offset-2">
                Receipt {i + 1}
              </Link>
            ))}
          </p>
          <Share apiKey={apiKey} taskId={asked.taskId} />
        </div>
      )}

      {problem && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {problem}
        </p>
      )}
    </section>
  );
}

/** A browser notification. It needs this page to stay open in a tab. */
async function tell(question: string): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const title = 'Your result is ready';
  try {
    new Notification(title, { body: question });
  } catch {
    // Phones only allow notifications through a service worker.
    const reg = await navigator.serviceWorker?.register('/sw.js').then(() => navigator.serviceWorker.ready);
    await reg?.showNotification(title, { body: question });
  }
}

function Notify({ question }: { question: string }) {
  const [state, setState] = useState<NotificationPermission | 'none'>('none');
  useEffect(() => {
    if (typeof Notification !== 'undefined') setState(Notification.permission);
  }, []);
  if (typeof Notification === 'undefined' || state === 'denied') return null;
  if (state === 'granted') return <p className="mt-2 text-sm font-semibold text-money">We will notify you about “{question.slice(0, 40)}” while this tab stays open.</p>;
  return (
    <Button type="button" variant="secondary" size="md" className="mt-2" onClick={() => void Notification.requestPermission().then(setState)}>
      Notify me when it is ready
    </Button>
  );
}

/** A link to these results for anyone the asker sends it to. */
function Share({ apiKey, taskId }: { apiKey: string; taskId: string }) {
  const [link, setLink] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const run = async (act: () => Promise<void>) => {
    setNote(null);
    try {
      await act();
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  return (
    <div className="border-t border-line pt-3">
      {link ? (
        <>
          <p className="text-sm font-semibold">Anyone with this link sees the question, the answers and the reasons. No names.</p>
          <p className="mt-1 break-all rounded-control bg-sunk p-3 font-mono text-sm">
            <a href={link} target="_blank" rel="noreferrer">{link}</a>
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="md" variant="secondary" onClick={() => void run(async () => { await navigator.clipboard.writeText(link); setNote('Copied'); })}>
              Copy the link
            </Button>
            <Button type="button" size="md" variant="quiet" onClick={() => void run(async () => { await askApi.unshare(apiKey, taskId); setLink(null); setNote('The link is switched off.'); })}>
              Switch the link off
            </Button>
          </div>
        </>
      ) : (
        <Button type="button" size="md" variant="secondary" onClick={() => void run(async () => setLink(`${location.origin}/report/${(await askApi.share(apiKey, taskId)).token}`))}>
          Share these results
        </Button>
      )}
      {note && <p role="status" className="mt-1 text-sm text-ink-2">{note}</p>}
    </div>
  );
}
