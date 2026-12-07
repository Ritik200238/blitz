// "Nodes must reconnect after a restart before they can pay" (BUILD-PLAN section 9).
// A pay line only works while both ends are connected. After the hub or the engine restarts we
// look at every pay line the hub has, see whose owner is not connected, and reconnect the ones we can:
//   - the demo AI's node: we know where it listens, so the hub dials it;
//   - any other node the hub can find an address for (public nodes), by wallet id;
//   - workers' browser wallets cannot be dialled at all. They dial the hub when the page is open.
//     For those the rule is simply: never pay unless the hub lists the wallet as connected
//     (flows/payout.ts checks that before every payment).
import { config } from '../config.ts';
import { logEvent } from '../events.ts';
import { errorText, normPubkey } from '../util.ts';
import { getHub, liveChannels, makeHub, peerConnected, type Hub } from './hub.ts';
import { makeRpc } from './rpc.ts';

export interface PeerCheck {
  hubPubkey: string;
  channels: number;
  connected: number;
  reconnected: string[];
  /** Pay-line owners the hub could not reach. Mostly browser wallets whose page is closed. */
  offline: string[];
}

/**
 * Where the demo AI's node listens, or null when it is not running. Its own RPC tells us who it is; the address
 * is the one it announces, else the one ops recorded when it started it (AI_P2P_ADDR). Nothing is guessed.
 */
async function aiNodeAddress(ai: Hub): Promise<{ pubkey: string; address: string | null } | null> {
  try {
    const info = await ai.nodeInfo();
    return { pubkey: normPubkey(info.pubkey), address: info.addresses?.[0] ?? (config.AI_P2P_ADDR || null) };
  } catch {
    return null;
  }
}

export async function verifyHubPeers(hub: Hub = getHub(), ai: Hub | null = makeHub(makeRpc(config.AI_RPC_URL, { timeoutMs: 4_000 }))): Promise<PeerCheck> {
  const info = await hub.nodeInfo();
  const mine = normPubkey(info.pubkey);
  if (config.HUB_PUBKEY && normPubkey(config.HUB_PUBKEY) !== mine) {
    // Workers' wallets dial HUB_PUBKEY. If the settings name a different node, nobody can ever be paid.
    console.error(`[hub] HUB_PUBKEY in the settings is not the node at ${config.HUB_RPC_URL}`);
    logEvent('hub.mismatch', {}, { settings: normPubkey(config.HUB_PUBKEY), node: mine });
  }

  const owners = [...new Set(liveChannels(await hub.listChannels()).map((c) => normPubkey(c.pubkey)))];
  let peers = await hub.listPeers();
  const missing = owners.filter((p) => !peerConnected(peers, p));

  const reconnected: string[] = [];
  if (missing.length > 0) {
    const aiNode = ai ? await aiNodeAddress(ai) : null;
    for (const pubkey of missing) {
      try {
        if (aiNode && aiNode.pubkey === pubkey && aiNode.address) await hub.connectPeer({ address: aiNode.address });
        else await hub.connectPeer({ pubkey });
      } catch (e) {
        // Expected for browser wallets: the hub has no address for them.
        if (aiNode?.pubkey === pubkey) console.warn(`[hub] could not reconnect the AI's node: ${errorText(e, 200)}`);
      }
    }
    // connect_peer only starts the dial. Give it a moment, then look at the peer list: that is the only proof.
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 300));
      peers = await hub.listPeers();
      if (missing.every((p) => peerConnected(peers, p))) break;
    }
    for (const p of missing) if (peerConnected(peers, p)) reconnected.push(p);
  }

  const offline = missing.filter((p) => !reconnected.includes(p));
  const result: PeerCheck = { hubPubkey: mine, channels: owners.length, connected: owners.length - offline.length, reconnected, offline };
  logEvent('hub.peers_checked', {}, { payLines: result.channels, connected: result.connected, reconnected: reconnected.length, offline: offline.length });
  return result;
}
