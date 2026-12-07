'use client';
// A moment in time, in the reader's own time zone. The server does not know that zone, so the first
// paint shows UTC and the browser swaps in local time right after (no mismatch, no flash of nothing).

import { useEffect, useState } from 'react';

const utc = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'UTC',
});

export function LocalTime({ ms, style = 'full' }: { ms: number; style?: 'full' | 'short' }) {
  const [local, setLocal] = useState<string | null>(null);
  useEffect(() => {
    const fmt =
      style === 'short'
        ? new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
        : new Intl.DateTimeFormat(undefined, {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          });
    setLocal(fmt.format(new Date(ms)));
  }, [ms, style]);
  return <time dateTime={new Date(ms).toISOString()}>{local ?? `${utc.format(new Date(ms))} UTC`}</time>;
}
