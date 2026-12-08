'use client';
// Always on screen for a worker: where the money is, whether we are connected, and that the
// safety watcher is on. Rule one of our screens: never leave the person guessing about their money.

import { SCREEN_COIN, usdPerCoin } from '@/lib/format';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSession, type StatusTone } from '@/lib/session';
import { coinsLabel } from '@/lib/format';
import { BoltMark, ShieldIcon } from './ui/icons';
import { Money } from './ui/money';

const DOT: Record<StatusTone, string> = {
  ok: 'bg-money',
  busy: 'bg-wait anim-breathe',
  warn: 'bg-wait',
  bad: 'bg-bad',
};

export function MoneyBar({ testWallet }: { testWallet: boolean }) {
  const { worker, config, status, walletState } = useSession();
  const pathname = usePathname();
  const rate = worker?.earnings.usdPerCoin ?? usdPerCoin(SCREEN_COIN, config);
  const canWork = worker?.testState === 'passed';
  const walletRunning = walletState.status === 'running';
  // The watcher is reached through the wallet. A wallet that is not running and not starting (other
  // tab, unsupported browser, error) has no watcher either: say "off", not "starting".
  const watcherWord = walletRunning ? 'on' : walletState.status === 'idle' || walletState.status === 'starting' ? 'starting' : 'off';

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-paper/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2 sm:px-6 md:h-16 md:flex-nowrap md:py-0">
        <Link href="/" className="flex items-center gap-1.5 rounded-control font-display text-lg font-bold tracking-tight">
          <BoltMark className="size-5 text-money" />
          Blitz
        </Link>

        {/* Earned: first row on a phone, far right on a computer. */}
        <Link
          href={canWork ? '/earnings' : '/start'}
          className="order-2 ml-auto rounded-control px-2 py-1 text-right hover:bg-sunk md:order-last md:ml-0"
          aria-label={
            worker
              ? `Earned: ${coinsLabel(worker.earnings.total)}. Open earnings.`
              : 'Earned: loading'
          }
        >
          <span className="block text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-3">
            Earned · practice money
          </span>
          {worker ? (
            // Re-keyed on change so the new total flashes green once: money just arrived.
            <span key={worker.earnings.total} className="anim-flash block rounded-sm text-sm font-semibold">
              <Money units={worker.earnings.total} rate={rate} unit="short" />
              {worker.queuedPayments > 0 && (
                <span className="font-normal text-wait">
                  {' '}
                  · <Money units={worker.queuedAmount} rate={null} unit="short" className="font-normal" /> waiting
                </span>
              )}
            </span>
          ) : (
            <span className="block text-sm font-semibold text-ink-3">…</span>
          )}
        </Link>

        <nav aria-label="Worker pages" className="order-3 flex items-center gap-1 text-sm font-medium md:order-none">
          {canWork &&
            [
              { href: '/tasks', label: 'Tasks' },
              { href: '/earnings', label: 'Earnings' },
            ].map((item) => {
              const here = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={here ? 'page' : undefined}
                  className={`rounded-control px-3 py-2 ${
                    here ? 'bg-sunk text-ink' : 'text-ink-2 hover:bg-sunk hover:text-ink'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
        </nav>

        <div className="order-4 ml-auto flex items-center gap-x-4 text-xs text-ink-2 md:order-none">
          {testWallet && (
            <span className="rounded-full border border-wait/40 bg-wait-soft px-2 py-0.5 font-semibold text-wait">
              Test wallet
            </span>
          )}
          <span className="flex items-center gap-1.5" role="status" aria-live="polite">
            <span className={`size-2 rounded-full ${DOT[status.tone]}`} aria-hidden="true" />
            {status.text}
          </span>
          <span
            className="flex items-center gap-1"
            title="The safety watcher guards the money on your pay line while this page is closed. We run it, on a separate machine from the one that pays you."
          >
            <ShieldIcon className={`size-4 ${walletRunning ? 'text-money' : 'text-ink-3'}`} />
            <span className="max-sm:hidden">Safety watcher {watcherWord}</span>
            <span className="sm:hidden">Watcher {watcherWord}</span>
          </span>
        </div>
      </div>
    </header>
  );
}
