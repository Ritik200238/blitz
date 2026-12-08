// TEST ONLY. A stand-in for the real wallet so the screens can be walked against tests/mock-engine.mjs,
// which has no Fiber network behind it. It moves no money and signs nothing real.
//
// It is never the default: the worker shell downloads this file only when test-flags.ts says so
// (`?fakeWallet=...` in the address AND a dev build, or NEXT_PUBLIC_ALLOW_FAKE_WALLET=1 set on purpose).
// The money bar shows a "Test wallet" label whenever it is in use.
//
// Modes (the flag's value): 1 = works; slow = slow start; unsupported | second_tab | error = that start failure.

import type { InvoiceRequest } from './contract';
import type { BlitzWallet, PayLineView, WalletConfig, WalletInfo, WalletState } from '@/wallet/types';
import type { FakeWalletMode } from './test-flags';

const PUBKEY_KEY = 'blitz.fakeWallet.pubkey';

const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const NO_PAY_LINE: PayLineView = { state: 'none', local: 0, remote: 0, outpoint: null, channelId: null };

interface MockWalletView {
  hubConnected: boolean;
  payLine: PayLineView;
  settled: string[];
}

export function createFakeWallet(mode: FakeWalletMode): BlitzWallet {
  let state: WalletState = {
    status: 'idle',
    info: null,
    hubConnected: false,
    payLine: NO_PAY_LINE,
    error: null,
    startMs: null,
    unsupportedWhy: null,
    storageKept: null,
  };
  const listeners = new Set<(s: WalletState) => void>();
  const set = (patch: Partial<WalletState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener(state));
  };

  let started: Promise<WalletInfo> | null = null;
  let hubPubkey = '';
  let poll: ReturnType<typeof setInterval> | null = null;
  let settled: string[] = [];

  // The mock engine plays the network: it tells the fake wallet what its pay line looks like.
  const pull = async (pubkey: string) => {
    try {
      const res = await fetch(`/api/_mock/wallet/${pubkey}`, { cache: 'no-store' });
      if (!res.ok) return;
      const view = (await res.json()) as MockWalletView;
      settled.push(...view.settled);
      const same =
        state.hubConnected === view.hubConnected && JSON.stringify(state.payLine) === JSON.stringify(view.payLine);
      if (!same) set({ hubConnected: view.hubConnected, payLine: view.payLine });
    } catch {
      if (state.hubConnected) set({ hubConnected: false });
    }
  };

  const start = (config: WalletConfig): Promise<WalletInfo> => {
    if (started) return started;
    started = (async () => {
      const t0 = Date.now();
      set({ status: 'starting' });
      await wait(mode === 'slow' ? 9_000 : 1_400);
      if (mode === 'unsupported') {
        set({ status: 'unsupported', error: 'This browser cannot run the wallet.' });
        throw new Error('unsupported');
      }
      if (mode === 'second_tab') {
        set({ status: 'second_tab', error: 'Blitz is already open in another tab.' });
        throw new Error('second_tab');
      }
      if (mode === 'error') {
        set({ status: 'error', error: 'The wallet could not start. Reload the page to try again.' });
        throw new Error('start failed');
      }
      hubPubkey = config.hubPubkey;
      let pubkey = window.localStorage.getItem(PUBKEY_KEY);
      const fresh = !pubkey;
      if (!pubkey) {
        pubkey = `02${hex(32)}`;
        window.localStorage.setItem(PUBKEY_KEY, pubkey);
      }
      const info: WalletInfo = {
        pubkey,
        address: `ckt1qfake${pubkey.slice(2, 42)}`,
        lockScript: { code_hash: `0x${'00'.repeat(32)}`, hash_type: 'type', args: `0x${pubkey.slice(2, 42)}` },
        fresh,
      };
      set({ status: 'running', info, startMs: Date.now() - t0 });
      void pull(pubkey);
      poll = setInterval(() => void pull(pubkey), 700);
      return info;
    })();
    return started;
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start,
    signLogin: async () => hex(64),
    makePaidAnswer: async (req: InvoiceRequest) => {
      if (state.payLine.state !== 'ready') throw new Error('pay line is not ready');
      await wait(60);
      return {
        invoice: `fibt-fake-${req.paymentId}-${hex(8)}`,
        paymentHash: `0x${hex(32)}`,
        ciphertext: `0x${hex(48)}`,
        iv: `0x${hex(12)}`,
        lastHop: {
          pubkey: `0x${hubPubkey.replace(/^0x/, '')}`,
          channel_outpoint: state.payLine.outpoint ?? `0x${hex(36)}`,
          fee_rate: '0x3e8',
          tlc_expiry_delta: '0x5265c00',
        },
      };
    },
    takeSettled: async () => {
      const out = settled;
      settled = [];
      return out;
    },
    cashOut: async () => {
      const pubkey = state.info?.pubkey;
      if (!pubkey) throw new Error('The wallet is not running.');
      const res = await fetch(`/api/_mock/wallet/${pubkey}/cashout`, { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as { txHash?: string; message?: string };
      if (!res.ok) {
        // Same shape as the real wallet's plain-words error, so the screen shows the message.
        const failure = new Error(body.message ?? 'The pay line could not be closed.');
        failure.name = 'WalletError';
        throw failure;
      }
      // Like the real wallet: the call only returns once the pay line has closed.
      const until = Date.now() + 30_000;
      do {
        await pull(pubkey);
        if (state.payLine.state === 'closed') break;
        await wait(300);
      } while (Date.now() < until);
      return { txHash: body.txHash ?? null };
    },
    stop: async () => {
      if (poll) clearInterval(poll);
      poll = null;
      started = null;
      set({ status: 'idle', hubConnected: false });
    },
  };
}

/** One fake wallet per page, like the real one. */
let pageFake: BlitzWallet | null = null;
export function getFakeWallet(mode: FakeWalletMode): BlitzWallet {
  pageFake ??= createFakeWallet(mode);
  return pageFake;
}
