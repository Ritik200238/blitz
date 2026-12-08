// The public face of the worker's wallet (a full Fiber node running inside the page).
// The screens code against this file only; everything else in app/src/wallet is private.
// Types only, so it is safe to import from server components.

import type { InvoiceRequest, LastHop } from '@/lib/contract';

export type WalletStatus = 'idle' | 'unsupported' | 'second_tab' | 'starting' | 'running' | 'error';

/** Why a browser cannot run the wallet. not_secure: the page is not https (or localhost); not_isolated: the
 * page lacks the two isolation headers; missing_feature: the browser is too old or limits these features. */
export type UnsupportedWhy = 'not_secure' | 'not_isolated' | 'missing_feature';

export interface WalletInfo {
  /** Wallet id: 66 hex chars, no 0x. */
  pubkey: string;
  /** Where practice money is sent on the main chain. */
  address: string;
  lockScript: { code_hash: string; hash_type: string; args: string };
  /** True when the keys were created on this start (a brand-new wallet). */
  fresh: boolean;
}

/** The pay line with our server. Amounts are in shannons. */
export interface PayLineView {
  state: 'none' | 'opening' | 'ready' | 'closing' | 'closed';
  local: number;
  remote: number;
  outpoint: string | null;
  channelId: string | null;
}

export interface WalletState {
  status: WalletStatus;
  info: WalletInfo | null;
  /** True only while our server's wallet is in the verified peer list. */
  hubConnected: boolean;
  payLine: PayLineView;
  /** Plain words, safe to show on screen. */
  error: string | null;
  /** How long the last start took (ms). */
  startMs: number | null;
  /** Set when status is 'unsupported'. */
  unsupportedWhy: UnsupportedWhy | null;
  /**
   * Did the browser promise to keep the wallet's saved data (navigator.storage.persist)? Without it a phone
   * low on space may delete it, keys included. null: not asked yet, or the browser cannot say.
   */
  storageKept: boolean | null;
}

export interface WalletConfig {
  /** Our server's wallet id: 66 hex, with or without 0x. */
  hubPubkey: string;
  /** Address the browser dials, e.g. /ip4/127.0.0.1/tcp/8428/ws/p2p/<peerId>. */
  hubWsAddr: string;
  /** Safety watcher door (ws:// or wss://), or null to use the built-in one. */
  watchDoorUrl: string | null;
}

export interface BlitzWallet {
  getState(): WalletState;
  subscribe(listener: (s: WalletState) => void): () => void;
  /** Safe to call twice: the second call returns the same start. */
  start(config: WalletConfig): Promise<WalletInfo>;
  /** secp256k1 compact sig (64-byte hex) over sha256(utf8("blitz-login:" + nonce)) with the wallet's own key. */
  signLogin(nonce: string): Promise<string>;
  makePaidAnswer(req: InvoiceRequest): Promise<{
    invoice: string;
    paymentHash: string;
    ciphertext: string;
    iv: string;
    lastHop: LastHop;
  }>;
  /** Payment hashes of our invoices that settled since the last call. */
  takeSettled(): Promise<string[]>;
  /** Close the pay line to the wallet's own address (FIBER-GUIDE block 10). */
  cashOut(): Promise<{ txHash: string | null }>;
  stop(): Promise<void>;
}
