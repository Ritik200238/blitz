'use client';
// What happened to an answer, said right away. Five endings:
//   passed + paid     -> the Paid moment, with the measured time
//   passed + waiting  -> pay is queued until the pay line is ready
//   pending           -> waiting for other workers to agree
//   failed            -> why, kindly, and no pay
//   screened_out      -> the task closed while they were on it: a small fee for their time, then as above
// One button on every ending: the next task.

import { SCREEN_COIN, usdPerCoin } from '@/lib/format';
import { useEffect, useRef } from 'react';
import { type AnswerRes, type PaymentView, type TaskView } from '@/lib/contract';
import { useSession } from '@/lib/session';
import { PaidMoment } from './paid-moment';
import { Button } from './ui/button';
import { Money } from './ui/money';
import { Notice } from './ui/notice';
import { BusyBar, useElapsed } from './ui/progress';

interface TaskResultProps {
  task: TaskView;
  res: AnswerRes;
  /** When the answer came back (ms), to show how long a payment has been on its way. */
  answeredAt: number;
  onNext(): void;
}

export function TaskResult({ task, res, answeredAt, onNext }: TaskResultProps) {
  const { payments, worker, config, payProblem, claim, release } = useSession();
  const rate = worker?.earnings.usdPerCoin ?? usdPerCoin(SCREEN_COIN, config);
  const paymentId = res.invoiceRequest?.paymentId ?? null;

  // This screen tells the person about this payment itself, so the toast must not repeat it.
  useEffect(() => {
    claim(task.id);
    if (paymentId) claim(paymentId);
    return () => {
      release(task.id);
      if (paymentId) release(paymentId);
    };
  }, [task.id, paymentId, claim, release]);

  const payment: PaymentView | undefined =
    (paymentId ? payments.find((p) => p.id === paymentId) : undefined) ?? payments.find((p) => p.taskId === task.id);

  const nextRef = useRef<HTMLButtonElement>(null);
  useEffect(() => nextRef.current?.focus({ preventScroll: true }), []);

  const next = (
    <div className="mt-6">
      <Button ref={nextRef} onClick={onNext}>
        Next task
      </Button>
    </div>
  );

  if (res.check === 'failed') {
    return (
      <div className="anim-rise">
        <Notice tone="bad" title="Not paid: this answer did not pass the check" live="polite">
          <p>{res.reason ?? 'It did not match what the check expected.'}</p>
          {/* Only said while it is true: the miss that crosses the limit does close the tasks. */}
          {!worker?.blocked && <p>It happens to everyone now and then; one miss does not close your tasks.</p>}
        </Notice>
        {next}
      </div>
    );
  }

  const screenedOut =
    res.check === 'screened_out' ? (
      <Notice tone="info" title="This task closed while you were on it" live="polite">
        <p>{res.reason}</p>
      </Notice>
    ) : null;

  if (payment?.state === 'paid') {
    return (
      <div>
        {screenedOut && <div className="mb-4">{screenedOut}</div>}
        <PaidMoment payment={payment} rate={rate} />
        {next}
      </div>
    );
  }

  if (res.check === 'pending' && task.answerType === 'text') {
    return (
      <div className="anim-rise">
        <Notice tone="wait" title="Sent. The AI is reading it.">
          <p>
            When it approves your work you are paid <Money units={task.price} rate={rate} className="font-semibold text-ink" /> that
            second. It may ask you once to change something, with a note. If it does nothing, your work is approved by
            itself after a day.
          </p>
          <p>You do not need to wait here. See how it stands under “Your written work” on the tasks page.</p>
        </Notice>
        {next}
      </div>
    );
  }

  if (res.check === 'pending') {
    return (
      <div className="anim-rise">
        <Notice tone="wait" title="Answer saved. Waiting for other workers.">
          <p>
            This question is checked by agreement: {task.workersNeeded} people answer it and the majority wins. If
            your answer is with the majority, you are paid{' '}
            <Money units={task.price} rate={rate} className="font-semibold text-ink" /> the moment they agree.
          </p>
          <p>You do not need to wait here. We will tell you when it is paid.</p>
        </Notice>
        {next}
      </div>
    );
  }

  if (payment?.state === 'failed') {
    return (
      <div className="anim-rise">
        <Notice tone="bad" title="Your answer passed, but the payment did not go through" live="polite">
          <p>
            <Money units={payment.amount} rate={rate} className="font-semibold text-ink" /> did not reach your
            wallet. This is a problem on our side. The failed payment is listed on your earnings page so it is not
            forgotten.
          </p>
        </Notice>
        {next}
      </div>
    );
  }

  // What is owed: the task's price, or the screen-out fee.
  const owed = payment?.amount ?? (res.check === 'screened_out' ? SCREEN_COIN.screenOutFee : task.price);

  if (res.queued || payment?.state === 'awaiting_channel') {
    return (
      <div className="anim-rise">
        {screenedOut && <div className="mb-4">{screenedOut}</div>}
        <Notice tone="good" title={res.check === 'screened_out' ? 'Your fee is waiting for your pay line.' : 'Passed. Your pay is waiting for your pay line.'}>
          <p>
            <Money units={owed} rate={rate} className="font-semibold text-ink" /> is set aside for you. It
            arrives the moment your pay line is ready; you do not need to do anything.
          </p>
          {worker && worker.queuedPayments > 1 && (
            <p>
              That makes {worker.queuedPayments} paid tasks waiting (
              <Money units={worker.queuedAmount} rate={rate} />
              ).
            </p>
          )}
        </Notice>
        {next}
      </div>
    );
  }

  return (
    <div className="anim-rise">
      {screenedOut && <div className="mb-4">{screenedOut}</div>}
      <Paying amount={owed} rate={rate} since={answeredAt} problem={payProblem} />
      {next}
    </div>
  );
}

/** Passed, money on its way. Normally on screen for well under a second. */
function Paying({ amount, rate, since, problem }: { amount: number; rate: number | null; since: number; problem: string | null }) {
  const elapsed = useElapsed(since);
  const slow = elapsed > 6;
  return (
    <Notice tone={slow ? 'wait' : 'good'} title={slow ? 'Passed. The payment is taking longer than usual.' : 'Passed. Paying you now.'}>
      <p>
        <Money units={amount} rate={rate} className="font-semibold text-ink" /> is on its way to your wallet.{' '}
        {slow ? 'You can carry on; it will arrive by itself and we will tell you when it does.' : 'This usually takes under a second.'}
      </p>
      {slow && problem && <p>{problem}</p>}
      <BusyBar label="Paying you" />
    </Notice>
  );
}
