// Only one tab may run the wallet. Two wallets on the same saved data would corrupt it
// (fiber-docs build/sdk/wasm-node.mdx, "Storage and Lifecycle": never open the same data from two pages).
//
// First choice: the Web Locks API. The browser itself gives the lock to one tab and frees it when that tab
// closes or crashes, so there is no stale lock to clean up.
// Fallback (browsers without Web Locks): tabs talk over a BroadcastChannel. The running tab answers "held".

export interface TabLock {
  release(): void;
}

const LOCK_NAME = 'blitz.wallet.one-tab.v1';
const CHANNEL_NAME = 'blitz.wallet.one-tab.v1';
const CLAIM_WAIT_MS = 400;

/**
 * When a tab closes, the browser frees its lock a moment later, not at once (seen in our test: asking
 * right after the other tab closed was still refused). So ask a few times before saying "second tab".
 */
const RETRY_TIMES = 3;
const RETRY_EVERY_MS = 250;

/** Returns the lock, or null when another tab already holds it. */
export async function acquireTabLock(): Promise<TabLock | null> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    for (let attempt = 0; ; attempt++) {
      const lock = await viaWebLocks(navigator.locks);
      if (lock || attempt >= RETRY_TIMES) return lock;
      await new Promise<void>((resolve) => setTimeout(resolve, RETRY_EVERY_MS));
    }
  }
  if (typeof BroadcastChannel !== 'undefined') return viaBroadcastChannel();
  // No way to detect other tabs. Do not block the worker; the wallet still works in a single tab.
  return { release() {} };
}

function viaWebLocks(locks: LockManager): Promise<TabLock | null> {
  return new Promise<TabLock | null>((resolve) => {
    locks
      .request(LOCK_NAME, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null);
          return undefined;
        }
        // The lock is held until this promise settles, i.e. until release() is called or the tab goes away.
        return new Promise<void>((done) => resolve({ release: done }));
      })
      .catch(() => resolve(null));
  });
}

type Msg = { kind: 'claim' | 'held'; from: string };

function viaBroadcastChannel(): Promise<TabLock | null> {
  const me = crypto.randomUUID();
  const channel = new BroadcastChannel(CHANNEL_NAME);
  return new Promise<TabLock | null>((resolve) => {
    let settled = false;
    let holding = false;
    const finish = (lock: TabLock | null) => {
      if (settled) return;
      settled = true;
      if (!lock) channel.close();
      resolve(lock);
    };
    channel.onmessage = (event: MessageEvent<Msg>) => {
      const msg = event.data;
      if (!msg || msg.from === me) return;
      if (holding) {
        if (msg.kind === 'claim') channel.postMessage({ kind: 'held', from: me } satisfies Msg);
        return;
      }
      // Someone already runs the wallet, or two tabs asked at the same moment: the smaller id wins.
      if (msg.kind === 'held' || (msg.kind === 'claim' && msg.from < me)) finish(null);
    };
    channel.postMessage({ kind: 'claim', from: me } satisfies Msg);
    setTimeout(() => {
      if (settled) return;
      holding = true;
      finish({
        release() {
          holding = false;
          channel.close();
        },
      });
    }, CLAIM_WAIT_MS);
  });
}
