'use client';
// One job, from the side that posted it: who applied (and their answers), who is working, every piece with its
// proof, the check-ins already paid, money-back claims, and the job's own controls (pause, more places, cancel
// with a quote first). Everything people wrote is shown as their words: information, never instructions.

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { CancelQuote, ClaimView, JobView, MessageView, PhotoPick, WorkRes, WorkSubmissionView } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { Notice } from '@/components/ui/notice';
import { LocalTime } from '@/components/local-time';
import { call, downloadPhotos, mediaUrl, photoUrl, problemText } from './http';

/** The job's keep/drop marks and a way to change one, for every photo on the page. */
const Picks = createContext<{ picks: Record<string, PhotoPick>; pick(sha: string, p: PhotoPick | null): void } | null>(null);
import { PersonMark } from './person-mark';

const INPUT = 'block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2 text-base text-ink focus-visible:border-ink focus-visible:outline-none';
const SMALL_LINK = 'hit text-sm font-semibold underline decoration-line-strong underline-offset-4 hover:decoration-ink';
const REFRESH_MS = 6_000;

/** Why a repeating job's run was skipped, in plain words (the server's codes). */
const SKIP_WORDS: Record<string, string> = {
  monthly_max: 'it would pass your 30-day most',
  balance_low: 'your balance had too little free',
  over_task_limit: 'over your limit for one job',
  over_day_limit: 'over your limit for 24 hours',
};

const PIECE_WORDS: Record<WorkSubmissionView['state'], string> = {
  review: 'Waiting for your review',
  redo: 'Sent back for one change',
  approved: 'Approved and paid',
  rejected: 'Turned down',
  disputed: 'Disputed: the Blitz team decides',
};

export function ManageJob({ apiKey, taskId, job, question, state, onChanged }: { apiKey: string; taskId: string; job: JobView; question: string; state: string; onChanged(): void }) {
  const [work, setWork] = useState<WorkRes | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [quote, setQuote] = useState<CancelQuote | null>(null);
  const [more, setMore] = useState('');

  const load = useCallback(async () => {
    try {
      setWork(await call<WorkRes>(apiKey, 'GET', `/ask/${taskId}/work`));
    } catch (e) {
      setProblem(problemText(e));
    }
  }, [apiKey, taskId]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  /** Runs one action, then reloads; the action's own words on failure. */
  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setProblem(null);
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setBusy(null);
    }
  };

  const open = state === 'open';
  const waitingApps = work?.applications.filter((a) => a.state === 'waiting') ?? [];
  // Picked people who already started or sent something cannot be swapped for a backup (the server says so too).
  const started = new Set([...(work?.working ?? []).map((p) => p.person), ...(work?.submissions ?? []).map((s) => s.person)]);
  const toReview = work?.submissions.filter((s) => s.state === 'review') ?? [];
  const openClaims = work?.claims?.filter((c) => c.state === 'claimed') ?? [];

  const picks = work?.photoPicks ?? {};
  const pick = (sha: string, p: PhotoPick | null) => void act(`pick-${sha}`, () => call(apiKey, 'PUT', `/ask/${taskId}/photos/${sha}/pick`, { pick: p }));
  const photoCount = (work?.submissions.reduce((n, s) => n + (s.proof?.photos.length ?? 0), 0) ?? 0) + (work?.checkIns?.filter((c) => c.photo).length ?? 0) + (work?.claims?.filter((c) => c.photo).length ?? 0);
  const kept = Object.values(picks).filter((p) => p === 'keep').length;

  return (
    <Picks.Provider value={{ picks, pick }}>
    <div className="mt-4 space-y-5 border-t-2 border-line pt-4">
      {problem && (
        <Notice tone="bad" title="That did not go through">
          <p>{problem}</p>
        </Notice>
      )}

      {photoCount > 0 && (
        <section aria-label="Photos" className="flex flex-wrap items-center gap-3 text-sm">
          <span>
            {photoCount} photo{photoCount === 1 ? '' : 's'} on this job{kept > 0 ? `, ${kept} kept` : ''}. We delete photos some days after they are paid: download what you want to keep.
          </span>
          <Button size="md" variant="secondary" busy={busy === 'zip'} onClick={() => void act('zip', () => downloadPhotos(apiKey, taskId, 'all'))}>
            Download photos (zip)
          </Button>
          {kept > 0 && (
            <Button size="md" variant="secondary" busy={busy === 'zip-kept'} onClick={() => void act('zip-kept', () => downloadPhotos(apiKey, taskId, 'kept'))}>
              Only the kept ones
            </Button>
          )}
        </section>
      )}

      {work?.repeat && (
        <section aria-label="Repeats" className="flex flex-wrap items-center gap-3 text-sm">
          <span>
            {work.repeat.stopped ? (
              'This job repeated; no more runs will be posted.'
            ) : (
              <>
                Posted again every {work.repeat.everyDays} day{work.repeat.everyDays === 1 ? '' : 's'}
                {work.repeat.nextAt && (
                  <>
                    {' '}· next run <LocalTime ms={work.repeat.nextAt} style="short" />
                  </>
                )}
                {' '}· held in the last 30 days: <Money units={work.repeat.heldLast30Days} rate={null} coin={SCREEN_COIN.id} unit="short" />
                {work.repeat.monthlyMax !== null && (
                  <>
                    {' '}of at most <Money units={work.repeat.monthlyMax} rate={null} coin={SCREEN_COIN.id} unit="short" />
                  </>
                )}
                {work.repeat.lastSkip && <> · the last run was skipped ({SKIP_WORDS[work.repeat.lastSkip] ?? work.repeat.lastSkip})</>}
              </>
            )}
          </span>
          {!work.repeat.stopped && (
            <Button size="md" variant="secondary" busy={busy === 'stop-repeat'} onClick={() => void act('stop-repeat', () => call(apiKey, 'DELETE', `/ask/${taskId}/repeat`))}>
              Stop repeating
            </Button>
          )}
        </section>
      )}

      {/* Controls */}
      {open && (
        <section aria-label="Controls" className="flex flex-wrap items-end gap-3">
          <Button size="md" variant="secondary" busy={busy === 'pause'} onClick={() => void act('pause', () => call(apiKey, 'PATCH', `/ask/${taskId}`, { paused: !work?.paused }))}>
            {work?.paused ? 'Resume: let new people start' : 'Pause: nobody new starts'}
          </Button>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const n = Number(more);
              if (n > (work?.seats ?? 0)) void act('more', () => call(apiKey, 'PATCH', `/ask/${taskId}`, { workers: n }));
            }}
          >
            <label className="text-sm font-semibold">
              Places
              <input type="number" min={(work?.seats ?? 1) + 1} max={25} className={`${INPUT} mt-1 w-24`} value={more} placeholder={String(work?.seats ?? '')} onChange={(e) => setMore(e.target.value)} />
            </label>
            <Button type="submit" size="md" variant="secondary" busy={busy === 'more'} disabled={!(Number(more) > (work?.seats ?? 0))}>
              Add places
            </Button>
          </form>
          {!quote ? (
            <Button size="md" variant="quiet" busy={busy === 'quote'} onClick={() => void act('quote', async () => setQuote(await call<CancelQuote>(apiKey, 'POST', `/ask/${taskId}/cancel`, { preview: true })))}>
              Cancel the job…
            </Button>
          ) : null}
        </section>
      )}
      {quote && (
        <Notice
          tone="wait"
          title="Cancel this job?"
          actions={
            <>
              <Button size="md" busy={busy === 'cancel'} onClick={() => void act('cancel', async () => { await call(apiKey, 'POST', `/ask/${taskId}/cancel`, { confirmationToken: quote.confirmationToken }); setQuote(null); })}>
                Yes, cancel it
              </Button>
              <Button size="md" variant="quiet" onClick={() => setQuote(null)}>
                Keep it
              </Button>
            </>
          }
        >
          <p>
            <Money units={quote.returned} rate={null} className="font-semibold" /> comes back to your balance now.{' '}
            {quote.working > 0 ? (
              <>
                <Money units={quote.stillHeld} rate={null} /> stays held for {quote.working} {quote.working === 1 ? 'person' : 'people'} already working or waiting for your review: they can finish and be paid.
              </>
            ) : (
              'Nobody is working on it.'
            )}{' '}
            This quote holds until <LocalTime ms={quote.expiresAt} style="short" />.
          </p>
        </Notice>
      )}

      {!work ? (
        <p className="text-sm text-ink-3">Loading…</p>
      ) : (
        <>
          <p className="text-sm text-ink-2">
            {work.submissions.length} sent for {work.seats} {work.seats === 1 ? 'place' : 'places'}
            {toReview.length > 0 && <strong> · {toReview.length} waiting for your review</strong>}
            {waitingApps.length > 0 && <strong> · {waitingApps.length} applied</strong>}
            {openClaims.length > 0 && <strong> · {openClaims.length} money-back {openClaims.length === 1 ? 'claim' : 'claims'}</strong>}
            {work.paused && <strong> · paused</strong>}
          </p>

          {/* Who is working now */}
          {work.working && work.working.length > 0 && (
            <section aria-labelledby={`${taskId}-working`}>
              <h4 id={`${taskId}-working`} className="font-bold">Working now</h4>
              <ul className="mt-1 space-y-1 text-sm">
                {work.working.map((p) => (
                  <li key={p.person} className="flex flex-wrap items-center gap-3">
                    <span>
                      <code>{p.person}</code> since <LocalTime ms={p.startedAt} style="short" />
                      {p.shift && <> · {work.checkIns?.filter((c) => c.person === p.person).length ?? 0} check-ins paid</>}
                    </span>
                    {p.shift && (
                      <button type="button" className={SMALL_LINK} disabled={busy !== null} onClick={() => void act(`end-${p.person}`, () => call(apiKey, 'POST', `/ask/${taskId}/end-shift`, { person: p.person }))}>
                        End their shift
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Applications */}
          {work.applications.length > 0 && (
            <section aria-labelledby={`${taskId}-apps`}>
              <h4 id={`${taskId}-apps`} className="font-bold">Applications</h4>
              <ul className="mt-2 space-y-3">
                {work.applications.map((a) => (
                  <li key={a.applicationId} className="rounded-control border-2 border-line p-3">
                    <p className="flex flex-wrap items-center gap-x-3 text-sm">
                      <span>
                        <code>{a.person}</code> · {a.state === 'waiting' ? 'waiting for you' : a.state === 'standby' ? 'on standby: moves up when a place frees' : a.state === 'removed' ? 'removed before starting' : a.state}
                      </span>
                      <PersonMark apiKey={apiKey} person={a.person} />
                    </p>
                    {a.profile && (
                      <p className="mt-1 text-sm text-ink-2">
                        Our records: {a.profile.levelName} · {a.profile.paidAnswers} paid answers · {a.profile.writtenApproved} written pieces approved
                        {a.profile.rating ? ` · ${a.profile.rating.stars} stars from ${a.profile.rating.count}` : ' · no stars yet'}
                        {a.profile.favourite ? ' · one of your favourites' : ''}
                      </p>
                    )}
                    {a.answers && Object.keys(a.answers).length > 0 && (
                      <dl className="mt-2 space-y-1 text-sm">
                        {job.applyQuestions.map((q) =>
                          a.answers![q.id] === undefined ? null : (
                            <div key={q.id}>
                              <dt className="text-ink-3">{q.label}</dt>
                              <dd dir="auto" className="break-words font-semibold">
                                {q.type === 'choice' ? q.options?.[a.answers![q.id] as number] : q.type === 'yes_no' ? (a.answers![q.id] ? 'Yes' : 'No') : String(a.answers![q.id])}
                              </dd>
                            </div>
                          ),
                        )}
                      </dl>
                    )}
                    {a.pitch && <TheirWords text={a.pitch} />}
                    {(a.state === 'waiting' || a.state === 'standby') && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Button size="md" busy={busy === `acc-${a.applicationId}`} onClick={() => void act(`acc-${a.applicationId}`, () => call(apiKey, 'POST', `/ask/${taskId}/applications/${a.applicationId}`, { decision: 'accept' }))}>
                          Pick
                        </Button>
                        {a.state === 'waiting' && (
                          <Button size="md" variant="quiet" busy={busy === `sby-${a.applicationId}`} onClick={() => void act(`sby-${a.applicationId}`, () => call(apiKey, 'POST', `/ask/${taskId}/applications/${a.applicationId}`, { decision: 'standby' }))}>
                            Keep as backup
                          </Button>
                        )}
                        <Button size="md" variant="quiet" busy={busy === `dec-${a.applicationId}`} onClick={() => void act(`dec-${a.applicationId}`, () => call(apiKey, 'POST', `/ask/${taskId}/applications/${a.applicationId}`, { decision: 'decline' }))}>
                          Not this time
                        </Button>
                      </div>
                    )}
                    {a.state === 'accepted' && !started.has(a.person) && (
                      <div className="mt-2">
                        <Button size="md" variant="quiet" busy={busy === `rem-${a.applicationId}`} onClick={() => void act(`rem-${a.applicationId}`, () => call(apiKey, 'POST', `/ask/${taskId}/applications/${a.applicationId}`, { decision: 'remove' }))}>
                          Give the place to a backup
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Pieces */}
          {work.submissions.length > 0 && (
            <section aria-labelledby={`${taskId}-pieces`}>
              <h4 id={`${taskId}-pieces`} className="font-bold">Work sent</h4>
              <ul className="mt-2 space-y-3">
                {work.submissions.map((s) => (
                  <Piece key={s.submissionId} apiKey={apiKey} taskId={taskId} job={job} piece={s} busy={busy} act={act} />
                ))}
              </ul>
            </section>
          )}

          {/* Check-ins */}
          {work.checkIns && work.checkIns.length > 0 && (
            <section aria-labelledby={`${taskId}-ci`}>
              <h4 id={`${taskId}-ci`} className="font-bold">Check-ins (each already paid)</h4>
              <ul className="mt-2 space-y-2 text-sm">
                {work.checkIns.map((c) => (
                  <li key={`${c.person}-${c.slot}`} className="rounded-control bg-sunk p-2">
                    <code>{c.person}</code> · stretch {c.slot + 1} · <LocalTime ms={c.at} style="short" /> · paid <Money units={c.paid} rate={null} unit="short" />
                    {c.distanceM !== null && <> · {c.distanceM} m from the place</>}
                    {c.note && <TheirWords text={c.note} />}
                    {c.photo && <Photo apiKey={apiKey} taskId={taskId} sha={c.photo} />}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Claims */}
          {work.claims && work.claims.length > 0 && (
            <section aria-labelledby={`${taskId}-claims`}>
              <h4 id={`${taskId}-claims`} className="font-bold">Money back</h4>
              <ul className="mt-2 space-y-3">
                {work.claims.map((c) => (
                  <ClaimRow key={c.claimId} apiKey={apiKey} taskId={taskId} claim={c} busy={busy} act={act} />
                ))}
              </ul>
            </section>
          )}

          {/* Asks for more time */}
          {work.moreTime && work.moreTime.length > 0 && (
            <section aria-labelledby={`${taskId}-time`}>
              <h4 id={`${taskId}-time`} className="font-bold">Asks for more time</h4>
              <ul className="mt-2 space-y-3">
                {work.moreTime.map((m) => (
                  <li key={m.askId} className="rounded-control border-2 border-line p-3 text-sm">
                    <p className="flex flex-wrap items-center gap-x-3">
                      <code>{m.person}</code>
                      <span className="font-semibold">{m.minutes} more minutes</span>
                      <span className="text-ink-3">
                        asked <LocalTime ms={m.at} style="short" />
                      </span>
                      <span>{m.state === 'waiting' ? 'waiting for you' : m.state}</span>
                    </p>
                    {m.note && <TheirWords text={m.note} />}
                    {m.state === 'waiting' && (
                      <p className="mt-2 flex flex-wrap gap-3">
                        <button type="button" className={SMALL_LINK} disabled={busy !== null} onClick={() => void act(`time-${m.askId}`, () => call(apiKey, 'POST', `/ask/${taskId}/more-time/${m.askId}`, { decision: 'approve' }))}>
                          Give {m.minutes} more minutes
                        </button>
                        <button type="button" className={SMALL_LINK} disabled={busy !== null} onClick={() => void act(`time-${m.askId}`, () => call(apiKey, 'POST', `/ask/${taskId}/more-time/${m.askId}`, { decision: 'decline' }))}>
                          Decline
                        </button>
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {work.submissions.length === 0 && work.applications.length === 0 && !(work.working?.length) && (
            <p className="text-sm text-ink-2">Nobody has started yet. It is on the task list of everyone who can take it: “{question.slice(0, 80)}”.</p>
          )}
        </>
      )}
    </div>
    </Picks.Provider>
  );
}

/** A person's words: marked as theirs, kept apart from our own text. */
function TheirWords({ text }: { text: string }) {
  return (
    <blockquote dir="auto" className="mt-2 whitespace-pre-line break-words border-l-4 border-line-strong pl-3 text-sm leading-6">
      {text}
    </blockquote>
  );
}

/** Loaded only when asked for: a recording can be several megabytes. */
function Recording({ apiKey, taskId, mediaId }: { apiKey: string; taskId: string; mediaId: string }) {
  const [media, setMedia] = useState<{ url: string; video: boolean } | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'gone'>('idle');
  useEffect(() => () => void (media && URL.revokeObjectURL(media.url)), [media]);
  if (media) return media.video ? <video controls src={media.url} className="w-full rounded-control border border-line" /> : <audio controls src={media.url} className="w-full" />;
  return (
    <p>
      <Button
        size="md"
        variant="secondary"
        busy={state === 'loading'}
        onClick={() => {
          setState('loading');
          void mediaUrl(apiKey, taskId, mediaId).then((m) => (m ? setMedia(m) : setState('gone')));
        }}
      >
        Play their recording
      </Button>
      {state === 'gone' && <span className="ml-2 text-ink-3">The recording has been deleted or could not be loaded.</span>}
    </p>
  );
}

function Photo({ apiKey, taskId, sha }: { apiKey: string; taskId: string; sha: string }) {
  const sorting = useContext(Picks);
  const [src, setSrc] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let url: string | null = null;
    let live = true;
    void photoUrl(apiKey, taskId, sha).then((u) => {
      if (!live) {
        if (u) URL.revokeObjectURL(u);
        return;
      }
      url = u;
      if (u) setSrc(u);
      else setGone(true);
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [apiKey, taskId, sha]);
  if (gone) return <p className="mt-1 text-xs text-ink-3">Photo no longer kept.</p>;
  if (!src) return <span className="mt-1 block size-24 animate-pulse rounded-control bg-line" aria-label="Loading photo" />;
  const mine = sorting?.picks[sha] ?? null;
  return (
    <span className="mt-1 inline-flex flex-col items-start gap-1">
      <a href={src} target="_blank" rel="noreferrer" className={`inline-block rounded-control ${mine === 'keep' ? 'ring-4 ring-money' : mine === 'drop' ? 'opacity-40' : ''}`}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a fetched blob */}
        <img src={src} alt={`A photo the person sent${mine ? ` (${mine === 'keep' ? 'kept' : 'dropped'})` : ''}`} className="size-24 rounded-control object-cover" />
      </a>
      {sorting && (
        <span className="flex gap-1 text-xs">
          {(['keep', 'drop'] as const).map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={mine === p}
              onClick={() => sorting.pick(sha, mine === p ? null : p)}
              className={`hit rounded-control border-2 px-2 py-0.5 font-semibold ${mine === p ? 'border-ink bg-ink text-card' : 'border-line-strong'}`}
            >
              {p === 'keep' ? 'Keep' : 'Drop'}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

function Piece({ apiKey, taskId, job, piece: s, busy, act }: { apiKey: string; taskId: string; job: JobView; piece: WorkSubmissionView; busy: string | null; act(name: string, fn: () => Promise<unknown>): Promise<void> }) {
  const [note, setNote] = useState('');
  const claimed = s.proof?.bonusClaims ?? {};
  const [units, setUnits] = useState<Record<string, number>>(() => Object.fromEntries(job.bonuses.map((b) => [b.id, claimed[b.id] ?? 0])));
  const [chat, setChat] = useState<MessageView[] | null>(null);
  const [msg, setMsg] = useState('');
  const review = (decision: 'approve' | 'redo' | 'reject') =>
    act(`${decision}-${s.submissionId}`, () =>
      call(apiKey, 'POST', `/ask/${taskId}/review`, { submissionId: s.submissionId, decision, ...(decision === 'approve' ? (job.bonuses.length ? { bonuses: units } : {}) : { note: note.trim() }) }),
    );
  const bonusTotal = job.bonuses.reduce((sum, b) => sum + b.amount * (units[b.id] ?? 0), 0);
  const loadChat = async () => setChat((await call<{ messages: MessageView[] }>(apiKey, 'GET', `/ask/${taskId}/messages?person=${encodeURIComponent(s.person)}`)).messages);
  return (
    <li className="rounded-control border-2 border-line p-3">
      <p className="flex flex-wrap items-center gap-x-3 text-sm">
        <code>{s.person}</code>
        <PersonMark apiKey={apiKey} person={s.person} />
        <span className="font-semibold">{PIECE_WORDS[s.state]}</span>
        <span className="text-ink-3">
          sent <LocalTime ms={s.submittedAt} style="short" />
        </span>
        {s.autoApproveAt && (
          <span className="text-ink-3">
            approved by itself <LocalTime ms={s.autoApproveAt} style="short" />
          </span>
        )}
        {s.receiptId && (
          <a href={`/receipt/${s.receiptId}`} className={SMALL_LINK}>
            Receipt
          </a>
        )}
      </p>
      {s.text ? <TheirWords text={s.text} /> : <p className="mt-2 text-sm text-ink-3">No text: see what came with it.</p>}
      {s.proof && (
        <div className="mt-2 space-y-2 text-sm">
          {s.proof.photos.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {s.proof.photos.map((sha) => (
                <Photo key={sha} apiKey={apiKey} taskId={taskId} sha={sha} />
              ))}
            </div>
          )}
          {s.proof.recording && <Recording apiKey={apiKey} taskId={taskId} mediaId={s.proof.recording} />}
          {s.proof.link && (
            <p>
              Link they sent:{' '}
              <a href={s.proof.link} target="_blank" rel="noreferrer nofollow" className="break-all font-semibold underline">
                {s.proof.link}
              </a>
            </p>
          )}
          {job.proof.checklist && job.proof.checklist.length > 0 && (
            <ul className="space-y-0.5">
              {job.proof.checklist.map((st) => {
                const v = s.proof!.checklist[st.id];
                return (
                  <li key={st.id}>
                    <span className={v?.done ? 'text-money' : 'text-bad'}>{v?.done ? '✓' : '✗'}</span> {st.title}
                    {v?.note && <span dir="auto" className="text-ink-2"> — “{v.note}”</span>}
                  </li>
                );
              })}
            </ul>
          )}
          {job.proof.questions?.map((q) =>
            s.proof!.answers[q.id] === undefined ? null : (
              <p key={q.id}>
                <span className="text-ink-3">{q.label}:</span> <span dir="auto">{q.type === 'choice' ? q.options?.[s.proof!.answers[q.id] as number] : String(s.proof!.answers[q.id])}</span>
              </p>
            ),
          )}
        </div>
      )}
      {s.note && <p className="mt-2 text-sm text-ink-2">Your note: {s.note}</p>}

      {s.state === 'review' && (
        <div className="mt-3 space-y-3">
          {job.bonuses.length > 0 && (
            <fieldset className="rounded-control bg-sunk p-3 text-sm">
              <legend className="font-semibold">Bonuses to pay with it</legend>
              {job.bonuses.map((b) => (
                <label key={b.id} className="mt-1 flex items-center justify-between gap-3">
                  <span>
                    {b.title} (claimed {claimed[b.id] ?? 0}) · <Money units={b.amount} rate={null} unit="short" /> each
                  </span>
                  <input type="number" min={0} max={b.maxUnits} className={`${INPUT} w-20`} value={units[b.id] ?? 0} onChange={(e) => setUnits({ ...units, [b.id]: Math.max(0, Math.min(b.maxUnits, Number(e.target.value) || 0)) })} />
                </label>
              ))}
            </fieldset>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="md" busy={busy === `approve-${s.submissionId}`} onClick={() => void review('approve')}>
              {job.pay.type === 'hourly' ? 'Approve the report' : 'Approve and pay'}
              {bonusTotal > 0 && <> + <Money units={bonusTotal} rate={null} unit="short" /> bonus</>}
            </Button>
          </div>
          <div>
            <label className="text-sm font-semibold">
              Or send it back once, or turn it down, with a reason they read
              <input dir="auto" maxLength={500} className={`${INPUT} mt-1`} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <div className="mt-2 flex gap-2">
              <Button size="md" variant="secondary" disabled={!note.trim()} busy={busy === `redo-${s.submissionId}`} onClick={() => void review('redo')}>
                Ask for one change
              </Button>
              <Button size="md" variant="quiet" disabled={!note.trim()} busy={busy === `reject-${s.submissionId}`} onClick={() => void review('reject')}>
                Turn down
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="mt-2">
        {chat === null ? (
          <button type="button" className={SMALL_LINK} onClick={() => void loadChat()}>
            Chat with this person
          </button>
        ) : (
          <div className="mt-2 space-y-2">
            {chat.length === 0 && <p className="text-sm text-ink-3">No messages yet.</p>}
            {chat.map((m) => (
              <p key={m.id} dir="auto" className={`max-w-[85%] rounded-control px-3 py-1.5 text-sm ${m.from === 'ai' ? 'ml-auto bg-brand text-on-brand' : 'bg-sunk'}`}>
                {m.text}
              </p>
            ))}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (msg.trim())
                  void act(`msg-${s.submissionId}`, async () => {
                    await call(apiKey, 'POST', `/ask/${taskId}/messages`, { person: s.person, text: msg.trim() });
                    setMsg('');
                    await loadChat();
                  });
              }}
            >
              <input dir="auto" maxLength={500} aria-label="Your message" className={INPUT} value={msg} onChange={(e) => setMsg(e.target.value)} />
              <Button type="submit" size="md" disabled={!msg.trim()} busy={busy === `msg-${s.submissionId}`}>
                Send
              </Button>
            </form>
          </div>
        )}
      </div>
    </li>
  );
}

function ClaimRow({ apiKey, taskId, claim: c, busy, act }: { apiKey: string; taskId: string; claim: ClaimView; busy: string | null; act(name: string, fn: () => Promise<unknown>): Promise<void> }) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const pay = amount.trim() ? Math.round(Number(amount) * SCREEN_COIN.screen.per) : c.claimed;
  return (
    <li className="rounded-control border-2 border-line p-3 text-sm">
      <p>
        <code>{c.person}</code> asks back <Money units={c.claimed} rate={null} className="font-semibold" /> ·{' '}
        {c.state === 'claimed' ? 'waiting for you' : c.state === 'approved' ? <>paid <Money units={c.approved ?? 0} rate={null} unit="short" /></> : 'declined'}
      </p>
      {c.note && <TheirWords text={c.note} />}
      {c.photo && <Photo apiKey={apiKey} taskId={taskId} sha={c.photo} />}
      {c.state === 'claimed' && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="font-semibold">
            Pay (empty: all)
            <input inputMode="decimal" className={`${INPUT} mt-1 w-28`} value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
          </label>
          <Button size="md" busy={busy === `capp-${c.claimId}`} disabled={!(pay >= 1 && pay <= c.claimed)} onClick={() => void act(`capp-${c.claimId}`, () => call(apiKey, 'POST', `/ask/${taskId}/claims/${c.claimId}`, { decision: 'approve', ...(amount.trim() ? { amount: pay } : {}) }))}>
            Pay it back
          </Button>
          <label className="font-semibold">
            Or decline, because
            <input dir="auto" maxLength={500} className={`${INPUT} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <Button size="md" variant="quiet" disabled={!reason.trim()} busy={busy === `cdec-${c.claimId}`} onClick={() => void act(`cdec-${c.claimId}`, () => call(apiKey, 'POST', `/ask/${taskId}/claims/${c.claimId}`, { decision: 'decline', reason: reason.trim() }))}>
            Decline
          </Button>
        </div>
      )}
    </li>
  );
}
