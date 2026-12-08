'use client';
// Every worker screen sits behind this. Until the wallet is running and the person is signed in,
// it shows the start-up as a short list of real steps, each with the reason for the wait.
// If something needs the person (wrong browser, a second tab), it says exactly what to do.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSession, type Blocker, type BootStep } from '@/lib/session';
import { seconds } from '@/lib/format';
import { Button } from './ui/button';
import { CheckIcon, Spinner } from './ui/icons';
import { Notice } from './ui/notice';
import { BusyBar, useElapsed } from './ui/progress';

export function Gate({ children }: { children: ReactNode }) {
  const session = useSession();
  const { walletState } = session;

  // The wallet can also stop after a good start (another tab takes over). Same answer: say so.
  const blocker: Blocker | null =
    session.blocker ??
    (walletState.status === 'unsupported'
      ? { kind: 'unsupported' }
      : walletState.status === 'second_tab'
        ? { kind: 'second_tab' }
        : walletState.status === 'error'
          ? { kind: 'wallet_error', detail: walletState.error }
          : null);

  if (blocker) return <BlockerView blocker={blocker} />;
  if (session.step !== 'ready' || !session.worker) return <StartProgress />;
  return <>{children}</>;
}

// ---- the start-up list ----
const ORDER: BootStep[] = ['server', 'wallet', 'signin', 'ready'];

function StartProgress() {
  const { step, serverOnline, paused, walletState, lowMemoryAsk } = useSession();
  const at = ORDER.indexOf(step);

  // When the current step began, to show how long the person has been waiting.
  // Waiting for "Start anyway" on a low-memory phone is not wallet time: the clock starts again after the tap.
  const phase = lowMemoryAsk ? 'ask' : step;
  const since = useRef<{ phase: string; at: number }>({ phase, at: Date.now() });
  if (since.current.phase !== phase) since.current = { phase, at: Date.now() };
  const elapsed = useElapsed(since.current.at);

  const steps: { key: BootStep; title: string; why: string; done: string }[] = [
    {
      key: 'server',
      title: 'Reaching our server',
      why: 'It hands out tasks and checks answers.',
      done: 'Reached.',
    },
    {
      key: 'wallet',
      title: 'Creating your wallet in this browser',
      why: 'Your pay lands here. It lives only in this browser: nothing to install, and nobody else holds its keys. The first start is the slowest.',
      done:
        walletState.startMs !== null
          ? `Running. Started in ${seconds(walletState.startMs)}.`
          : 'Running.',
    },
    {
      key: 'signin',
      title: 'Signing you in',
      why: 'Your wallet signs you in by itself. No email, no password.',
      done: 'Signed in.',
    },
  ];

  return (
    <section aria-labelledby="start-title">
      <h1 id="start-title" className="font-display text-3xl font-bold tracking-tight sm:text-4xl">
        Getting you set up
      </h1>
      <p className="mt-2 text-ink-2">Three short steps. You do not need to do anything.</p>

      <ol className="mt-8 space-y-3">
        {steps.map((s, i) => {
          const state = i < at ? 'done' : i === at ? 'active' : 'todo';
          return (
            <li
              key={s.key}
              aria-current={state === 'active' ? 'step' : undefined}
              className={`rounded-card border p-4 sm:p-5 ${
                state === 'active' ? 'border-line-strong bg-card' : 'border-line'
              } ${state === 'todo' ? 'opacity-60' : ''}`}
            >
              <div className="flex items-start gap-3">
                <span
                  className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold ${
                    state === 'done' ? 'bg-money text-on-money' : 'border border-line-strong text-ink-2'
                  }`}
                  aria-hidden="true"
                >
                  {state === 'done' ? <CheckIcon className="size-3.5" /> : state === 'active' ? <Spinner className="size-3.5" /> : i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold leading-6">{s.title}</p>
                  <p className="mt-0.5 text-sm leading-6 text-ink-2">{state === 'done' ? s.done : s.why}</p>
                  {state === 'active' && (
                    <div className="mt-3 flex items-center gap-3">
                      <BusyBar label={s.title} />
                      <span className="shrink-0 font-mono text-xs tabular-nums text-ink-3">{Math.floor(elapsed)} s</span>
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      <div className="mt-6 space-y-3" aria-live="polite">
        {!serverOnline && (
          <Notice tone="bad" title="We cannot reach our server" live="polite">
            <p>
              It may be restarting, or your internet may be down. This page keeps trying every few seconds and
              carries on by itself. You do not need to reload.
            </p>
          </Notice>
        )}
        {serverOnline && paused && (
          <Notice tone="wait" title="Blitz is paused for a moment">
            <p>Our team has paused the app. This page will carry on by itself when it is back.</p>
          </Notice>
        )}
        {step === 'wallet' && <LowMemoryNotice />}
        {serverOnline && !paused && step === 'wallet' && !lowMemoryAsk && elapsed > 25 && (
          <Notice tone="wait" title="The wallet is taking longer than usual">
            <p>
              A slow connection can do this the first time. If nothing changes in a minute, reload the page: it
              picks up where it left off.
            </p>
          </Notice>
        )}
      </div>
    </section>
  );
}

/**
 * Phones with 1 GB of memory or less may freeze running the wallet. The wallet waits here until the person
 * chooses to start it (session.tsx asks before starting; the choice is remembered in this browser).
 */
function LowMemoryNotice() {
  const { lowMemoryAsk, startAnyway } = useSession();
  if (!lowMemoryAsk) return null;
  return (
    <Notice
      tone="wait"
      title="This phone has little memory"
      actions={
        <Button size="md" onClick={startAnyway}>
          Start anyway
        </Button>
      }
    >
      <p>
        The wallet may start slowly, freeze or stop on this phone. Closing other apps and tabs first helps. A phone
        with more memory, or a computer, works better.
      </p>
    </Notice>
  );
}

// ---- things only the person can fix ----
function BlockerView({ blocker }: { blocker: Blocker }) {
  const { restart } = useSession();
  const reload = () => window.location.reload();

  if (blocker.kind === 'unsupported') return <UnsupportedView />;

  if (blocker.kind === 'second_tab') {
    return (
      <section aria-labelledby="blocker-title">
        <h1 id="blocker-title" className="font-display text-3xl font-bold tracking-tight">
          Blitz is already open in another tab
        </h1>
        <p className="mt-3 text-ink-2">
          Your wallet can only run in one tab at a time, so your money is never in two places. Go back to the
          other tab, or close it and try again here.
        </p>
        <div className="mt-6">
          <Button onClick={reload}>I closed the other tab. Try again</Button>
        </div>
      </section>
    );
  }

  if (blocker.kind === 'wallet_error') {
    return (
      <section aria-labelledby="blocker-title">
        <h1 id="blocker-title" className="font-display text-3xl font-bold tracking-tight">
          Your wallet could not start
        </h1>
        <p className="mt-3 text-ink-2">
          Nothing is lost: the wallet and any money on it are still saved in this browser. Reloading the page
          usually fixes it.
        </p>
        {blocker.detail && (
          <Notice tone="bad" className="mt-6" title="What the wallet said" live="polite">
            <p>{blocker.detail}</p>
          </Notice>
        )}
        <div className="mt-6">
          <Button onClick={reload}>Reload the page</Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="blocker-title">
      <h1 id="blocker-title" className="font-display text-3xl font-bold tracking-tight">
        We could not sign you in
      </h1>
      <Notice tone="bad" className="mt-6" title="What our server said">
        <p>{blocker.detail}</p>
      </Notice>
      <div className="mt-6 flex flex-wrap gap-3">
        <Button onClick={() => restart()}>Try again</Button>
        {blocker.hadJudgeCode && (
          <Button variant="secondary" onClick={() => restart({ dropJudgeCode: true })}>
            Continue without the judge code
          </Button>
        )}
      </div>
    </section>
  );
}

/** Why this browser cannot run the wallet, in plain words, and what to do instead. */
function UnsupportedView() {
  const { walletState } = useSession();
  const why = walletState.unsupportedWhy ?? 'missing_feature';
  const [device, setDevice] = useState<'iphone' | 'android' | 'computer'>('computer');
  useEffect(() => setDevice(deviceKind()), []);

  const reason =
    why === 'not_secure'
      ? 'This page was opened over a plain (not secure) link. The wallet only runs on a secure link, one that starts with https.'
      : why === 'not_isolated'
        ? 'This page did not get the safety settings the wallet needs. If you opened it from inside another app (a chat or social app), open it in Chrome itself. If it still does not work, it is our mistake, not yours.'
        : device === 'iphone'
          ? 'We have not yet got the wallet working on iPhone and iPad.'
          : 'This browser is too old, or it turns off what the wallet needs. Apps that open links inside themselves often do this.';
  const instead =
    device === 'iphone'
      ? 'Open this link in Chrome on an Android phone or on a computer'
      : device === 'android'
        ? 'Open this link in an up-to-date Chrome on this phone'
        : 'Open this link in an up-to-date Chrome or Edge';

  return (
    <section aria-labelledby="blocker-title">
      <h1 id="blocker-title" className="font-display text-3xl font-bold tracking-tight">
        This browser cannot run your wallet
      </h1>
      <p className="mt-3 text-ink-2">Blitz pays you into a wallet that runs inside the page. {reason}</p>
      <Notice className="mt-6" title={instead}>
        <CopyLink />
      </Notice>
    </section>
  );
}

/** A rough guess from the browser's own description, used only to pick helpful words. */
function deviceKind(): 'iphone' | 'android' | 'computer' {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iphone';
  if (/Android/i.test(ua)) return 'android';
  return 'computer';
}

function CopyLink() {
  const [copied, setCopied] = useState(false);
  const [href, setHref] = useState('');
  useEffect(() => setHref(`${window.location.origin}/start`), []);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(href);
      setCopied(true);
    } catch {
      /* clipboard blocked: the link is on screen and can be selected by hand */
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      <code className="min-w-0 flex-1 select-all break-all rounded-control bg-sunk px-3 py-2 font-mono text-sm text-ink">
        {href}
      </code>
      <Button variant="secondary" size="md" onClick={copy}>
        {copied ? 'Copied' : 'Copy link'}
      </Button>
    </div>
  );
}
