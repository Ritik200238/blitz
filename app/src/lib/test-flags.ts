// The switch for the TEST-ONLY fake wallet (see fake-wallet.ts). Kept in its own tiny file so the
// fake wallet's code is only downloaded when the switch is on.
//
// On only when BOTH hold: the address carries `?fakeWallet=<mode>`, and this is a dev build
// (or NEXT_PUBLIC_ALLOW_FAKE_WALLET=1 was set on purpose for a test build). Never the default.

export type FakeWalletMode = '1' | 'slow' | 'unsupported' | 'second_tab' | 'error';
const MODES: readonly string[] = ['1', 'slow', 'unsupported', 'second_tab', 'error'];
const FLAG_KEY = 'blitz.fakeWallet';

export const fakeWalletAllowed = (): boolean =>
  process.env.NODE_ENV !== 'production' || process.env.NEXT_PUBLIC_ALLOW_FAKE_WALLET === '1';

/** Reads the flag from the address and remembers it for this tab, so it survives moving between screens. */
export function readFakeWalletMode(): FakeWalletMode | null {
  if (typeof window === 'undefined' || !fakeWalletAllowed()) return null;
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('fakeWallet');
    if (fromUrl === '0') {
      window.sessionStorage.removeItem(FLAG_KEY);
      return null;
    }
    if (fromUrl && MODES.includes(fromUrl)) window.sessionStorage.setItem(FLAG_KEY, fromUrl);
    const mode = window.sessionStorage.getItem(FLAG_KEY);
    return mode && MODES.includes(mode) ? (mode as FakeWalletMode) : null;
  } catch {
    return null;
  }
}
