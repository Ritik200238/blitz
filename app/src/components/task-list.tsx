'use client';
// The open tasks: what is asked, how you answer, about how long it takes, and what it pays.
// The price is on every row, so nobody starts work without knowing the pay.

import type { TaskView } from '@/lib/contract';
import { ANSWER_TYPE_LABEL, SCREEN_COIN, usd, usdOf } from '@/lib/format';
import { Money } from './ui/money';
import { Spinner } from './ui/icons';
import { TaskTags } from './task-tags';
import { JobTag } from './job-parts';

interface TaskListProps {
  tasks: TaskView[];
  rate: number | null;
  /** The task being opened (its row shows a spinner; the others wait). */
  openingId: string | null;
  onOpen(task: TaskView): void;
  /** The hourly pay we aim for, in US dollars; shown above the list. */
  minimumHourlyUsd?: number;
}

export function TaskList({ tasks, rate, openingId, onOpen, minimumHourlyUsd }: TaskListProps) {
  // Test points are not money: the hourly figure is what the usual time would earn at our dollar prices.
  const atDollarPrices = SCREEN_COIN.usdPerCoin === null && SCREEN_COIN.id !== 'ckb';
  return (
    <>
    {minimumHourlyUsd !== undefined && tasks.some((t) => t.hourlyUsd !== null) && (
      <p className="mb-3 text-sm leading-6 text-ink-2">
        You see the pay and the usual time before you start. We aim for at least {usd(minimumHourlyUsd)} an hour
        {atDollarPrices ? '; the hourly figures are at our dollar prices, test points are not money.' : '.'}
      </p>
    )}
    <ul className="divide-y-2 divide-line overflow-hidden rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card">
      {tasks.map((task) => {
        const opening = openingId === task.id;
        return (
          <li key={task.id}>
            <button
              type="button"
              onClick={() => onOpen(task)}
              disabled={openingId !== null}
              aria-busy={opening || undefined}
              className="group flex w-full items-center gap-4 px-4 py-4 text-left transition-colors duration-100 ease-out hover:bg-sunk/60 disabled:pointer-events-none sm:px-5"
            >
              {/* On a phone the pay sits under the question, so a long amount never squeezes the question. */}
              <span className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
                <span className="min-w-0 flex-1">
                  <TaskTags task={task} className="mb-1.5" />
                  {task.job && <span className="mb-1.5 block"><JobTag job={task.job} /></span>}
                  <span dir="auto" className="line-clamp-2 break-words text-lg font-bold leading-6">{task.question}</span>
                  {/* Many tasks ask the same question about different text; the text is what tells them apart. */}
                  {task.context && (
                    <span dir="auto" className="mt-0.5 line-clamp-1 break-words leading-6 text-ink-2">{task.context}</span>
                  )}
                  <span className="mt-1 flex flex-wrap gap-x-4 text-sm text-ink-3">
                    <span>{task.purpose === 'signoff' ? 'Approve or not' : ANSWER_TYPE_LABEL[task.answerType]}</span>
                    <span>{task.photo ? 'needs a photo' : task.estSeconds >= 120 ? `about ${Math.round(task.estSeconds / 60)} min` : `about ${task.estSeconds} s`}</span>
                    {task.applyFirst && <span className="font-semibold text-ink-2">{task.picked ? 'picked: you can write it' : task.applied ? 'applied: waiting for the AI' : 'apply first'}</span>}
                    {/* The pay per hour, before anyone starts: nobody should find out afterwards. */}
                    {task.hourlyUsd !== null && <span>about {usd(task.hourlyUsd)} an hour</span>}
                    {task.panel ? (
                      <span>every vote paid</span>
                    ) : (
                      task.workersNeeded > 1 && task.answerType !== 'text' && <span>paid when {task.workersNeeded} people agree</span>
                    )}
                  </span>
                </span>
                <span className="flex shrink-0 items-baseline gap-2 sm:block sm:text-right">
                  <Money units={task.price} rate={null} unit="short" className="block text-xl font-black text-brand" />
                  {task.job?.pay.type === 'hourly' && <span className="block text-xs font-semibold text-ink-2">an hour</span>}
                  {rate !== null && SCREEN_COIN.usdPerCoin !== 1 && (
                    <span className="block text-xs text-ink-3">
                      ≈ <span className="tabular-nums">{usdOf(task.price, rate)}</span>
                    </span>
                  )}
                </span>
              </span>
              <span className="shrink-0 text-ink-3 transition-transform duration-100 ease-out group-hover:translate-x-0.5 group-hover:text-ink">
                {opening && <Spinner className="size-5" />}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
    </>
  );
}

/** Same shape as the real rows, so nothing jumps when the tasks arrive. */
export function TaskListSkeleton() {
  return (
    <div className="divide-y-2 divide-line overflow-hidden rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-4 px-4 py-4 sm:px-5">
          <div className="flex-1 space-y-2">
            <div className="h-4 w-4/5 rounded bg-sunk" />
            <div className="h-3 w-2/5 rounded bg-sunk" />
          </div>
          <div className="h-8 w-16 rounded bg-sunk" />
        </div>
      ))}
    </div>
  );
}
