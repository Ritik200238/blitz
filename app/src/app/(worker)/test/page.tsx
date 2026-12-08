'use client';
// The test task: 3 questions with known answers, tap-only, no timer.
// Pass -> we explain what happens next (starting coins, then the pay line) and open the tasks.
// Fail -> how many tries are left, then new questions. Out of tries -> a kind, clear end.

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Gate } from '@/components/gate';
import { Question } from '@/components/question';
import { SetupStrip, setupStage } from '@/components/setup-strip';
import { CoinsDenied } from '@/components/work-states';
import { Button, ButtonLink } from '@/components/ui/button';
import { CheckIcon } from '@/components/ui/icons';
import { Notice } from '@/components/ui/notice';
import { api, failureMessage, isFailure } from '@/lib/api';
import { useArrivalFocus } from '@/lib/arrival-focus';
import {
  TEST_MAX_ATTEMPTS,
  TEST_PASS_CORRECT,
  TEST_QUESTIONS,
  type AnswerValue,
  type TestGetRes,
  type TestPostRes,
} from '@/lib/contract';
import { useSession } from '@/lib/session';

type Phase =
  | { name: 'intro' }
  | { name: 'loading' }
  | { name: 'asking'; test: TestGetRes; index: number; answers: (AnswerValue | null)[]; sending: boolean; error: string | null }
  | { name: 'result'; res: TestPostRes }
  | { name: 'error'; message: string };

export default function TestPage() {
  return (
    <Gate>
      <TestFlow />
    </Gate>
  );
}

function TestFlow() {
  const { worker, withSession, adoptWorker, refresh } = useSession();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ name: 'intro' });
  const sendRef = useRef<HTMLButtonElement>(null);
  const startRef = useArrivalFocus();

  // Each new screen of this page (intro, questions, result) is read from its top.
  // Braces matter: newer Chrome's scrollTo returns a promise, and React would try to call it as a clean-up.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [phase.name]);

  // Someone who already passed has no business here, unless they are looking at their result.
  const alreadyPassed = worker?.testState === 'passed' && phase.name !== 'result';
  useEffect(() => {
    if (alreadyPassed) router.replace('/tasks');
  }, [alreadyPassed, router]);

  const load = useCallback(async () => {
    setPhase({ name: 'loading' });
    try {
      const test = await withSession(() => api.getTest());
      setPhase({ name: 'asking', test, index: 0, answers: test.questions.map(() => null), sending: false, error: null });
    } catch (e) {
      // The server says the test is over for this wallet: get the fresh state and show that instead.
      if (isFailure(e, 'refused')) await refresh();
      setPhase({ name: 'error', message: failureMessage(e) });
    }
  }, [withSession, refresh]);

  if (!worker || alreadyPassed) return null;

  if (phase.name === 'result') return <Result res={phase.res} onRetry={load} />;

  const outOfTries = worker.testState === 'failed' || worker.testAttemptsLeft <= 0;
  if (outOfTries) return <OutOfTries />;

  if (phase.name === 'intro' || phase.name === 'loading') {
    const secondTry = worker.testAttemptsLeft < TEST_MAX_ATTEMPTS;
    return (
      <section aria-labelledby="test-title">
        <p className="text-sm font-semibold text-ink-3">Step 1 of 2, before paid tasks</p>
        <h1 id="test-title" className="mt-1 text-3xl font-black tracking-tight sm:text-4xl">
          {secondTry ? 'One more try at the short test' : 'A short test first'}
        </h1>
        <p className="mt-3 text-lg leading-8 text-ink-2">
          {TEST_QUESTIONS} quick questions. Tap your answer; there is nothing to type and no time limit.
        </p>

        <dl className="mt-6 divide-y divide-line rounded-card border border-line bg-card text-sm">
          <Fact term="To pass">
            All {TEST_PASS_CORRECT} right.{' '}
            {worker.testAttemptsLeft === 1
              ? 'This is your last try.'
              : `You have ${worker.testAttemptsLeft} tries; a second try gets new questions.`}
          </Fact>
          <Fact term="Why">It keeps bots out, so the pay goes to real people.</Fact>
          <Fact term="Pay">The test itself is not paid. The tasks after it are.</Fact>
          {worker.isJudge ? (
            <Fact term="Meanwhile">
              You came with a judge link, so we are already sending your starting coins and opening your pay line
              while you take the test.
            </Fact>
          ) : (
            <Fact term="After you pass">
              We send your wallet its starting coins and open your pay line. That usually takes 1 to 4 minutes,
              and you can do tasks while it happens.
            </Fact>
          )}
        </dl>

        <div className="mt-8">
          <Button ref={startRef} onClick={load} busy={phase.name === 'loading'}>
            Start the test
          </Button>
        </div>
      </section>
    );
  }

  if (phase.name === 'error') {
    return (
      <Notice
        tone="bad"
        title="The test could not be loaded"
        actions={
          <Button size="md" onClick={load}>
            Try again
          </Button>
        }
      >
        <p>{phase.message}</p>
      </Notice>
    );
  }

  // ---- asking ----
  const { test, index, answers, sending, error } = phase;
  const total = test.questions.length;
  const task = test.questions[index];
  const value = answers[index];
  const last = index === total - 1;

  const choose = (v: AnswerValue | null) =>
    setPhase({ ...phase, answers: answers.map((a, i) => (i === index ? v : a)), error: null });

  const next = async () => {
    if (value === null || sending) return;
    if (!last) {
      setPhase({ ...phase, index: index + 1 });
      return;
    }
    setPhase({ ...phase, sending: true, error: null });
    try {
      const res = await withSession(() =>
        api.postTest({
          answers: test.questions.map((q, i) => ({ taskId: q.id, value: answers[i] as AnswerValue })),
        }),
      );
      adoptWorker(res.worker);
      setPhase({ name: 'result', res });
      void refresh();
    } catch (e) {
      setPhase({ ...phase, sending: false, error: failureMessage(e) });
    }
  };

  return (
    <section aria-labelledby="test-progress">
      <div className="flex items-center justify-between gap-4">
        <p id="test-progress" className="text-sm font-semibold text-ink-2" aria-live="polite">
          Question {index + 1} of {total}
        </p>
        <p className="text-sm text-ink-3">
          Try {test.attempt} of {TEST_MAX_ATTEMPTS}, not paid
        </p>
      </div>
      <div className="mt-2 flex gap-1.5" aria-hidden="true">
        {test.questions.map((q, i) => (
          <span key={q.id} className={`h-1.5 flex-1 rounded-full ${i <= index ? 'bg-brand' : 'bg-sunk'}`} />
        ))}
      </div>

      <article className="mt-6 rounded-card border border-line bg-card p-5 sm:p-7">
        <Question task={task} value={value} onChange={choose} disabled={sending} sendRef={sendRef} />

        {error && (
          <Notice tone="bad" className="mt-5" title="Your answers were not sent">
            <p>{error} Your answers are still selected; press the button again.</p>
          </Notice>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
          {index > 0 ? (
            <Button variant="quiet" size="md" disabled={sending} onClick={() => setPhase({ ...phase, index: index - 1 })}>
              Back
            </Button>
          ) : (
            <span />
          )}
          <Button ref={sendRef} onClick={next} disabled={value === null} busy={sending}>
            {last ? 'Finish the test' : 'Next question'}
          </Button>
        </div>
      </article>
    </section>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[9rem_1fr] sm:gap-4 sm:px-5">
      <dt className="font-semibold">{term}</dt>
      <dd className="leading-6 text-ink-2">{children}</dd>
    </div>
  );
}

function Result({ res, onRetry }: { res: TestPostRes; onRetry(): void }) {
  const { worker } = useSession();
  const router = useRouter();
  const onwardRef = useArrivalFocus();
  const score = `${res.correct} of ${res.total} right`;

  if (res.passed) {
    const denied = worker ? setupStage(worker) === 'denied' : false;
    return (
      <section aria-labelledby="result-title" className="anim-rise">
        <p className="flex items-center gap-2 text-sm font-semibold text-money">
          <span className="grid size-6 place-items-center rounded-full bg-money text-on-money">
            <CheckIcon className="size-3.5" />
          </span>
          {score}
        </p>
        <div role="status">
          <h1 id="result-title" className="mt-2 text-3xl font-black tracking-tight sm:text-4xl">
            You passed. Paid tasks are open.
          </h1>
        </div>

        {denied && worker ? (
          <div className="mt-6">
            <CoinsDenied worker={worker} />
          </div>
        ) : (
          <>
            <p className="mt-3 text-lg leading-8 text-ink-2">
              While you start on tasks, we set up your pay in the background. Here is exactly what is happening:
            </p>
            <div className="mt-6">
              <SetupStrip />
            </div>
            <div className="mt-8">
              {/* A button, not a link, so it can take focus on arrival: Enter carries a keyboard user onward. */}
              <Button ref={onwardRef} onClick={() => router.push('/tasks')}>
                Go to the tasks
              </Button>
            </div>
          </>
        )}
      </section>
    );
  }

  if (res.attemptsLeft > 0) {
    return (
      <section aria-labelledby="result-title" className="anim-rise">
        <p className="text-sm font-semibold text-ink-3">{score}</p>
        <div role="status">
          <h1 id="result-title" className="mt-1 text-3xl font-black tracking-tight sm:text-4xl">
            Not quite. You can try again.
          </h1>
        </div>
        <p className="mt-3 text-lg leading-8 text-ink-2">
          The test needs all {res.total} right. You have{' '}
          <strong className="font-semibold text-ink">
            {res.attemptsLeft} {res.attemptsLeft === 1 ? 'try' : 'tries'} left
          </strong>
          , with new questions. Take your time: there is no clock.
        </p>
        <div className="mt-8">
          <Button ref={onwardRef} onClick={onRetry}>
            Try again with new questions
          </Button>
        </div>
      </section>
    );
  }

  return <OutOfTries score={score} />;
}

function OutOfTries({ score }: { score?: string }) {
  return (
    <section aria-labelledby="result-title" className="anim-rise">
      {score && <p className="text-sm font-semibold text-ink-3">{score}</p>}
      <div role="status">
        <h1 id="result-title" className="mt-1 text-3xl font-black tracking-tight sm:text-4xl">
          Thank you for trying
        </h1>
      </div>
      <div className="mt-3 space-y-3 text-lg leading-8 text-ink-2">
        <p>
          The test needs all {TEST_QUESTIONS} answers right, and both tries are used. So this wallet cannot take
          paid tasks.
        </p>
        <p>
          You have not lost anything. No coins were sent to this wallet, so there is nothing to cash out and
          nothing owed.
        </p>
      </div>
      <div className="mt-8">
        <ButtonLink href="/" variant="secondary">
          Back to the first page
        </ButtonLink>
      </div>
    </section>
  );
}
