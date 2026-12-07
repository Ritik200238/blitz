'use client';
// The open tasks: what is asked, how you answer, about how long it takes, and what it pays.
// The price is on every row, so nobody starts work without knowing the pay.

import type { TaskView } from '@/lib/contract';
import { ANSWER_TYPE_LABEL, coins, demoUsd } from '@/lib/format';
import { ArrowRightIcon, Spinner } from './ui/icons';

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
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 break-words font-semibold leading-6">{task.question}</span>
                {/* Many tasks ask the same question about different text; the text is what tells them apart. */}
                {task.context && (
                  <span className="mt-0.5 line-clamp-1 break-words leading-6 text-ink-2">{task.context}</span>
                )}
                <span className="mt-1 flex flex-wrap gap-x-2 text-sm text-ink-3">
                  <span>{ANSWER_TYPE_LABEL[task.answerType]}</span>
                  <span aria-hidden="true">·</span>
                  <span>about {task.estSeconds} s</span>
                  {task.workersNeeded > 1 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>paid when {task.workersNeeded} people agree</span>
                    </>
                  )}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block font-semibold">
                  <span className="font-mono text-lg tabular-nums">{coins(task.price)}</span>{' '}
                  <span className="text-sm">coins</span>
                </span>
                {rate !== null && (
                  <span className="block text-xs text-ink-3">
                    ≈ <span className="font-mono tabular-nums">{demoUsd(task.price, rate)}</span> demo
                  </span>
                )}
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
