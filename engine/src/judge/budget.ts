// Admin: what our server can still pay. Read-only numbers: nothing here moves money.
//  - money inside pay lines (our side): read from our server's wallet with the read-only client;
//  - money on the chain, for opening new pay lines and for starting coins: read from the public CKB RPC;
//  - how many new workers got starting coins today, against the daily cap.
// "Top up" means: send practice money to the addresses shown here (from a faucet or another wallet).
import { config } from '../config.ts';
import { getDb } from '../db.ts';
import { ckbToShannons } from '../util.ts';
import { onChainBalance } from './chain-read.ts';
import { lockScriptOfPrivateKey, sameScript, testnetAddressOf } from './ckb-address.ts';
import { addressLink, compact } from './explorer.ts';
import { hexToNumber, type RpcChannel, type RpcNodeInfo, type RpcScript } from './hub-read.ts';
import type { AdminBudgetRes, AdminWalletMoney } from './judge-api.ts';
import { serverWallet } from './nodes.ts';
import { plainState, WALLET_DOWN_MESSAGE } from './paylines.ts';

const DAY_MS = 86_400_000;
/** "Today" starts at midnight UTC: the same day line the daily cap uses (flows/onboarding.ts, dayStart). */
export const startOfToday = (nowMs: number) => Math.floor(nowMs / DAY_MS) * DAY_MS;

async function walletMoney(lock: RpcScript | null, label: string): Promise<AdminWalletMoney> {
  const address = lock ? testnetAddressOf(lock) : null;
  let onChain: number | null = null;
  if (lock) {
    try {
      onChain = await onChainBalance(lock);
    } catch {
      onChain = null; // the chain could not be asked: say "unknown", never 0
    }
  }
  return { address, onChain, links: compact([addressLink(address, label)]) };
}

export async function adminBudget(nowMs: number): Promise<AdminBudgetRes> {
  const db = getDb();
  const wallet = serverWallet();
  let info: RpcNodeInfo | null = null;
  let channels: RpcChannel[] | null = null;
  try {
    [info, channels] = await Promise.all([wallet.nodeInfo(), wallet.listChannels(false)]);
  } catch {
    info = null;
    channels = null;
  }

  let payLines: AdminBudgetRes['payLines'];
  if (channels) {
    const states = channels.map((c) => ({ c, state: plainState(c.state?.state_name, !!c.failure_detail) }));
    const ready = states.filter((s) => s.state === 'ready');
    payLines = {
      total: channels.length,
      ready: ready.length,
      opening: states.filter((s) => s.state === 'opening').length,
      ours: ready.reduce((sum, s) => sum + hexToNumber(s.c.local_balance), 0),
      theirs: ready.reduce((sum, s) => sum + hexToNumber(s.c.remote_balance), 0),
    };
  } else {
    // Wallet not reachable: counts from our own records, balances unknown.
    const r = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN channel_state NOT IN ('none', 'closed') THEN 1 ELSE 0 END), 0) AS total,
                COALESCE(SUM(CASE WHEN channel_state = 'ready' THEN 1 ELSE 0 END), 0) AS ready,
                COALESCE(SUM(CASE WHEN channel_state = 'opening' THEN 1 ELSE 0 END), 0) AS opening
         FROM workers`,
      )
      .get() as { total: number; ready: number; opening: number };
    payLines = { total: r.total, ready: r.ready, opening: r.opening, ours: null, theirs: null };
  }

  const serverLock = info?.default_funding_lock_script ?? null;
  // Only the public lock script is worked out from the key. The key itself never leaves this line.
  const coinsLock = config.FUNDING_PRIVATE_KEY ? lockScriptOfPrivateKey(config.FUNDING_PRIVATE_KEY) : null;
  const sameWallet = serverLock && coinsLock ? sameScript(serverLock, coinsLock) : null;
  const [serverMoney, coinsMoney] = await Promise.all([
    walletMoney(serverLock, "Our server's wallet on the chain"),
    walletMoney(coinsLock, 'Starting-coins wallet on the chain'),
  ]);

  // A rough count, ignoring network fees: each new worker costs starting coins plus our side of a pay line.
  const startCoins = ckbToShannons(config.START_COINS_CKB);
  const payLine = ckbToShannons(config.WORKER_CHANNEL_CKB);
  let covered: number | null = null;
  if (serverMoney.onChain !== null && coinsMoney.onChain !== null && startCoins > 0 && payLine > 0) {
    covered = sameWallet
      ? Math.floor(serverMoney.onChain / (startCoins + payLine))
      : Math.min(Math.floor(coinsMoney.onChain / startCoins), Math.floor(serverMoney.onChain / payLine));
  }

  const dayStart = startOfToday(nowMs);
  const funded = db
    .prepare(
      // "today" is counted the way the cap counts it: judges have their own budget and do not use up the cap.
      `SELECT COALESCE(SUM(CASE WHEN coins_sent_at >= ? AND judge_code IS NULL AND coins_state IN ('sending', 'sent', 'confirmed') THEN 1 ELSE 0 END), 0) AS today,
              COALESCE(SUM(CASE WHEN coins_sent_at >= ? THEN 1 ELSE 0 END), 0) AS last24h
       FROM workers WHERE coins_sent_at IS NOT NULL`,
    )
    .get(dayStart, nowMs - DAY_MS) as { today: number; last24h: number };
  const denied = db
    .prepare("SELECT COUNT(*) AS n FROM workers WHERE coins_denied_reason = 'daily_cap' AND created_at >= ?")
    .get(dayStart) as { n: number };
  const owed = db
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM payments WHERE payer = 'server' AND state IN ('awaiting_channel', 'awaiting_invoice', 'invoiced', 'paying')")
    .get() as { n: number; amount: number };
  const codes = db
    .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(budget), 0) AS reserved, COALESCE(SUM(used), 0) AS used, COALESCE(SUM(MAX(budget - used, 0)), 0) AS left FROM judge_codes')
    .get() as { n: number; reserved: number; used: number; left: number };

  return {
    checkedAt: nowMs,
    walletReachable: info !== null,
    message: info !== null ? null : WALLET_DOWN_MESSAGE,
    payLines,
    serverWallet: serverMoney,
    startCoinsWallet: { ...coinsMoney, configured: coinsLock !== null, sameAsServerWallet: sameWallet },
    startCoinsCkb: config.START_COINS_CKB,
    payLineCkb: config.WORKER_CHANNEL_CKB,
    newWorkersCovered: covered,
    workers: {
      fundedToday: funded.today,
      fundedLast24h: funded.last24h,
      maxPerDay: config.MAX_NEW_WORKERS_PER_DAY,
      leftToday: Math.max(0, config.MAX_NEW_WORKERS_PER_DAY - funded.today),
      deniedTodayByCap: denied.n,
    },
    owed: { payments: owed.n, amount: owed.amount },
    judgeCodes: { count: codes.n, reserved: codes.reserved, used: codes.used, left: codes.left },
  };
}
