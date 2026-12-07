// Is the safety watcher (Fiber watchtower) up? One read-only node_info call to the watch node.
// We also compare its wallet id with our server's wallet id: different ids prove it is a separate node
// (PRD feature 11: the watcher must not be the same node as our server).
import { config } from '../config.ts';
import { normPubkey } from '../util.ts';
import type { InsideWatcherRes } from './judge-api.ts';
import { shortId } from './explorer.ts';
import { serverWallet, watcherWallet } from './nodes.ts';

export const WHO_RUNS_THE_WATCHER =
  'We run the safety watcher ourselves, on a separate node from our server. It is still ours: it is not an independent company.';

export async function insideWatcher(nowMs: number): Promise<InsideWatcherRes> {
  const [watch, server] = await Promise.all([
    watcherWallet().nodeInfo().catch(() => null),
    serverWallet().nodeInfo().catch(() => null),
  ]);
  const watchId = watch?.pubkey ? normPubkey(watch.pubkey) : null;
  const serverId = server?.pubkey ? normPubkey(server.pubkey) : config.HUB_PUBKEY ? normPubkey(config.HUB_PUBKEY) : null;
  const separate = watchId && serverId ? watchId !== serverId : null;

  let message: string;
  if (!watchId) message = 'The safety watcher did not answer just now.';
  else if (separate === true) message = 'The safety watcher is running, on its own node.';
  else if (separate === false) message = 'Warning: the safety watcher answered with the same wallet id as our server. It is NOT separate.';
  else message = 'The safety watcher is running. We could not compare it with our server just now.';

  return {
    checkedAt: nowMs,
    reachable: watchId !== null,
    shortId: watchId ? shortId(watchId) : null,
    version: watch?.version ?? null,
    separateFromServer: separate,
    doorConfigured: config.WATCH_DOOR_URL.trim().length > 0,
    message,
    whoRunsIt: WHO_RUNS_THE_WATCHER,
  };
}
