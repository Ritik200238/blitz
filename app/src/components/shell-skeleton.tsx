// What a worker screen shows for the moment before its code has loaded: the same frame, empty.
// Never a blank page. No wallet code is imported here, so this is safe to render on the server.

import { BoltMark } from './ui/icons';

export function ShellSkeleton() {
  return (
    <div className="min-h-dvh">
      <header className="border-b border-line">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-3 px-4 sm:px-6">
          <span className="flex items-center gap-1.5 font-display text-lg font-bold tracking-tight">
            <BoltMark className="size-5 text-money" />
            Blitz
          </span>
          <span className="ml-auto h-8 w-40 rounded-control bg-sunk" />
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-10 sm:px-6" aria-busy="true">
        <p className="sr-only" role="status">
          Loading Blitz
        </p>
        <div className="h-8 w-56 rounded-control bg-sunk" />
        <div className="mt-6 h-40 rounded-card bg-sunk" />
      </main>
    </div>
  );
}
