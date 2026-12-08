// The worker's wallet: ties the node, the one-tab guard, the connection to our server and the pay line together.
// Everything the screens need is the BlitzWallet interface in ./types.

import type { InvoiceRequest, LastHop } from '@/lib/contract';
import { COINS, SHANNONS_PER_CKB } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';
import { numberToHex, samePubkey, strip0x, with0x } from './hex';
import { InvoiceBook } from './invoiceBook';
import { DamagedKeysError, loadOrCreateKeys, publicKeyHex } from './keys';
import { signLoginNonce } from './login';
import { bootNode, canReachSafetyWatcher, type BootedNode, type RawChannel, type RawInvoiceResult, type RawPeer } from './node';
import { inCoin, isUnansweredRequest, NO_PAY_LINE, outpointString, pickPayLine, readyChannel, readyChannelsAnyCoin, samePayLine } from './payLine';
import type { Script } from '@fiber-pay/sdk/browser';
import { CallQueue, type Priority } from './queue';
import { lockAnswer } from './swap';
import { acquireTabLock, type TabLock } from './tabLock';
import type { BlitzWallet, UnsupportedWhy, WalletConfig, WalletInfo, WalletState } from './types';

// ---- Timings (each one comes from a test or a doc; see the comment) ----

/** How often the wallet looks at its connection and pay line. */
const CHECK_EVERY_MS = 2000;
/** Faster while an invoice is waiting to be paid, so the new balance shows up quickly. */
const CHECK_EVERY_WAITING_MS = 700;
/**
 * Never try to connect again sooner than this after the last try or after the connection dropped.
 * In our tests a reconnect within ~1.5 s crashed the node until the page was reloaded; 10 s was safe
 * (BUILD-PLAN section 9, PRD "Browser wallet crash"). The wallet also never calls "disconnect" at all.
 */
const RECONNECT_WAIT_MS = 10_000;
/** After asking to connect, look for our server in the peer list this often, for this long. */
const VERIFY_EVERY_MS = 250;
const VERIFY_FOR_MS = 5000;
/**
 * The node normally joins a pay line from our server by itself. If a request is still unanswered after this
 * long, answer it ourselves (the fallback from spike/browser-test/driver/21-t2-hub-opens-channel.mjs).
 */
const ACCEPT_AFTER_MS = 45_000;
const ACCEPT_RETRY_MS = 30_000;
const ACCEPT_MAX_TRIES = 3;
/**
 * What the wallet puts into the pay line when it answers by hand: 100 CKB for a CKB pay line (the amount used
 * in our tests). For a token pay line it is in token units, and the worker has none: 0, as when it is
 * accepted by itself (spike/token-test: the accepting side put in no tokens, only its CKB reserve).
 */
const ACCEPT_FUNDING = SCREEN_COIN.udt ? 0n : 100n * BigInt(SHANNONS_PER_CKB);
/** Invoices are good for one hour (docs/ARCHITECTURE.md). */
const INVOICE_EXPIRY_S = 3600;
/** Fee rate for closing the pay line: the node's documented default (shannons per 1000 weight). */
const CLOSE_FEE_RATE = 1000;
/** How long cashOut() waits to learn the closing transaction. In our browser test the node only reported it
 *  once the close was on the chain (about 60-75 s), so 60 s was too short. */
const CASH_OUT_WAIT_MS = 180_000;
const BOOT_LIMIT_MS = 120_000;
/** This many failed checks in a row means the node is gone. */
const MAX_FAILED_CHECKS = 5;

const PLAIN = {
  unsupported: 'This browser cannot run the wallet on this page. Please use an up-to-date Chrome on a computer (Android phones are still being tested).',
  secondTab: 'Your wallet is already open in another tab. Close the other tab, then try again here.',
  damagedKeys: 'The wallet saved in this browser is damaged and cannot be opened. Nothing was changed.',
  watcherDown: 'The safety watcher cannot be reached right now, so the wallet did not start. Please try again in a minute.',
  config: 'The wallet could not start because its settings do not match this version. Please tell us.',
  identity: 'The wallet could not prove its own id, so it did not start. Please tell us.',
  startFailed: 'The wallet could not start. Reload the page to try again.',
  stopped: 'The wallet stopped working. Reload the page to start it again.',
  notRunning: 'The wallet is not running.',
  noPayLine: 'The pay line is not ready yet.',
} as const;

/** An error whose message is plain words that may be shown on screen. */
export class WalletError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'WalletError';
  }
}

/** Facts for tests and the dev page. Never contains keys. */
export interface WalletDebug {
  connectAttempts: number[]; // Date.now() of every "connect" call
  acceptFallbacks: { channelId: string; at: number; ok: boolean }[];
  config: BootedNode['config'] | null;
  nodeCalls: BootedNode['calls'] | null;
  queue: CallQueue['stats'] | null;
  timings: BootedNode['timings'] | null;
  openInvoices: number;
  failedChecks: number;
}

interface Session {
  config: WalletConfig;
  hub: string; // our server's wallet id, 66 hex, no 0x; '' when there is no server to connect to
  booted: BootedNode;
  queue: CallQueue;
  fiberKey: Uint8Array;
  lock: TabLock;
  book: InvoiceBook;
  timer: ReturnType<typeof setTimeout> | null;
  stopped: boolean;
  lastAttemptAt: number;
  lastDropAt: number;
  wasConnected: boolean;
  connectAttempts: number[];
  requests: Map<string, { firstSeen: number; tries: number; lastTryAt: number }>;
  acceptFallbacks: WalletDebug['acceptFallbacks'];
  failedChecks: number;
  /** True while check() runs, so a wake-up never starts a second check loop. */
  checking: boolean;
}

const INITIAL: WalletState = { status: 'idle', info: null, hubConnected: false, payLine: NO_PAY_LINE, error: null, startMs: null, unsupportedWhy: null, storageKept: null };

// Kept on the wallet object itself (not in a module-level map) so it survives the dev server reloading this file.
const DEBUG = Symbol.for('blitz.wallet.debug');
type WithDebug = { [DEBUG]?: () => WalletDebug };
/** For tests and the dev page only. */
export function getWalletDebug(wallet: BlitzWallet): WalletDebug | null {
  return (wallet as unknown as WithDebug)[DEBUG]?.() ?? null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function warn(what: string, error: unknown): void {
  // Error texts from the node never contain keys. Keep them short anyway.
  const text = error instanceof Error ? error.message : String(error);
  console.warn(`[wallet] ${what}: ${text.slice(0, 300)}`);
}

/** Why this browser cannot run the wallet, or null when it can. The order matters: the first cause is the real one. */
export function unsupportedWhy(): UnsupportedWhy | null {
  if (typeof window === 'undefined') return 'missing_feature';
  // Isolation, and so the wallet, needs a secure page: https, or localhost while developing.
  if (window.isSecureContext !== true) return 'not_secure';
  // A browser that does not know about isolation at all is missing a feature, not set up wrongly by us.
  if (!('crossOriginIsolated' in window)) return 'missing_feature';
  if (window.crossOriginIsolated !== true) return 'not_isolated';
  return browserCanRunWallet() ? null : 'missing_feature';
}

/** Ask the browser to keep our saved data even when the device is low on space. Never throws. */
async function keepStorage(): Promise<boolean | null> {
  try {
    const storage = navigator.storage;
    if (!storage?.persist) return null;
    if (storage.persisted && (await storage.persisted())) return true;
    return await storage.persist();
  } catch {
    return null;
  }
}

function browserCanRunWallet(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.crossOriginIsolated === true &&
    typeof SharedArrayBuffer !== 'undefined' &&
    typeof WebAssembly !== 'undefined' &&
    typeof Worker !== 'undefined' &&
    typeof indexedDB !== 'undefined' &&
    typeof crypto !== 'undefined' &&
    typeof crypto.subtle !== 'undefined'
  );
}

class Wallet implements BlitzWallet {
  private state: WalletState = INITIAL;
  private readonly listeners = new Set<(s: WalletState) => void>();
  private starting: Promise<WalletInfo> | null = null;
  private stopping: Promise<void> | null = null;
  private session: Session | null = null;
  private lastConfig: WalletConfig | null = null;
  private pageHooks = false;
  private restartOnShow = false;

  constructor() {
    (this as unknown as WithDebug)[DEBUG] = () => this.debug();
  }

  // ---- state ----

  getState = (): WalletState => this.state;

  subscribe = (listener: (s: WalletState) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(patch: Partial<WalletState>): void {
    const next = { ...this.state, ...patch };
    if (patch.payLine && samePayLine(patch.payLine, this.state.payLine)) next.payLine = this.state.payLine;
    const same = (Object.keys(next) as (keyof WalletState)[]).every((k) => next[k] === this.state[k]);
    if (same) return;
    this.state = next;
    for (const listener of [...this.listeners]) {
      try {
        listener(next);
      } catch (error) {
        warn('a state listener failed', error);
      }
    }
  }

  private debug(): WalletDebug {
    const s = this.session;
    return {
      connectAttempts: s ? [...s.connectAttempts] : [],
      acceptFallbacks: s ? [...s.acceptFallbacks] : [],
      config: s ? { ...s.booted.config } : null,
      nodeCalls: s ? { ...s.booted.calls } : null,
      queue: s ? { ...s.queue.stats } : null,
      timings: s ? { ...s.booted.timings } : null,
      openInvoices: s ? s.book.openCount : 0,
      failedChecks: s ? s.failedChecks : 0,
    };
  }

  // ---- start / stop ----

  start = (config: WalletConfig): Promise<WalletInfo> => {
    if (this.starting) return this.starting;
    if (this.session && this.state.status === 'running' && this.state.info) return Promise.resolve(this.state.info);
    const attempt = this.doStart(config).finally(() => {
      if (this.starting === attempt) this.starting = null;
    });
    this.starting = attempt;
    return attempt;
  };

  private async doStart(config: WalletConfig): Promise<WalletInfo> {
    const t0 = performance.now();
    if (this.stopping) await this.stopping;
    this.lastConfig = config;
    this.set({ status: 'starting', error: null });

    // 1. The node needs a "cross-origin isolated" page. Check before creating it: creating it on a page
    //    that is not isolated fails at once (fiber-docs build/sdk/wasm-node.mdx).
    if (!browserCanRunWallet()) {
      this.set({ status: 'unsupported', error: PLAIN.unsupported, unsupportedWhy: unsupportedWhy() ?? 'missing_feature' });
      throw new WalletError(PLAIN.unsupported, 'unsupported');
    }

    // A wallet that broke earlier may still hold the node and the tab lock. Let go of both first.
    if (this.session) await this.teardown(this.session);

    // 2. One tab only. Taken before the keys are read, so two tabs can never create two wallets.
    const lock = await acquireTabLock();
    if (!lock) {
      this.set({ status: 'second_tab', error: PLAIN.secondTab });
      throw new WalletError(PLAIN.secondTab, 'second_tab');
    }

    let booted: BootedNode | null = null;
    let lateBoot: Promise<BootedNode> | null = null;
    try {
      const hub = strip0x(config.hubPubkey ?? '').toLowerCase();
      if (config.hubWsAddr && !/^0[23][0-9a-f]{64}$/.test(hub)) throw new WalletError(PLAIN.config, 'bad_config');

      // 3. Keys: made once, kept in this browser.
      const keys = loadOrCreateKeys();

      // 4. Safety watcher: the node refuses to start when it is set but unreachable. Check first.
      if (config.watchDoorUrl && !(await canReachSafetyWatcher(config.watchDoorUrl))) {
        throw new WalletError(PLAIN.watcherDown, 'watcher_down');
      }

      // 5. Start the node.
      const boot = bootNode(keys, config.watchDoorUrl);
      let limit: ReturnType<typeof setTimeout> | undefined;
      try {
        booted = await Promise.race([
          boot,
          new Promise<never>((_, reject) => {
            limit = setTimeout(() => {
              lateBoot = boot;
              reject(new WalletError(PLAIN.startFailed, 'start_timeout'));
            }, BOOT_LIMIT_MS);
          }),
        ]);
      } finally {
        clearTimeout(limit);
      }

      // 6. The login design depends on this: the wallet id the node reports must be the public key of the
      //    key we sign the login with. Verified on every start, never assumed.
      if (publicKeyHex(keys.fiberKey) !== booted.info.pubkey) throw new WalletError(PLAIN.identity, 'identity_mismatch');

      const lockScript = booted.info.default_funding_lock_script;
      const info: WalletInfo = {
        pubkey: booted.info.pubkey,
        address: booted.address,
        lockScript: { code_hash: lockScript.code_hash, hash_type: lockScript.hash_type, args: lockScript.args },
        fresh: keys.fresh,
      };
      const session: Session = {
        config,
        hub: config.hubWsAddr ? hub : '',
        booted,
        queue: new CallQueue(),
        fiberKey: keys.fiberKey,
        lock,
        book: new InvoiceBook(info.pubkey),
        timer: null,
        stopped: false,
        lastAttemptAt: 0,
        lastDropAt: 0,
        wasConnected: false,
        connectAttempts: [],
        requests: new Map(),
        acceptFallbacks: [],
        failedChecks: 0,
        checking: false,
      };
      this.session = session;
      booted.node.on('error', (error) => warn('node error', error));
      this.hookPage();
      this.set({ status: 'running', info, error: null, unsupportedWhy: null, hubConnected: false, payLine: NO_PAY_LINE, startMs: Math.round(performance.now() - t0) });
      // First look right away: this is what connects to our server.
      void this.check(session);
      // Asked once the wallet exists: on a phone low on space the browser may otherwise delete it, keys included.
      void keepStorage().then((kept) => {
        if (this.session === session) this.set({ storageKept: kept });
      });
      return info;
    } catch (error) {
      if (booted) await booted.node.stop().catch(() => undefined);
      const late = lateBoot as Promise<BootedNode> | null;
      if (late) {
        // The start took too long but may still finish. Keep the tab lock until that node is stopped,
        // so no second node can open the same saved data meanwhile.
        void late
          .then((b) => b.node.stop())
          .catch(() => undefined)
          .finally(() => lock.release());
      } else {
        lock.release();
      }
      const plain = this.plainStartError(error);
      warn('start failed', error);
      this.set({ status: 'error', error: plain.message });
      throw plain;
    }
  }

  private plainStartError(error: unknown): WalletError {
    if (error instanceof WalletError) return error;
    if (error instanceof DamagedKeysError) return new WalletError(PLAIN.damagedKeys, 'damaged_keys');
    const text = error instanceof Error ? error.message : String(error);
    if (text.includes('wallet config:')) return new WalletError(PLAIN.config, 'bad_config');
    if (/watchtower/i.test(text)) return new WalletError(PLAIN.watcherDown, 'watcher_down');
    return new WalletError(PLAIN.startFailed, 'start_failed');
  }

  stop = (): Promise<void> => {
    if (this.stopping) return this.stopping;
    const run = (async () => {
      if (this.starting) await this.starting.catch(() => undefined);
      const session = this.session;
      if (session) await this.teardown(session);
      this.set({ status: 'idle', hubConnected: false, payLine: NO_PAY_LINE, error: null });
    })().finally(() => {
      if (this.stopping === run) this.stopping = null;
    });
    this.stopping = run;
    return run;
  };

  private async teardown(session: Session): Promise<void> {
    session.stopped = true;
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
    session.queue.close();
    // Let the call that is running finish, so the node is not stopped in the middle of a write.
    await session.queue.whenIdle(5000);
    try {
      await session.booted.node.stop();
    } catch (error) {
      warn('stop', error);
    }
    session.fiberKey.fill(0);
    session.lock.release();
    if (this.session === session) this.session = null;
  }

  /** Stop cleanly when the page goes away; start again if the browser brings the same page back. */
  private hookPage(): void {
    if (this.pageHooks) return;
    this.pageHooks = true;
    window.addEventListener('pagehide', () => {
      if (!this.session && !this.starting) return;
      this.restartOnShow = true;
      void this.stop();
    });
    // Phones freeze a tab in the background and its timers with it. When the person comes back, look at
    // the connection and pay line at once instead of waiting for a timer that may be long overdue.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.wake();
        // The browser may agree to keep our data later (for example once Blitz is on the home screen): ask again.
        const session = this.session;
        if (session && this.state.storageKept === false) {
          void keepStorage().then((kept) => {
            if (this.session === session && kept !== null) this.set({ storageKept: kept });
          });
        }
      }
    });
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted || !this.restartOnShow || !this.lastConfig) return;
      this.restartOnShow = false;
      void this.start(this.lastConfig).catch(() => undefined);
    });
  }

  /** The page is in view again. A running wallet checks now; one that stopped while frozen starts again. */
  private wake(): void {
    const session = this.session;
    if (session && !session.stopped && this.state.status === 'running') {
      if (session.checking) return; // a check is running; it schedules the next one itself
      if (session.timer) clearTimeout(session.timer);
      session.timer = null;
      void this.check(session);
      return;
    }
    // Stopped while frozen (the node stopped answering): start again with the same settings. start() cleans up first.
    if (this.state.status === 'error' && this.state.error === PLAIN.stopped && this.lastConfig && !this.starting) {
      void this.start(this.lastConfig).catch(() => undefined);
    }
  }

  // ---- node calls: always through the one queue ----

  private call<T>(session: Session, label: string, run: (node: BootedNode['node']) => Promise<unknown>, priority: Priority = 'background', timeoutMs = 30_000): Promise<T> {
    return session.queue.add(label, () => run(session.booted.node) as Promise<T>, { priority, timeoutMs });
  }

  private listChannels(session: Session, params: { include_closed?: boolean; only_pending?: boolean } | undefined, priority: Priority = 'background'): Promise<RawChannel[]> {
    return this.call<{ channels?: RawChannel[] }>(session, 'list_channels', (node) => node.listChannels(params), priority).then((r) => r?.channels ?? []);
  }

  private async hubIsPeer(session: Session): Promise<boolean> {
    const result = await this.call<{ peers?: RawPeer[] }>(session, 'list_peers', (node) => node.listPeers());
    return (result?.peers ?? []).some((p) => samePubkey(p.pubkey, session.hub));
  }

  private requireSession(): Session {
    const session = this.session;
    if (!session || session.stopped || this.state.status !== 'running') throw new WalletError(PLAIN.notRunning, 'not_running');
    return session;
  }

  // ---- the regular check: connection, pay line, invoices ----

  private async check(session: Session): Promise<void> {
    if (session.stopped || session.checking) return;
    session.checking = true;
    try {
      if (session.hub) {
        await this.checkConnection(session);
        await this.checkPayLine(session);
      }
      await this.checkInvoices(session);
      session.failedChecks = 0;
    } catch (error) {
      if (session.stopped) {
        session.checking = false;
        return;
      }
      session.failedChecks += 1;
      warn('check failed', error);
      if (session.failedChecks >= MAX_FAILED_CHECKS) {
        // The node does not answer any more. Say so plainly; start() can be called again (it cleans up first).
        this.set({ status: 'error', error: PLAIN.stopped, hubConnected: false });
        session.stopped = true;
        session.checking = false;
        return;
      }
    }
    session.checking = false;
    if (session.stopped) return;
    const wait = session.book.openCount > 0 ? CHECK_EVERY_WAITING_MS : CHECK_EVERY_MS;
    session.timer = setTimeout(() => void this.check(session), wait);
  }

  /** A wrong address gives no error, so "connected" only ever means: our server is in the peer list. */
  private async checkConnection(session: Session): Promise<void> {
    let connected = await this.hubIsPeer(session);
    const now = Date.now();
    if (session.wasConnected && !connected) session.lastDropAt = now;

    if (!connected && now - session.lastAttemptAt >= RECONNECT_WAIT_MS && now - session.lastDropAt >= RECONNECT_WAIT_MS) {
      session.lastAttemptAt = now;
      session.connectAttempts.push(now);
      if (session.connectAttempts.length > 200) session.connectAttempts.shift();
      try {
        await this.call(session, 'connect_peer', (node) => node.connectPeer({ address: session.config.hubWsAddr, pubkey: with0x(session.hub) }));
      } catch (error) {
        warn('connect', error);
      }
      const until = Date.now() + VERIFY_FOR_MS;
      while (!session.stopped && Date.now() < until) {
        connected = await this.hubIsPeer(session);
        if (connected) break;
        await sleep(VERIFY_EVERY_MS);
      }
    }
    session.wasConnected = connected;
    if (!session.stopped) this.set({ hubConnected: connected });
  }

  private async checkPayLine(session: Session): Promise<void> {
    const channels = await this.listChannels(session, { include_closed: true });
    // Pay lines still being set up, including requests from our server that nobody has answered yet,
    // only show up in the "pending" list. No need to ask once a pay line is ready.
    const pending = readyChannel(channels, session.hub) ? [] : await this.listChannels(session, { only_pending: true });
    if (session.stopped) return;
    this.set({ payLine: pickPayLine(channels, pending, session.hub) });
    await this.answerStuckRequests(session, pending);
  }

  /** The tested fallback: join by hand when the node did not join by itself in time. */
  private async answerStuckRequests(session: Session, pending: RawChannel[]): Promise<void> {
    const now = Date.now();
    const unanswered = pending.filter((c) => isUnansweredRequest(c, session.hub));
    const ids = new Set(unanswered.map((c) => c.channel_id));
    for (const id of [...session.requests.keys()]) if (!ids.has(id)) session.requests.delete(id);

    for (const request of unanswered) {
      const id = request.channel_id;
      const seen = session.requests.get(id) ?? { firstSeen: now, tries: 0, lastTryAt: 0 };
      session.requests.set(id, seen);
      if (now - seen.firstSeen < ACCEPT_AFTER_MS || seen.tries >= ACCEPT_MAX_TRIES || now - seen.lastTryAt < ACCEPT_RETRY_MS) continue;
      seen.tries += 1;
      seen.lastTryAt = now;
      let ok = false;
      try {
        await this.call(session, 'accept_channel', (node) => node.acceptChannel({ temporary_channel_id: with0x(id), funding_amount: numberToHex(ACCEPT_FUNDING) }), 'background', 60_000);
        ok = true;
      } catch (error) {
        warn('joining the pay line by hand failed', error);
      }
      session.acceptFallbacks.push({ channelId: id, at: now, ok });
    }
  }

  private async checkInvoices(session: Session): Promise<void> {
    for (const hash of session.book.openHashes()) {
      if (session.stopped) return;
      let status: string | null = null;
      try {
        const result = await this.call<RawInvoiceResult>(session, 'get_invoice', (node) => node.getInvoice({ payment_hash: with0x(hash) }));
        status = result?.status ?? null;
      } catch {
        status = null;
      }
      session.book.report(hash, status);
    }
  }

  // ---- what the screens call ----

  signLogin = async (nonce: string): Promise<string> => {
    const session = this.requireSession();
    return signLoginNonce(nonce, session.fiberKey);
  };

  makePaidAnswer = async (req: InvoiceRequest): Promise<{ invoice: string; paymentHash: string; ciphertext: string; iv: string; lastHop: LastHop }> => {
    const session = this.requireSession();
    if (!req || typeof req.paymentId !== 'string' || !req.payload || !Number.isSafeInteger(req.amount) || req.amount <= 0) {
      throw new WalletError('This pay request is not valid.', 'bad_request');
    }
    if (!session.hub) throw new WalletError(PLAIN.noPayLine, 'no_pay_line');

    // The payer reaches this wallet over its private pay line with our server, so the invoice must come with
    // a hint that names that pay line. Read it fresh.
    // The pay line in the payment's coin: an invoice in one coin is paid over a pay line in that coin.
    if (!COINS[req.coin]) throw new WalletError('This pay request is not valid.', 'bad_request');
    const channel = readyChannel(await this.listChannels(session, undefined, 'user'), session.hub, COINS[req.coin]);
    const outpoint = channel ? outpointString(channel.channel_outpoint) : null;
    if (!channel || !outpoint) throw new WalletError(PLAIN.noPayLine, 'no_pay_line');

    const locked = await lockAnswer(req.payload);
    const made = await this.call<RawInvoiceResult>(
      session,
      'new_invoice',
      (node) =>
        node.newInvoice({
          amount: numberToHex(req.amount),
          currency: 'Fibt',
          // In the payment's coin. Our server refuses an invoice in any other (engine fiber/invoice.ts).
          ...(COINS[req.coin].udt ? { udt_type_script: COINS[req.coin].udt as unknown as Script } : {}),
          payment_preimage: locked.secret,
          hash_algorithm: 'sha256',
          // Without this, a payment that carries a routing hint is refused
          // ("invoice does not support hop hints", BUILD-PLAN section 9).
          allow_trampoline_routing: true,
          expiry: numberToHex(INVOICE_EXPIRY_S),
          description: `Blitz ${req.paymentId}`.slice(0, 60),
        }),
      'user',
    );
    const paymentHash = made?.invoice?.data?.payment_hash;
    if (typeof made?.invoice_address !== 'string' || typeof paymentHash !== 'string') {
      throw new WalletError('The wallet could not make the pay request.', 'invoice_failed');
    }
    // The swap only works if paying reveals exactly the key that locked the answer.
    if (paymentHash.toLowerCase() !== locked.secretHash) {
      await this.call(session, 'cancel_invoice', (node) => node.cancelInvoice({ payment_hash: with0x(paymentHash) }), 'user').catch(() => undefined);
      throw new WalletError('The wallet could not make the pay request.', 'invoice_mismatch');
    }
    session.book.add(paymentHash, Date.now() + INVOICE_EXPIRY_S * 1000);

    return {
      invoice: made.invoice_address,
      paymentHash,
      ciphertext: locked.ciphertext,
      iv: locked.iv,
      lastHop: {
        pubkey: with0x(session.hub),
        channel_outpoint: outpoint,
        fee_rate: channel.tlc_fee_proportional_millionths,
        tlc_expiry_delta: channel.tlc_expiry_delta,
      },
    };
  };

  takeSettled = async (): Promise<string[]> => {
    const session = this.session;
    if (!session || session.stopped) return [];
    if (this.state.status === 'running') await this.checkInvoices(session).catch(() => undefined);
    return session.book.take();
  };

  cashOut = async (): Promise<{ txHash: string | null }> => {
    const session = this.requireSession();
    const info = this.state.info;
    if (!session.hub || !info) throw new WalletError('There is no open pay line to cash out.', 'no_pay_line');
    // Every pay line with our server, the pay coin's first: one left from an older coin is emptied too.
    const open = readyChannelsAnyCoin(await this.listChannels(session, undefined, 'user'), session.hub).sort((a, b) => Number(inCoin(b)) - Number(inCoin(a)));
    const channel = open[0];
    if (!channel) throw new WalletError('There is no open pay line to cash out.', 'no_pay_line');

    // fiber-docs build/close-channel.mdx, FIBER-GUIDE block 10: close together with our server, money goes to
    // the wallet's own address.
    for (const line of open) {
      await this.call(
        session,
        'shutdown_channel',
        (node) =>
          node.shutdownChannel({
            channel_id: with0x(line.channel_id),
            close_script: {
              code_hash: with0x(info.lockScript.code_hash),
              hash_type: info.lockScript.hash_type as 'type' | 'data' | 'data1' | 'data2',
              args: with0x(info.lockScript.args),
            },
            fee_rate: numberToHex(CLOSE_FEE_RATE),
          }),
        'user',
        60_000,
      );
    }
    this.set({ payLine: { ...this.state.payLine, state: 'closing' } });

    // The closing transaction is known once both sides have signed it.
    const until = Date.now() + CASH_OUT_WAIT_MS;
    while (!session.stopped && Date.now() < until) {
      const all = await this.listChannels(session, { include_closed: true }, 'user').catch(() => [] as RawChannel[]);
      const mine = all.find((c) => c.channel_id === channel.channel_id);
      if (mine?.shutdown_transaction_hash) return { txHash: mine.shutdown_transaction_hash };
      await sleep(1000);
    }
    return { txHash: null };
  };
}

export function createWalletImpl(): BlitzWallet {
  return new Wallet();
}
