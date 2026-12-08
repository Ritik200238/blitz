'use client';
// What good work opens next (trust levels): how many better-paid tasks are waiting and what it takes.

import { TRUST_LEVELS, type LevelView } from '@/lib/contract';

const nameOf = (level: number) => TRUST_LEVELS.find((l) => l.level === level)!.name;

export function LockedTasks({ level, count }: { level: LevelView; count: number }) {
  const next = level.next;
  if (count === 0 || !next) return null;
  return (
    <div className="rounded-card border-2 border-money-soft bg-card p-4">
      <p className="font-bold leading-6">
        {count} better-paid {count === 1 ? 'task is' : 'tasks are'} locked
      </p>
      <p className="mt-1 text-sm leading-6 text-ink-2">
        {next.needPassed > 0 ? (
          <>
            {next.needPassed} more good {next.needPassed === 1 ? 'answer' : 'answers'} and you reach{' '}
            <strong className="font-semibold text-ink">{nameOf(next.level)}</strong>, with at least {next.minPercent}% of
            your answers good.
          </>
        ) : (
          <>
            <strong className="font-semibold text-ink">{nameOf(next.level)}</strong> needs at least {next.minPercent}% of your
            answers good. You are at {level.percent}%.
          </>
        )}
      </p>
    </div>
  );
}
