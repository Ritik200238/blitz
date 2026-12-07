// The worker's wallet. Public entry point: the screens import from here (and from ./react).
// Safe to import on the server: the node itself is only loaded in the browser, inside start().

import type { BlitzWallet } from './types';
import { createWalletImpl } from './wallet';

export type { BlitzWallet, PayLineView, WalletConfig, WalletInfo, WalletState, WalletStatus } from './types';
export { WalletError } from './wallet';

export function createWallet(): BlitzWallet {
  return createWalletImpl();
}
