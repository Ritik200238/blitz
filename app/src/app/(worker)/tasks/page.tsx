'use client';
// Tasks: the list (price, answer type, time), then one question card, then what happened.
// While the pay line is still being set up, tasks are already open and pay is queued;
// the strip on top says which real step is running and how much pay is waiting.

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Gate } from '@/components/gate';
import { Question } from '@/components/question';
import { SetupStrip, setupStage } from '@/components/setup-strip';
import { LanguagePicker } from '@/components/language-picker';
import { LockedTasks } from '@/components/locked-tasks';
import { MyWork } from '@/components/my-work';
import { WritePad } from '@/components/write-pad';
import { emptyProof, isHourly, JobFacts, missingAnswers, MoreTimePanel, ProofForm, proofMissing, proofReq, QuestionsForm, ShiftPanel, type ProofDraft } from '@/components/job-parts';
import { RecoverLine } from '@/components/recover-line';
import { StorageNotice } from '@/components/storage-notice';
import { PhotoCapture } from '@/components/photo-capture';
import { TaskList, TaskListSkeleton } from '@/components/task-list';
import { applyTaskFilter, matcherOf, TaskFilters, useNewTaskAlerts, useTaskFilter } from '@/components/task-filters';
import { Countdown, TaskTags } from '@/components/task-tags';
import { TaskResult } from '@/components/task-result';
import { Blocked, CoinsDenied, PayLineClosed } from '@/components/work-states';
import { Button } from '@/components/ui/button';
import { ArrowLeftIcon, CheckIcon } from '@/components/ui/icons';
import { Money } from '@/components/ui/money';
import { Notice } from '@/components/ui/notice';
import { ReportTask } from '@/components/report-task';
import { AwayAlerts } from '@/components/away-alerts';
import { api, failureMessage, isFailure } from '@/lib/api';
import { WORK_RULES, type AnswerRes, type AnswerValue, type JobAnswers, type StartRes, type TasksRes, type TaskView } from '@/lib/contract';
import { LocationError, shareLocation } from '@/lib/location';
import { SCREEN_COIN, taskKindLabel, usdPerCoin } from '@/lib/format';
import { useSession } from '@/lib/session';

const LIST_REFRESH_MS = 4_000;
const WANTED = 'blitz.open';
/** Opening a task while this tab's wallet is still reaching our hub: retry this often, this many times (about 20 s). */
const START_RETRY_MS = 2_000;
const START_RETRIES = 10;

type View =
  | { name: 'list' }
  // value is a string only for a written task.
  // A job also carries its private brief (only after starting) and the proof being filled in.
  | { name: 'play'; task: TaskView; value: AnswerValue | string | null; photoId: string | null; closed: boolean; sending: boolean; error: string | null; redo: StartRes['redo'] | null; privateContext: string | null; proof: ProofDraft; reason: string }
  // A written task where the AI picks who writes: a short note about why you fit (and a job's questions).
  | { name: 'apply'; task: TaskView; pitch: string; answers: JobAnswers; sending: boolean; error: string | null }
  | { name: 'result'; task: TaskView; res: AnswerRes; answeredAt: number };

export default function TasksPage() {
  return (
    <Gate>
      <TasksFlow />
    </Gate>
  );
}

function TasksFlow() {
  const session = useSession();
  const { worker, withSession, settle, refresh, paused, serverOnline, config } = session;
  const router = useRouter();

  const [view, setView] = useState<View>({ name: 'list' });
  const [tasks, setTasks] = useState<TaskView[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Pick<TasksRes, 'nearHidden' | 'photoHidden' | 'levelHidden' | 'minimumHourlyUsd'> | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const sendRef = useRef<HTMLButtonElement>(null);

  const needsTest = worker !== null && worker.testState !== 'passed';
  useEffect(() => {
    if (needsTest) router.replace('/test');
  }, [needsTest, router]);

  const stage = worker ? setupStage(worker) : 'coins';
  const closedForWork = !worker || needsTest || worker.blocked || stage === 'denied' || stage === 'closed';

  // "Your pay line is ready" is said once, when it turns ready while the person is watching.
  const sawSetup = useRef(false);
  const [justReady, setJustReady] = useState(false);
  useEffect(() => {
    if (stage === 'coins' || stage === 'pay_line') sawSetup.current = true;
    if (stage === 'ready' && sawSetup.current) {
      sawSetup.current = false;
      setJustReady(true);
      const timer = setTimeout(() => setJustReady(false), 8_000);
      return () => clearTimeout(timer);
    }
  }, [stage]);

  // ---- the list: loaded now, then refreshed quietly while it is on screen ----
  const loadTasks = useCallback(async () => {
    try {
      const res = await withSession(() => api.tasks());
      setTasks(res.tasks);
      setHidden({ nearHidden: res.nearHidden, photoHidden: res.photoHidden, levelHidden: res.levelHidden, minimumHourlyUsd: res.minimumHourlyUsd });
      setListError(null);
    } catch (e) {
      // Paused, blocked and "server unreachable" each have their own message from the session state.
      if (isFailure(e, 'paused') || isFailure(e, 'unreachable')) return;
      if (isFailure(e, 'refused')) {
        void refresh();
        return;
      }
      setListError(failureMessage(e));
    }
  }, [withSession, refresh]);

  const listOnScreen = view.name === 'list' && !closedForWork;
  const { filter, sort, setFilter, setSort } = useTaskFilter();
  const alerts = useNewTaskAlerts(tasks, useMemo(() => matcherOf(filter), [filter]));
  useEffect(() => {
    if (!listOnScreen) return;
    void loadTasks();
    const timer = setInterval(() => void loadTasks(), LIST_REFRESH_MS);
    return () => clearInterval(timer);
  }, [listOnScreen, loadTasks]);

  // Arriving from the jobs board (/tasks?open=<id>): open that one once the list is here. Kept for this tab, so
  // it survives the short check a new person does first.
  const openRef = useRef<((task: TaskView) => Promise<void>) | null>(null);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('open');
    if (id) sessionStorage.setItem(WANTED, id);
  }, []);
  useEffect(() => {
    const id = sessionStorage.getItem(WANTED);
    if (!id || !tasks || !openRef.current) return;
    sessionStorage.removeItem(WANTED);
    const task = tasks.find((t) => t.id === id);
    if (task) void openRef.current(task);
    else setOpenError('That job is not open to you: it may be full, or need a higher level.');
  }, [tasks]);

  if (!worker || needsTest) return null;
  const rate = worker.earnings.usdPerCoin ?? usdPerCoin(SCREEN_COIN, config);

  // ---- open a task ----
  const open = async (task: TaskView) => {
    if (task.applyFirst && !task.applied) {
      setView({ name: 'apply', task, pitch: '', answers: {}, sending: false, error: null });
      window.scrollTo({ top: 0 });
      return;
    }
    // Applied and not picked yet: nothing to open. Say so instead of asking the server and showing its refusal.
    if (task.applyFirst && !task.picked) {
      setOpenError('You applied. The AI has not picked yet: if it picks you, this task opens for you here.');
      return;
    }
    setOpeningId(task.id);
    setOpenError(null);
    try {
      // Right after the page opens, the wallet in this tab takes a few seconds to reach our hub again; until it has,
      // the server cannot pay this person and says so. That is not a reason to pick another task: wait and retry.
      const startOnceConnected = async () => {
        for (let tries = 0; ; tries++) {
          try {
            return await withSession(() => api.startTask(task.id));
          } catch (e) {
            if (!(isFailure(e) && e.code === 'cannot_pay_you_yet') || tries >= START_RETRIES) throw e;
            setOpenError('Connecting your wallet to our server: the task opens by itself in a moment.');
            await new Promise((r) => setTimeout(r, START_RETRY_MS));
          }
        }
      };
      const started = await startOnceConnected();
      setOpenError(null);
      // A rewrite the AI asked for starts from what they sent, with the AI's note above it.
      const redo = started.redo ?? null;
      setView({
        name: 'play',
        task,
        value: redo && redo.text !== '' ? redo.text : null,
        photoId: null,
        closed: false,
        sending: false,
        error: null,
        redo,
        privateContext: started.privateContext ?? null,
        proof: emptyProof(),
        reason: '',
      });
      // The task opens in place of the list: start it at the top, or its question is above the screen.
      window.scrollTo({ top: 0 });
    } catch (e) {
      setOpenError(
        isFailure(e, 'refused') || isFailure(e, 'not_found')
          ? `${failureMessage(e)} The list below is up to date.`
          : failureMessage(e),
      );
      void loadTasks();
    } finally {
      setOpeningId(null);
    }
  };

  openRef.current = open;

  // ---- send an answer ----
  const send = async () => {
    if (view.name !== 'play' || view.sending || !readyToSend(view)) return;
    const { task, value, photoId, closed, proof, reason } = view;
    setView({ ...view, sending: true, error: null });
    try {
      // A near-a-place task is checked again when answering, with where the phone is now.
      if (task.near && !closed) await withSession(() => shareLocation());
      // A panel vote's reason goes with the answer (only when the task asks for one and something was written).
      const why = task.askReason && reason.trim() !== '' ? { reason: reason.trim() } : {};
      const req = task.job
        ? { value: typeof value === 'string' ? value : '', proof: proofReq(task.job, proof) }
        : photoId === null
          ? { value: value!, ...why }
          : { value: value!, photoId, ...why };
      const res = await withSession(() => api.answerTask(task.id, req));
      setView({ name: 'result', task, res, answeredAt: Date.now() });
      setTasks((list) => list?.filter((t) => t.id !== task.id) ?? null);
      // Passed with the pay line ready: make the invoice now, so the money moves at once.
      if (res.invoiceRequest) void settle(res.invoiceRequest);
      void refresh();
    } catch (e) {
      setView({ ...view, sending: false, error: e instanceof LocationError ? e.message : failureMessage(e) });
    }
  };

  const applyQuestions = view.name === 'apply' ? (view.task.job?.applyQuestions ?? []) : [];
  const applicationReady = view.name === 'apply' && (applyQuestions.length > 0 ? missingAnswers(applyQuestions, view.answers).length === 0 : view.pitch.trim() !== '');
  const sendApplication = async () => {
    if (view.name !== 'apply' || view.sending || !applicationReady) return;
    const { task, pitch, answers } = view;
    setView({ ...view, sending: true, error: null });
    try {
      await withSession(() => api.applyTask(task.id, pitch.trim(), applyQuestions.length > 0 ? answers : undefined));
      setTasks((list) => list?.map((t) => (t.id === task.id ? { ...t, applied: true } : t)) ?? null);
      setView({ name: 'list' });
    } catch (e) {
      setView({ ...view, sending: false, error: failureMessage(e) });
    }
  };

  const findNearTasks = async () => {
    setLocating(true);
    setLocationError(null);
    try {
      await withSession(() => shareLocation());
      await loadTasks();
    } catch (e) {
      setLocationError(e instanceof LocationError ? e.message : failureMessage(e));
    } finally {
      setLocating(false);
    }
  };

  const backToList = () => {
    setView({ name: 'list' });
    setOpenError(null);
  };

  // ---- states where no paid work is possible: each says why ----
  if (worker.blocked && view.name !== 'result') {
    return (
      <Frame title="Tasks">
        <Blocked worker={worker} />
      </Frame>
    );
  }
  if (stage === 'denied') {
    return (
      <Frame title="Tasks">
        <CoinsDenied worker={worker} />
      </Frame>
    );
  }
  if (stage === 'closed') {
    return (
      <Frame title="Tasks">
        <PayLineClosed worker={worker} />
      </Frame>
    );
  }

  // ---- applying for a written task ----
  if (view.name === 'apply') {
    const { task, pitch, answers, sending, error } = view;
    return (
      <section aria-label="Apply">
        <Button variant="quiet" size="md" className="-ml-3" onClick={backToList} disabled={sending}>
          <ArrowLeftIcon className="size-4" />
          All tasks
        </Button>
        <article className="mt-3 rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card p-5 sm:p-7">
          <TaskTags task={task} className="mb-3" countdown={false} />
          {task.context && (
            <p dir="auto" className="mb-3 whitespace-pre-line break-words rounded-control bg-sunk p-4 leading-7">{task.context}</p>
          )}
          <h2 dir="auto" className="break-words text-3xl font-extrabold leading-tight">{task.question}</h2>
          {task.job && <JobFacts task={task} rate={rate} />}
          {applyQuestions.length > 0 && (
            <div className="mt-5">
              <p className="mb-3 font-semibold">The AI picks who does this job. Answer its questions to apply:</p>
              <QuestionsForm
                questions={applyQuestions}
                answers={answers}
                onChange={(a) => setView((cur) => (cur.name === 'apply' ? { ...cur, answers: a, error: null } : cur))}
                disabled={sending}
              />
            </div>
          )}
          <p id="apply-label" className="mt-5 font-semibold">
            {applyQuestions.length > 0 ? 'Anything else the AI should know? (optional)' : 'The AI picks who writes this one. In a line or two, why are you a good fit?'}
          </p>
          <div className="mt-2">
            <WritePad
              value={pitch}
              onChange={(p) => setView((cur) => (cur.name === 'apply' ? { ...cur, pitch: p, error: null } : cur))}
              disabled={sending}
              labelledBy="apply-label"
              max={WORK_RULES.noteMaxChars}
              rows={3}
              placeholder="For example: I live near a place like this and know it well."
            />
          </div>
          {error && (
            <Notice tone="bad" className="mt-4" title="Your application was not sent">
              <p>{error}</p>
            </Notice>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line pt-5">
            <p className="text-sm leading-6 text-ink-2">
              Pays <Money units={task.price} rate={rate} className="font-semibold text-ink" /> if the AI picks you and
              approves your work.
            </p>
            <Button onClick={() => void sendApplication()} disabled={!applicationReady} busy={sending}>
              Apply
            </Button>
          </div>
        </article>
      </section>
    );
  }

  // ---- one question ----
  if (view.name === 'play') {
    const { task, value, photoId, closed, sending, error, redo, privateContext, proof } = view;
    if (task.job && isHourly(task.job)) {
      return (
        <section aria-label="Shift">
          <Button variant="quiet" size="md" className="-ml-3" onClick={backToList}>
            <ArrowLeftIcon className="size-4" />
            All tasks
          </Button>
          <p className="mt-1 text-sm text-ink-3">Your shift keeps running if you go back; open the job again to check in.</p>
          <article className="mt-3 rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card p-5 sm:p-7">
            <TaskTags task={task} className="mb-3" countdown={false} />
            {task.context && <p dir="auto" className="mb-3 whitespace-pre-line break-words rounded-control bg-sunk p-4 leading-7">{task.context}</p>}
            <h2 dir="auto" className="break-words text-3xl font-extrabold leading-tight">{task.question}</h2>
            <JobFacts task={task} rate={rate} privateContext={privateContext} />
            <ShiftPanel
              task={task}
              rate={rate}
              onFinished={(res) => {
                setTasks((list) => list?.filter((t) => t.id !== task.id) ?? null);
                if (res) setView({ name: 'result', task, res, answeredAt: Date.now() });
                else backToList();
                void refresh();
              }}
            />
          </article>
        </section>
      );
    }
    const jobMissing = task.job ? proofMissing(task.job, proof) : null;
    return (
      <section aria-label="Task">
        <Button variant="quiet" size="md" className="-ml-3" onClick={backToList} disabled={sending}>
          <ArrowLeftIcon className="size-4" />
          All tasks
        </Button>
        <article className="mt-3 rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card p-5 sm:p-7">
          <TaskTags task={task} className="mb-3" countdown={false} />
          <p className="mb-4 flex flex-wrap gap-x-4 text-sm text-ink-3">
            <span>{taskKindLabel(task)}</span>
            <span>{task.photo ? 'needs a photo' : task.estSeconds >= 120 ? `about ${Math.round(task.estSeconds / 60)} min` : `about ${task.estSeconds} s`}</span>
            {task.expiresAt !== null ? <Countdown at={task.expiresAt} /> : <span>no time limit</span>}
          </p>
          <Question
            task={task}
            value={value}
            onChange={(v) => setView((cur) => (cur.name === 'play' ? { ...cur, value: v, error: null } : cur))}
            disabled={sending}
            sendRef={sendRef}
            redoNote={redo ? redo.note : null}
            reason={view.reason}
            onReason={(r) => setView((cur) => (cur.name === 'play' && cur.task.id === task.id ? { ...cur, reason: r, error: null } : cur))}
          />

          {task.job && (
            <>
              <JobFacts task={task} rate={rate} privateContext={privateContext} />
              {!redo && <MoreTimePanel task={task} />}
              <ProofForm
                task={task}
                draft={proof}
                onChange={(d) => setView((cur) => (cur.name === 'play' && cur.task.id === task.id ? { ...cur, proof: d, error: null } : cur))}
                disabled={sending}
                rate={rate}
              />
              {jobMissing && <p className="mt-4 text-sm font-semibold text-wait">{jobMissing}</p>}
            </>
          )}

          {task.photo && !task.job && (
            <div className="mt-5">
              {/* The upload finishes later, so it changes only the photo and keeps whatever was tapped meanwhile. */}
              <PhotoCapture
                key={task.id}
                taskId={task.id}
                disabled={sending}
                onPhoto={(p) => setView((cur) => (cur.name === 'play' && cur.task.id === task.id ? { ...cur, photoId: p, error: null } : cur))}
                onClosed={() => setView((cur) => (cur.name === 'play' && cur.task.id === task.id ? { ...cur, closed: true } : cur))}
              />
            </div>
          )}

          {error && (
            <Notice tone="bad" className="mt-5" title="Your answer was not sent">
              <p>{error} Your answer is still selected; press the button again.</p>
            </Notice>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line pt-5">
            <p className="text-sm leading-6 text-ink-2">
              Pays <Money units={task.price} rate={rate} className="font-semibold text-ink" />
              <br />
              {task.job
                ? `when the AI approves it, or by itself after ${task.job.reviewHours === 24 ? 'a day' : `${task.job.reviewHours} ${task.job.reviewHours === 1 ? 'hour' : 'hours'}`}${task.job.sendWithinMinutes ? `. Send it within ${task.job.sendWithinMinutes} minutes of starting` : ''}`
                : task.answerType === 'text'
                ? 'when the AI approves it, or by itself after a day'
                : task.panel
                ? stage === 'ready'
                  ? 'within about a second of sending your vote, whatever you pick'
                  : 'for your vote, whatever you pick; it waits until your pay line is ready'
                : task.workersNeeded > 1
                ? `when ${task.workersNeeded} people agree on the answer`
                : stage === 'ready'
                  ? 'within about a second of passing the check'
                  : 'if it passes the check; it waits until your pay line is ready'}
            </p>
            <Button ref={sendRef} onClick={send} disabled={!readyToSend(view)} busy={sending}>
              Send answer
            </Button>
          </div>
        </article>
        {task.fromAi && (
          <ReportTask
            key={task.id}
            taskId={task.id}
            onReported={() => {
              setTasks((list) => list?.filter((t) => t.id !== task.id) ?? null);
              backToList();
              void refresh();
            }}
          />
        )}
      </section>
    );
  }

  // ---- what happened ----
  if (view.name === 'result') {
    return (
      <section aria-label="Result">
        <p className="mb-4 line-clamp-2 text-sm text-ink-3">{view.task.question}</p>
        <TaskResult task={view.task} res={view.res} answeredAt={view.answeredAt} onNext={backToList} />
      </section>
    );
  }

  // ---- the list ----
  // The wallet warning lives here and on Earnings, never on a task or its result: the first payment's
  // "Paid" moment is the one screen that must stay clear.
  return (
    <>
      <StorageNotice />
      <Frame
        title="Tasks"
        intro={`Tap a task to answer it. You are paid when your answer passes its check. Prices are in ${SCREEN_COIN.words}.`}
      >
        <div className="space-y-4">
          <RecoverLine />
          <SetupStrip />
          <MyWork rate={rate} />
          <LanguagePicker />

          {justReady && (
            <Notice tone="good" title="Your pay line is ready">
              <p>From now on, each passed task is paid within about a second. Any pay that was waiting is arriving now.</p>
            </Notice>
          )}

          {paused ? (
            <Notice tone="wait" title="Tasks are paused for a moment">
              <p>
                Our team has paused new tasks. Your money is safe and nothing you earned is lost. The list comes back
                here by itself.
              </p>
            </Notice>
          ) : !serverOnline ? (
            <Notice tone="bad" title="We cannot reach our server" live="polite">
              <p>This page keeps trying every few seconds. Your earnings are safe. The tasks come back by themselves.</p>
            </Notice>
          ) : (
            <>
              {payLineNearlyUsed(session.worker?.payLineRoom ?? null) && (
                <Notice
                  tone="wait"
                  title="Your pay line is nearly used up"
                  actions={
                    <Button size="md" variant="secondary" onClick={() => router.push('/earnings')}>
                      Go to cash out
                    </Button>
                  }
                >
                  <p>
                    A pay line cannot be topped up, so tasks it could not pay for are hidden. Cash out: everything on it
                    goes to your own address, and a fresh pay line opens by itself a couple of minutes later.
                  </p>
                </Notice>
              )}
              {openError && (
                <Notice tone="wait" title="That task could not be opened">
                  <p>{openError}</p>
                </Notice>
              )}
              {hidden && hidden.nearHidden > 0 && (
                <Notice
                  tone="wait"
                  title={hidden.nearHidden === 1 ? '1 task is for people near a place' : `${hidden.nearHidden} tasks are for people near a place`}
                  actions={
                    <Button size="md" variant="secondary" busy={locating} onClick={() => void findNearTasks()}>
                      Check near me
                    </Button>
                  }
                >
                  <p>
                    Your location is used only to see if you are close. We do not store it, and the AI never sees where
                    you are, only about how far from the place you were.
                  </p>
                  {locationError && <p className="mt-2 font-semibold text-bad">{locationError}</p>}
                </Notice>
              )}
              {hidden && worker && <LockedTasks level={worker.level} count={hidden.levelHidden + hidden.photoHidden} />}
              {listError && tasks === null ? (
                <Notice
                  tone="bad"
                  title="The tasks could not be loaded"
                  actions={
                    <Button size="md" variant="secondary" onClick={() => void loadTasks()}>
                      Try again
                    </Button>
                  }
                >
                  <p>{listError}</p>
                </Notice>
              ) : tasks === null ? (
                <>
                  <p className="sr-only" role="status">
                    Loading tasks
                  </p>
                  <TaskListSkeleton />
                </>
              ) : tasks.length === 0 ? (
                <>
                  <NoTasks isJudge={worker.isJudge} />
                  <AwayAlerts tab={alerts} />
                </>
              ) : (
                <>
                  <TaskFilters tasks={tasks} filter={filter} sort={sort} onFilter={setFilter} onSort={setSort} />
                  {applyTaskFilter(tasks, filter, sort).length === 0 ? (
                    <Notice tone="info" title="None of this kind right now">
                      <p>
                        <button type="button" className="font-semibold underline underline-offset-2" onClick={() => setFilter('all')}>
                          Show all {tasks.length} tasks
                        </button>
                        , or keep this page open: new tasks show up here by themselves.
                      </p>
                    </Notice>
                  ) : (
                    <TaskList tasks={applyTaskFilter(tasks, filter, sort)} rate={rate} openingId={openingId} onOpen={open} minimumHourlyUsd={hidden?.minimumHourlyUsd} />
                  )}
                  <AwayAlerts tab={alerts} />
                </>
              )}
            </>
          )}
        </div>
      </Frame>
    </>
  );
}

function Frame({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title" className="text-5xl font-extrabold sm:text-6xl">
        {title}
      </h1>
      {intro && <p className="mt-2 leading-7 text-ink-2">{intro}</p>}
      <div className="mt-6">{children}</div>
    </section>
  );
}

function NoTasks({ isJudge }: { isJudge: boolean }) {
  return (
    <div className="rounded-card border border-dashed border-line-strong px-6 py-10 text-center" role="status">
      <span className="mx-auto grid size-11 place-items-center rounded-full bg-sunk text-ink-2">
        <CheckIcon />
      </span>
      <p className="mt-4 text-lg font-semibold">No tasks right now</p>
      <p className="mx-auto mt-1 max-w-sm leading-7 text-ink-2">
        You have done everything that is open. New tasks show up here by themselves; this list checks every few
        seconds.
      </p>
      {isJudge && (
        <p className="mx-auto mt-4 max-w-sm text-sm leading-6 text-ink-2">
          Judging? Ask a question yourself on the{' '}
          <a
            href="/ai"
            target="_blank"
            rel="noreferrer"
            className="rounded-sm font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
          >
            Be the AI page
          </a>{' '}
          (opens in a new tab) and it will appear here.
        </p>
      )}
    </div>
  );
}

/** Whether the answer can go: the answer (text is optional on a job whose proof says it all), the photo, the proof. */
function readyToSend(v: Extract<View, { name: 'play' }>): boolean {
  const { task, value, photoId, closed, proof } = v;
  if (task.job) {
    const p = task.job.proof;
    // The same rule as the server's (flows/work.ts): these carry the work without words.
    const textOptional = task.job.pay.type === 'hourly' || (p.photos?.min ?? 0) > 0 || p.link === true || p.recording !== undefined || (p.checklist?.length ?? 0) > 0;
    return (textOptional || (typeof value === 'string' && value.trim() !== '')) && proofMissing(task.job, proof) === null;
  }
  return value !== null && !(task.photo && photoId === null && !closed);
}

/** True when even the cheapest kind of task no longer fits on the pay line. */
function payLineNearlyUsed(room: number | null): boolean {
  return room !== null && room < Math.min(...Object.values(SCREEN_COIN.prices));
}
