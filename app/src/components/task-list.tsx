'use client';
// The open tasks: what is asked, how you answer, about how long it takes, and what it pays.
// The price is on every row, so nobody starts work without knowing the pay.

import type { TaskView } from '@/lib/contract';
import { ANSWER_TYPE_LABEL, SCREEN_COIN, usdOf } from '@/lib/format';
import { Money } from './ui/money';
import { ArrowRightIcon, Spinner } from './ui/icons';
import { TaskTags } from './task-tags';

interface TaskListProps {
  tasks: TaskView[];
  rate: number | null;
  /** The task being opened (its row shows a spinner; the others wait). */
  openingId: string | null;
  onOpen(task: TaskView): void;
}

export function TaskList({ tasks, rate, openingId, onOpen }: TaskListProps) {
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-card">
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
                  <span className="line-clamp-2 break-words font-semibold leading-6">{task.question}</span>
                  {/* Many tasks ask the same question about different text; the text is what tells them apart. */}
                  {task.context && (
                    <span className="mt-0.5 line-clamp-1 break-words leading-6 text-ink-2">{task.context}</span>
                  )}
                  <span className="mt-1 flex flex-wrap gap-x-2 text-sm text-ink-3">
                    <span>{task.purpose === 'signoff' ? 'Approve or not' : ANSWER_TYPE_LABEL[task.answerType]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{task.photo ? 'needs a photo' : `about ${task.estSeconds} s`}</span>
                    {task.workersNeeded > 1 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>paid when {task.workersNeeded} people agree</span>
                      </>
                    )}
                  </span>
                </span>
                <span className="flex shrink-0 items-baseline gap-2 sm:block sm:text-right">
                  <Money units={task.price} rate={null} unit="short" className="block text-lg font-semibold" />
                  {rate !== null && SCREEN_COIN.usdPerCoin !== 1 && (
                    <span className="block text-xs text-ink-3">
                      ≈ <span className="font-mono tabular-nums">{usdOf(task.price, rate)}</span>
                    </span>
                  )}
                </span>
              </span>
              <span className="shrink-0 text-ink-3 transition-transform duration-100 ease-out group-hover:translate-x-0.5 group-hover:text-ink">
                {opening ? <Spinner className="size-5" /> : <ArrowRightIcon />}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Same shape as the real rows, so nothing jumps when the tasks arrive. */
export function TaskListSkeleton() {
  return (
    <div className="divide-y divide-line overflow-hidden rounded-card border border-line bg-card" aria-hidden="true">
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
