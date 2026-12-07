'use client';
// React glue for the wallet: one wallet per page, shared through context.
// The provider does NOT start the wallet. A screen calls wallet.start(config) when it has the config,
// so nothing heavy is downloaded until the worker actually needs the wallet.

import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { createWallet } from './index';
import type { BlitzWallet, WalletState } from './types';

const WalletContext = createContext<BlitzWallet | null>(null);

// One wallet for the whole page, even if the provider is unmounted and mounted again (React strict mode,
// route changes) or this file is reloaded by the dev server. It is kept on globalThis for that reason:
// a second wallet on the same page would be refused by the one-tab guard and show "open in another tab".
const SLOT = '__blitzPageWallet';
type Holder = { [SLOT]?: BlitzWallet };

let serverWallet: BlitzWallet | null = null;

export function getPageWallet(): BlitzWallet {
  if (typeof window === 'undefined') {
    // Server render: a wallet object that is never started. It only supplies the first state ("idle").
    if (!serverWallet) serverWallet = createWallet();
    return serverWallet;
  }
  const holder = globalThis as unknown as Holder;
  if (!holder[SLOT]) holder[SLOT] = createWallet();
  return holder[SLOT];
}

export function WalletProvider({ children, wallet }: { children: ReactNode; wallet?: BlitzWallet }) {
  const value = useMemo(() => wallet ?? getPageWallet(), [wallet]);
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): { wallet: BlitzWallet; state: WalletState } {
  const wallet = useContext(WalletContext);
  if (!wallet) throw new Error('useWallet must be used inside <WalletProvider>');
  // getState() returns the same object until something changes, which is what useSyncExternalStore needs.
  const state = useSyncExternalStore(wallet.subscribe, wallet.getState, wallet.getState);
  return { wallet, state };
}
