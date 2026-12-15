'use client';
// Above the task list: narrow it down by kind, sort it by pay, and be told when a new task comes in while this page
// is open in another tab. The list itself always comes from the server; these only choose what to show of it.
//
// Alerts only work while this page is open (in any tab): the wallet that is paid lives in this page, so a task
// taken with the page closed could not be paid anyway. On an iPhone, Safari shows them only for a site added to
// the home screen (NOT VERIFIED on a real iPhone).

import { useEffect, useRef, useState } from 'react';
import type { TaskView } from '@/lib/contract';

export type TaskFilter = 'all' | 'quick' | 'written' | 'vote' | 'photo' | 'near' | 'hourly';
export type TaskSort = 'new' | 'pay';

const FILTERS: { id: TaskFilter; label: string; match(t: TaskView): boolean }[] = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'quick', label: 'Quick answers', match: (t) => t.answerType !== 'text' && !t.photo && !t.panel },
  { id: 'vote', label: 'Votes', match: (t) => t.panel },
  { id: 'written', label: 'Writing and jobs', match: (t) => t.answerType === 'text' && t.job?.pay.type !== 'hourly' },
  { id: 'hourly', label: 'Paid by the hour', match: (t) => t.job?.pay.type === 'hourly' },
  { id: 'photo', label: 'Photos', match: (t) => t.photo },
  { id: 'near', label: 'Near me', match: (t) => t.near !== null },
];

const FILTER_SLOT = 'blitz.task-filter';
const SORT_SLOT = 'blitz.task-sort';
const ALERT_SLOT = 'blitz.task-alerts';

const read = <T extends string>(slot: string, allowed: readonly T[], fallback: T): T => {
  try {
    const v = localStorage.getItem(slot);
    return v !== null && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
};
const write = (slot: string, v: string) => {
  try {
    localStorage.setItem(slot, v);
  } catch {
    // private mode: the choice lasts for this visit only
  }
};

/** The person's filter and sort, kept in this browser. */
export function useTaskFilter() {
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [sort, setSort] = useState<TaskSort>('new');
  useEffect(() => {
    setFilter(read(FILTER_SLOT, FILTERS.map((f) => f.id), 'all'));
    setSort(read(SORT_SLOT, ['new', 'pay'] as const, 'new'));
  }, []);
  return {
    filter,
    sort,
    setFilter: (f: TaskFilter) => {
      setFilter(f);
      write(FILTER_SLOT, f);
    },
    setSort: (s: TaskSort) => {
      setSort(s);
      write(SORT_SLOT, s);
    },
  };
}

/** Does a task belong to this kind? */
export const matcherOf = (filter: TaskFilter): ((t: TaskView) => boolean) => (FILTERS.find((x) => x.id === filter) ?? FILTERS[0]!).match;

/** What the list shows: the tasks of this kind, in the server's order (newest first) or highest pay first. */
export function applyTaskFilter(tasks: TaskView[], filter: TaskFilter, sort: TaskSort): TaskView[] {
  const shown = tasks.filter(matcherOf(filter));
  return sort === 'pay' ? [...shown].sort((a, b) => b.price - a.price) : shown;
}

export function TaskFilters({ tasks, filter, sort, onFilter, onSort }: { tasks: TaskView[]; filter: TaskFilter; sort: TaskSort; onFilter(f: TaskFilter): void; onSort(s: TaskSort): void }) {
  // Only kinds there are tasks of, so no chip leads to an empty list (plus the one chosen, so it can be undone).
  const chips = FILTERS.filter((f) => f.id === 'all' || f.id === filter || tasks.some(f.match));
  if (chips.length <= 2 && filter === 'all' && tasks.length < 6) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
        {chips.map((f) => {
          const n = tasks.filter(f.match).length;
          const on = f.id === filter;
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={on}
              onClick={() => onFilter(f.id)}
              className={`min-h-11 rounded-full border-2 px-3.5 text-sm font-semibold ${on ? 'border-ink bg-ink text-card' : 'border-line-strong bg-card text-ink hover:border-ink'}`}
            >
              {f.label}
              <span className={`ml-1.5 tabular-nums ${on ? 'text-card/70' : 'text-ink-3'}`}>{n}</span>
            </button>
          );
        })}
      </div>
      <label className="ml-auto flex items-center gap-2 text-sm font-semibold text-ink-2">
        Order
        <select
          value={sort}
          onChange={(e) => onSort(e.target.value === 'pay' ? 'pay' : 'new')}
          className="min-h-11 rounded-control border-2 border-line-strong bg-card px-2 text-sm text-ink"
        >
          <option value="new">Newest first</option>
          <option value="pay">Highest pay first</option>
        </select>
      </label>
    </div>
  );
}

/**
 * Tells the person about new tasks while this page is in another tab: a notification (if they allowed it) and the
 * count in the tab's title. Tasks already listed when they arrived are not "new".
 */
export function useNewTaskAlerts(tasks: TaskView[] | null, matches: (t: TaskView) => boolean) {
  const [on, setOn] = useState(false);
  const [supported, setSupported] = useState(false);
  const seen = useRef<Set<string> | null>(null);
  const unseen = useRef(0);
  const baseTitle = useRef<string | null>(null);

  useEffect(() => {
    const ok = typeof window !== 'undefined' && 'Notification' in window;
    setSupported(ok);
    setOn(ok && Notification.permission === 'granted' && read(ALERT_SLOT, ['on', 'off'] as const, 'off') === 'on');
  }, []);

  // Back on the page: the count in the title is cleared.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      unseen.current = 0;
      if (baseTitle.current !== null) document.title = baseTitle.current;
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);

  useEffect(() => {
    if (tasks === null) return;
    if (seen.current === null) {
      seen.current = new Set(tasks.map((t) => t.id));
      return;
    }
    const fresh = tasks.filter((t) => !seen.current!.has(t.id));
    for (const t of tasks) seen.current.add(t.id);
    const wanted = fresh.filter(matches);
    if (wanted.length === 0 || document.visibilityState === 'visible') return;
    baseTitle.current ??= document.title;
    unseen.current += wanted.length;
    document.title = `(${unseen.current}) ${baseTitle.current}`;
    if (!on || Notification.permission !== 'granted') return;
    try {
      const first = wanted[0]!;
      const n = new Notification(wanted.length === 1 ? 'A new task on Blitz' : `${wanted.length} new tasks on Blitz`, {
        body: `${first.question.slice(0, 120)}${first.question.length > 120 ? '…' : ''}`,
        tag: 'blitz-new-task',
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // a notification is a help, never a reason to fail
    }
  }, [tasks, matches, on]);

  const toggle = async () => {
    if (!supported) return;
    if (on) {
      setOn(false);
      write(ALERT_SLOT, 'off');
      return;
    }
    const p = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    const yes = p === 'granted';
    setOn(yes);
    write(ALERT_SLOT, yes ? 'on' : 'off');
  };
  const denied = supported && typeof Notification !== 'undefined' && Notification.permission === 'denied';
  return { on, supported, denied, toggle };
}
