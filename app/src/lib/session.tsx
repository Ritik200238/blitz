'use client';
// The glue between the worker's wallet (in this page) and our server.
// Every worker screen reads from here; none of them talks to the wallet's money functions directly
// (cash out is the one exception, on the earnings screen).
//
// What it does, in order:
//   1. load the server's settings          (retries for ever: a worker must never see a blank page)
//   2. start the wallet in this browser
//   3. sign in with the wallet's own key   (no password, no email)
//   4. sync every 2 s while the page is open: tell the server we are online and what the pay line
//      looks like, and answer every "please make an invoice" request exactly once.

import { readRef } from '@/components/visit-beacon';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useWallet } from '@/wallet/react';
import type { WalletInfo, WalletState } from '@/wallet/types';
import {
  ApiFailure,
  JUDGE_CODE_KEY,
  api,
  clearToken,
  failureMessage,
  isFailure,
  loadToken,
  readJudgeCode,
  saveToken,
} from './api';
import type { ConfigRes, InvoiceReq, InvoiceRequest, PaymentView, SyncRes, WorkerView } from './contract';

/** Where the start-up is. Shown as a progress list with a reason for each wait. */
export type BootStep = 'server' | 'wallet' | 'signin' | 'ready';

/** Things that stop the start-up and need the person to do something. */
export type Blocker =
  | { kind: 'unsupported' }
  | { kind: 'second_tab' }
  | { kind: 'wallet_error'; detail: string | null }
  | { kind: 'signin_refused'; detail: string; hadJudgeCode: boolean };

export type StatusTone = 'ok' | 'busy' | 'warn' | 'bad';

/** Fires each time one or more payments turn "paid" while the page is open. */
export interface PaidSignal {
  seq: number;
  payments: PaymentView[];
}

export interface SessionValue {
  step: BootStep;
  blocker: Blocker | null;
  config: ConfigRes | null;
  worker: WorkerView | null;
  /** Newest first. The server's recent list, plus anything this page just learned. */
  payments: PaymentView[];
  paused: boolean;
  /** False while our server cannot be reached. The loop keeps trying. */
  serverOnline: boolean;
  walletState: WalletState;
  /** One plain sentence about the connection, for the money bar. */
  status: { tone: StatusTone; text: string };
  lastPaid: PaidSignal | null;
  /** Set when the wallet could not prepare a payment; cleared when one goes through. */
  payProblem: string | null;

  /** Run a server call; if the session has expired, sign in again and retry once. */
  withSession<T>(fn: () => Promise<T>): Promise<T>;
  /** Make the invoice for one passed answer and hand it to the server. Never twice for one payment. */
  settle(req: InvoiceRequest): Promise<PaymentView | null>;
  /** Sync now, and keep syncing fast for a few seconds (used right after an answer). */
  refresh(): Promise<void>;
  /** Take a fresher worker from a server reply (the test result carries one). */
  adoptWorker(worker: WorkerView): void;
  /** A screen showing a payment itself claims it, so the "Paid" toast does not say it twice. */
  claim(key: string): void;
  release(key: string): void;
  isClaimed(payment: PaymentView): boolean;
  /** Start again after a refused sign-in. */
  restart(options?: { dropJudgeCode?: boolean }): void;
  /** True while a low-memory phone waits for the person to agree before the wallet starts. */
  lowMemoryAsk: boolean;
  /** The person chose to start the wallet anyway on a low-memory phone (remembered in this browser). */
  startAnyway(): void;
}

const LOW_MEMORY_OK_KEY = 'blitz.lowMemoryOk';
/** Chrome's navigator.deviceMemory rounds down, so under 2 means 1 GB or less. */
function lowMemoryDevice(): boolean {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (!(typeof memory === 'number' && memory < 2)) return false;
  try {
    return window.localStorage.getItem(LOW_MEMORY_OK_KEY) !== '1';
  } catch {
    return true;
  }
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}

const SYNC_MS = 2_000;
const FAST_SYNC_MS = 400; // right after an answer, so "Paid" shows when it happens, not 2 s later
const FAST_FOR_MS = 6_000;
/** After an invoice is accepted, a repeat request for the same payment within this window is a
 *  race with a sync that was already on its way, not a real request. Later than this, the server
 *  really wants a new one (the old invoice expired unpaid). */
const SAME_PAYMENT_QUIET_MS = 60_000;
/** After our wallet hands over an invoice, money may be on its way for about this long (an AI pays when it gets it). */
const MONEY_GUARD_MS = 60_000;
/** A payment shown as 'paying' guards the page only if it is this recent. */
const PAYING_GUARD_MS = 5 * 60_000;

/** Is this page on screen? Our server starts no payment to a page that is not (engine accounts/presence.ts). */
const onScreen = (): boolean => typeof document === 'undefined' || document.visibilityState === 'visible';
const INVOICE_RETRY_MS = 4_000;

type Made = Omit<InvoiceReq, 'paymentId'>;
interface InvoiceJob {
  state: 'running' | 'done' | 'failed';
  at: number;
  promise: Promise<PaymentView | null>;
  /** The invoice we already made. Re-sent as is if only the upload failed. */
  made: Made | null;
}

function blockerFromWallet(state: WalletState, thrown: unknown): Blocker {
  if (state.status === 'unsupported') return { kind: 'unsupported' };
  if (state.status === 'second_tab') return { kind: 'second_tab' };
  const thrownText = thrown instanceof Error && thrown.message ? thrown.message : null;
  return { kind: 'wallet_error', detail: state.error ?? thrownText };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const { wallet, state: walletState } = useWallet();

  const [step, setStep] = useState<BootStep>('server');
  const [blocker, setBlocker] = useState<Blocker | null>(null);
  const [config, setConfig] = useState<ConfigRes | null>(null);
  const [worker, setWorker] = useState<WorkerView | null>(null);
  const [payments, setPayments] = useState<PaymentView[]>([]);
  const [paused, setPaused] = useState(false);
  const [serverOnline, setServerOnline] = useState(true);
  const [lastPaid, setLastPaid] = useState<PaidSignal | null>(null);
  const [payProblem, setPayProblem] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const [guardUntil, setGuardUntil] = useState(0);

  // Things the loop needs but that must not restart it when they change.
  const infoRef = useRef<WalletInfo | null>(null);
  const signInFlight = useRef<Promise<WorkerView> | null>(null);
  const syncFlight = useRef<Promise<void> | null>(null);
  const settledBacklog = useRef<Set<string>>(new Set());
  const invoiceJobs = useRef<Map<string, InvoiceJob>>(new Map());
  const invoiceChain = useRef<Promise<unknown>>(Promise.resolve());
  const paidSeen = useRef<Set<string> | null>(null); // null until the first list arrives (the baseline)
  const paidSeq = useRef(0);
  const claims = useRef<Set<string>>(new Set());
  const fastUntil = useRef(0);
  const wake = useRef<(() => void) | null>(null);
  const [lowMemoryAsk, setLowMemoryAsk] = useState(false);
  const agreed = useRef<(() => void) | null>(null);
  const startAnyway = useCallback(() => {
    try {
      window.localStorage.setItem(LOW_MEMORY_OK_KEY, '1');
    } catch {
      // not kept: asked again next time
    }
    setLowMemoryAsk(false);
    agreed.current?.();
    agreed.current = null;
  }, []);

  // ---- sign in (one at a time, shared by start-up and by "session expired") ----
  const signIn = useCallback(
    (info: WalletInfo, force: boolean): Promise<WorkerView> => {
      if (signInFlight.current) return signInFlight.current;
      const flight = (async () => {
        if (!force && loadToken(info.pubkey)) {
          try {
            return await api.me();
          } catch (e) {
            // Expired, or the server no longer knows this worker: fall through and register again.
            if (!isFailure(e, 'auth') && !isFailure(e, 'not_found')) throw e;
          }
        }
        clearToken(); // also drops a token that belongs to another wallet
        const { nonce } = await api.challenge(info.pubkey);
        const signature = await wallet.signLogin(nonce);
        const res = await api.register({
          pubkey: info.pubkey,
          address: info.address,
          lockScript: info.lockScript,
          nonce,
          signature,
          judgeCode: readJudgeCode(),
          ref: readRef(),
        });
        saveToken(res.token, info.pubkey);
        return res.worker;
      })().finally(() => {
        signInFlight.current = null;
      });
      signInFlight.current = flight;
      return flight;
    },
    [wallet],
  );

  // ---- payments: keep the list fresh and notice the moment one is paid ----
  const notePayments = useCallback((incoming: PaymentView[], replace: boolean) => {
    if (paidSeen.current === null) {
      // First list after opening the page: these were paid before; no "Paid" moment for old news.
      paidSeen.current = new Set(incoming.filter((p) => p.state === 'paid').map((p) => p.id));
    } else {
      const fresh = incoming.filter((p) => p.state === 'paid' && !paidSeen.current!.has(p.id));
      if (fresh.length > 0) {
        fresh.forEach((p) => paidSeen.current!.add(p.id));
        setLastPaid({ seq: ++paidSeq.current, payments: fresh });
        setPayProblem(null);
      }
    }
    setPayments((prev) => {
      if (replace) return incoming;
      const byId = new Map(prev.map((p) => [p.id, p]));
      incoming.forEach((p) => byId.set(p.id, p));
      return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
    });
  }, []);

  const kick = useCallback(() => {
    fastUntil.current = Date.now() + FAST_FOR_MS;
    wake.current?.();
  }, []);

  // ---- one invoice per passed answer ----
  const settle = useCallback(
    (req: InvoiceRequest): Promise<PaymentView | null> => {
      const now = Date.now();
      const existing = invoiceJobs.current.get(req.paymentId);
      if (existing) {
        if (existing.state === 'running') return existing.promise;
        if (existing.state === 'done' && now - existing.at < SAME_PAYMENT_QUIET_MS) return existing.promise;
        if (existing.state === 'failed' && now - existing.at < INVOICE_RETRY_MS) return existing.promise;
      }
      const job: InvoiceJob = {
        state: 'running',
        at: now,
        // Only reuse an invoice whose upload failed. After a "done", the server is asking for a new one.
        made: existing?.state === 'failed' ? existing.made : null,
        promise: Promise.resolve(null),
      };
      // One at a time: when queued pay lands, a dozen requests can arrive together and the wallet
      // should not be asked for a dozen invoices at once.
      const work = invoiceChain.current.then(async (): Promise<PaymentView | null> => {
        try {
          job.made ??= await wallet.makePaidAnswer(req);
        } catch {
          job.state = 'failed';
          job.at = Date.now();
          setPayProblem('Your wallet could not get this payment ready. It will try again by itself.');
          return null;
        }
        try {
          const res = await api.postInvoice({ paymentId: req.paymentId, ...job.made, visible: onScreen() });
          job.state = 'done';
          job.at = Date.now();
          if (res.payment.state !== 'paid' && res.payment.state !== 'failed') setGuardUntil(Date.now() + MONEY_GUARD_MS);
          notePayments([res.payment], false);
          setPayProblem(null);
          kick();
          return res.payment;
        } catch (e) {
          if (e instanceof ApiFailure && e.status === 409) {
            // The server already has an invoice for this payment. Nothing more to do.
            job.state = 'done';
            job.at = Date.now();
            kick();
            return null;
          }
          job.state = 'failed';
          job.at = Date.now();
          if (isFailure(e, 'unreachable')) setServerOnline(false);
          else setPayProblem('We could not hand this payment to our server. It will try again by itself.');
          return null;
        }
      });
      job.promise = work;
      invoiceChain.current = work;
      invoiceJobs.current.set(req.paymentId, job);
      return work;
    },
    [wallet, notePayments, kick],
  );

  const applySync = useCallback(
    (res: SyncRes) => {
      setServerOnline(true);
      setPaused(res.paused);
      setWorker(res.worker);
      notePayments(res.recentPayments, true);
      res.invoiceRequests.forEach((req) => void settle(req));
    },
    [notePayments, settle],
  );

  // ---- one sync ----
  const syncOnce = useCallback((): Promise<void> => {
    if (syncFlight.current) return syncFlight.current;
    const flight = (async () => {
      const info = infoRef.current;
      if (!info) return;
      const ws = wallet.getState();
      try {
        (await wallet.takeSettled()).forEach((hash) => settledBacklog.current.add(hash));
      } catch {
        /* the wallet is busy; the next sync asks again */
      }
      // Hashes stay in the backlog until a sync carrying them succeeds, so none is lost to a bad network.
      const sending = [...settledBacklog.current];
      try {
        const res = await api.sync({
          hubConnected: ws.hubConnected,
          utcOffsetMin: -new Date().getTimezoneOffset(),
          payLine: {
            state: ws.payLine.state,
            local: ws.payLine.local,
            remote: ws.payLine.remote,
            outpoint: ws.payLine.outpoint,
          },
          settled: sending,
          visible: onScreen(),
        });
        sending.forEach((hash) => settledBacklog.current.delete(hash));
        applySync(res);
      } catch (e) {
        if (isFailure(e, 'auth')) {
          // Session expired: sign in again with the wallet. The person does nothing.
          try {
            setWorker(await signIn(info, true));
            setServerOnline(true);
          } catch (again) {
            if (isFailure(again, 'unreachable') || isFailure(again, 'server')) setServerOnline(false);
          }
        } else if (isFailure(e, 'paused')) {
          setServerOnline(true);
          setPaused(true);
        } else if (isFailure(e, 'unreachable') || isFailure(e, 'server')) {
          setServerOnline(false);
        }
        // A plain "no" (4xx) changes nothing here; the next sync asks again.
      }
    })().finally(() => {
      syncFlight.current = null;
    });
    syncFlight.current = flight;
    return flight;
  }, [wallet, applySync, signIn]);

  const refresh = useCallback(async () => {
    kick();
    await syncFlight.current; // let a sync that started before the action finish, then ask afresh
    await syncOnce();
  }, [kick, syncOnce]);

  // ---- while money is on its way: keep the screen on, and ask before the page is closed ----
  // Fiber closes a pay line by force when the wallet stops answering in the middle of a payment for 30 s, and the
  // money then takes hours to come back. A payment itself takes about a second; these only cover that moment.
  // guardUntil is 0 when no guard runs; the timer below sets it back to 0 when it runs out.
  // A payment stuck in 'paying' for long (a hub that never answers) must not keep asking forever: recent ones only.
  const moneyMoving = payments.some((p) => p.state === 'paying' && p.createdAt > Date.now() - PAYING_GUARD_MS) || guardUntil > 0;
  useEffect(() => {
    if (guardUntil === 0) return;
    const timer = setTimeout(() => setGuardUntil((g) => (g <= Date.now() ? 0 : g)), Math.max(0, guardUntil - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [guardUntil]);
  useEffect(() => {
    if (!moneyMoving) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const grab = async () => {
      if (lock || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
      try {
        const l = await navigator.wakeLock.request('screen');
        if (done) {
          void l.release().catch(() => undefined);
          return;
        }
        lock = l;
        // The browser lets go of it when the page is hidden; take it again when the page is back.
        l.addEventListener('release', () => {
          if (lock === l) lock = null;
        });
      } catch {
        // Not allowed here (battery saver, an old browser): the payment still works, only less guarded.
      }
    };
    const onShow = () => {
      if (document.visibilityState === 'visible') void grab();
    };
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = ''; // older browsers need this to ask
    };
    void grab();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('beforeunload', onLeave);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('beforeunload', onLeave);
      void lock?.release().catch(() => undefined);
    };
  }, [moneyMoving]);

  // Tell our server at once when the page leaves the screen (so no payment starts into a page about to freeze), and
  // when it is back (so pay that waited starts now).
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible') kick();
      else void syncOnce();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [kick, syncOnce]);

  // ---- start-up, then the loop ----
  useEffect(() => {
    let alive = true;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          timers.delete(timer);
          wake.current = null;
          resolve();
        }, ms);
        timers.add(timer);
        wake.current = () => {
          clearTimeout(timer);
          timers.delete(timer);
          wake.current = null;
          resolve();
        };
      });
    const backoff = (attempt: number) => Math.min(8_000, 1_500 * (attempt + 1));

    void (async () => {
      setBlocker(null);
      setStep('server');
      let cfg: ConfigRes | null = null;
      for (let attempt = 0; alive && !cfg; attempt++) {
        try {
          cfg = await api.config();
        } catch {
          setServerOnline(false);
          await sleep(backoff(attempt));
        }
      }
      if (!alive || !cfg) return;
      setServerOnline(true);
      setConfig(cfg);
      setPaused(cfg.paused);

      setStep('wallet');
      // A phone with 1 GB of memory or less may freeze running the wallet: say so first, start only if they agree.
      if (lowMemoryDevice()) {
        setLowMemoryAsk(true);
        await new Promise<void>((resolve) => {
          agreed.current = resolve;
        });
        if (!alive) return;
      }
      let info: WalletInfo;
      try {
        info = await wallet.start({
          hubPubkey: cfg.hubPubkey,
          hubWsAddr: cfg.hubWsAddr,
          watchDoorUrl: cfg.watchDoorUrl,
        });
      } catch (e) {
        if (alive) setBlocker(blockerFromWallet(wallet.getState(), e));
        return;
      }
      if (!alive) return;
      infoRef.current = info;

      setStep('signin');
      let signedIn: WorkerView | null = null;
      let authFails = 0;
      for (let attempt = 0; alive && !signedIn; attempt++) {
        try {
          signedIn = await signIn(info, false);
        } catch (e) {
          if (!alive) return;
          if (isFailure(e, 'paused')) {
            setServerOnline(true);
            setPaused(true);
            await sleep(backoff(attempt));
          } else if (isFailure(e, 'unreachable') || isFailure(e, 'server')) {
            setServerOnline(false);
            await sleep(backoff(attempt));
          } else if (isFailure(e, 'auth') && ++authFails < 3) {
            // A sign-in can time out once (a slow wallet start); a fresh try gets a fresh one-time code.
            await sleep(backoff(attempt));
          } else {
            // The server said no (or the wallet could not sign). Retrying alone will not fix it.
            const detail =
              e instanceof ApiFailure
                ? failureMessage(e)
                : 'Your wallet could not sign you in. Reload the page to try again.';
            setBlocker({ kind: 'signin_refused', detail, hadJudgeCode: readJudgeCode() !== undefined });
            return;
          }
        }
      }
      if (!alive || !signedIn) return;
      setServerOnline(true);
      setWorker(signedIn);
      setStep('ready');

      while (alive) {
        await syncOnce();
        if (!alive) break;
        await sleep(Date.now() < fastUntil.current ? FAST_SYNC_MS : SYNC_MS);
      }
    })();

    return () => {
      alive = false;
      timers.forEach(clearTimeout);
      timers.clear();
      wake.current = null;
    };
  }, [wallet, signIn, syncOnce, run]);

  const withSession = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      try {
        const result = await fn();
        setServerOnline(true);
        return result;
      } catch (e) {
        if (isFailure(e, 'auth') && infoRef.current) {
          setWorker(await signIn(infoRef.current, true));
          return fn();
        }
        if (isFailure(e, 'unreachable')) setServerOnline(false);
        if (isFailure(e, 'paused')) setPaused(true);
        throw e;
      }
    },
    [signIn],
  );

  const restart = useCallback((options?: { dropJudgeCode?: boolean }) => {
    if (options?.dropJudgeCode) {
      try {
        window.localStorage.removeItem(JUDGE_CODE_KEY);
      } catch {
        /* storage blocked: nothing saved, nothing to drop */
      }
    }
    setRun((n) => n + 1);
  }, []);

  const claim = useCallback((key: string) => void claims.current.add(key), []);
  const release = useCallback((key: string) => void claims.current.delete(key), []);
  const isClaimed = useCallback(
    (p: PaymentView) => claims.current.has(p.id) || claims.current.has(p.taskId),
    [],
  );

  const status = useMemo<SessionValue['status']>(() => {
    if (!serverOnline) return { tone: 'bad', text: 'Cannot reach our server. Trying again.' };
    if (paused) return { tone: 'warn', text: 'Paused by our team' };
    if (walletState.status === 'starting' || walletState.status === 'idle') {
      return { tone: 'busy', text: 'Starting your wallet' };
    }
    if (walletState.status !== 'running') return { tone: 'bad', text: 'Wallet is not running' };
    if (!walletState.hubConnected) return { tone: 'busy', text: 'Connecting to our server' };
    return { tone: 'ok', text: 'Connected' };
  }, [serverOnline, paused, walletState.status, walletState.hubConnected]);

  const value = useMemo<SessionValue>(
    () => ({
      step,
      blocker,
      config,
      worker,
      payments,
      paused,
      serverOnline,
      walletState,
      status,
      lastPaid,
      payProblem,
      withSession,
      settle,
      refresh,
      adoptWorker: setWorker,
      claim,
      release,
      isClaimed,
      restart,
      lowMemoryAsk,
      startAnyway,
    }),
    [
      lowMemoryAsk,
      startAnyway,
      step,
      blocker,
      config,
      worker,
      payments,
      paused,
      serverOnline,
      walletState,
      status,
      lastPaid,
      payProblem,
      withSession,
      settle,
      refresh,
      claim,
      release,
      isClaimed,
      restart,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
