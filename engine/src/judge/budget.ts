// Admin: what our server can still pay. Read-only numbers: nothing here moves money.
//  - money inside pay lines (our side): read from our server's wallet with the read-only client;
//  - money on the chain, for opening new pay lines and for starting coins: read from the public CKB RPC;
//  - how many new workers got starting coins today, against the daily cap.
// "Top up" means: send practice money to the addresses shown here (from a faucet or another wallet).
import { config } from '../config.ts';
import { getDb } from '../db.ts';
import { ckbToShannons } from '../util.ts';
import { onChainBalance, onChainPlainBalance, onChainTokenBalance } from './chain-read.ts';
import { inPayCoin, PAY } from '../coin.ts';
import { UNITS_PER_COIN } from '../contract.ts';
import { lockScriptOfPrivateKey, sameScript, testnetAddressOf } from './ckb-address.ts';
import { addressLink, compact } from './explorer.ts';
import { hexToNumber, type RpcChannel, type RpcNodeInfo, type RpcScript } from './hub-read.ts';
import type { AdminBudgetRes, AdminWalletMoney } from './judge-api.ts';
import { serverWallet } from './nodes.ts';
import { plainState, WALLET_DOWN_MESSAGE } from './paylines.ts';

const DAY_MS = 86_400_000;
/** CKB our side locks in a token pay line (measured in spike/token-test: 185 CKB each side). */
export const TOKEN_LINE_RESERVE_CKB = 185;
/** "Today" starts at midnight UTC: the same day line the daily cap uses (flows/onboarding.ts, dayStart). */
export const startOfToday = (nowMs: number) => Math.floor(nowMs / DAY_MS) * DAY_MS;

async function walletMoney(lock: RpcScript | null, label: string): Promise<AdminWalletMoney> {
  const address = lock ? testnetAddressOf(lock) : null;
  let onChain: number | null = null;
  let onChainPlain: number | null = null;
  let onChainCoin: number | null = null;
  if (lock) {
    // The chain could not be asked: say "unknown", never 0.
    [onChain, onChainPlain, onChainCoin] = await Promise.all([
      onChainBalance(lock).catch(() => null),
      onChainPlainBalance(lock).catch(() => null),
      PAY.udt ? onChainTokenBalance(lock, PAY.udt).catch(() => null) : Promise.resolve(null),
    ]);
  }
  return { address, onChain, onChainPlain, onChainCoin, links: compact([addressLink(address, label)]) };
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
    // Balances are summed for pay lines in the pay coin only; others are counted, not added up.
    const ready = states.filter((s) => s.state === 'ready');
    const readyPay = ready.filter((s) => inPayCoin(s.c));
    payLines = {
      total: channels.length,
      ready: ready.length,
      opening: states.filter((s) => s.state === 'opening').length,
      ours: readyPay.reduce((sum, s) => sum + hexToNumber(s.c.local_balance), 0),
      theirs: readyPay.reduce((sum, s) => sum + hexToNumber(s.c.remote_balance), 0),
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
  // A token pay line costs our server its CKB reserve plus the tokens put in (ckb/fund.rs: a UDT channel's
  // CKB side is its reserved capacity; 185 CKB each in our spike), so both must be covered.
  const startCoins = ckbToShannons(config.START_COINS_CKB);
  const payLine = ckbToShannons(PAY.udt ? TOKEN_LINE_RESERVE_CKB : config.WORKER_CHANNEL_CKB);
  const payLineTokens = PAY.udt ? Math.round(config.WORKER_CHANNEL_COINS * UNITS_PER_COIN) : 0;
  let covered: number | null = null;
  // Plain CKB only: the CKB inside token cells cannot fund a new line (see onChainPlainBalance).
  if (serverMoney.onChainPlain !== null && coinsMoney.onChainPlain !== null && startCoins > 0 && payLine > 0) {
    covered = sameWallet
      ? Math.floor(serverMoney.onChainPlain / (startCoins + payLine))
      : Math.min(Math.floor(coinsMoney.onChainPlain / startCoins), Math.floor(serverMoney.onChainPlain / payLine));
    if (payLineTokens > 0) covered = serverMoney.onChainCoin === null ? null : Math.min(covered, Math.floor(serverMoney.onChainCoin / payLineTokens));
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
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM payments WHERE payer = 'server' AND coin = ? AND state IN ('awaiting_channel', 'awaiting_invoice', 'invoiced', 'paying')")
    .get(PAY.id) as { n: number; amount: number };
  const owedOtherCoins = db
    .prepare(
      `SELECT coin, COUNT(*) AS payments, COALESCE(SUM(amount), 0) AS amount FROM payments
       WHERE payer = 'server' AND coin != ? AND state IN ('awaiting_channel', 'awaiting_invoice', 'invoiced', 'paying') GROUP BY coin ORDER BY coin`,
    )
    .all(PAY.id) as AdminBudgetRes['owedOtherCoins'];
  const codes = db
    .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(budget), 0) AS reserved, COALESCE(SUM(used), 0) AS used, COALESCE(SUM(MAX(budget - used, 0)), 0) AS left FROM judge_codes WHERE coin = ?')
    .get(PAY.id) as { n: number; reserved: number; used: number; left: number };

  return {
    checkedAt: nowMs,
    walletReachable: info !== null,
    message: info !== null ? null : WALLET_DOWN_MESSAGE,
    payLines,
    serverWallet: serverMoney,
    startCoinsWallet: { ...coinsMoney, configured: coinsLock !== null, sameAsServerWallet: sameWallet },
    startCoinsCkb: config.START_COINS_CKB,
    payLineCoins: PAY.udt ? config.WORKER_CHANNEL_COINS : config.WORKER_CHANNEL_CKB,
    payLineCkb: PAY.udt ? TOKEN_LINE_RESERVE_CKB : config.WORKER_CHANNEL_CKB,
    payCoin: PAY.id,
    newWorkersCovered: covered,
    workers: {
      fundedToday: funded.today,
      fundedLast24h: funded.last24h,
      maxPerDay: config.MAX_NEW_WORKERS_PER_DAY,
      leftToday: Math.max(0, config.MAX_NEW_WORKERS_PER_DAY - funded.today),
      deniedTodayByCap: denied.n,
    },
    owed: { payments: owed.n, amount: owed.amount },
    owedOtherCoins,
    judgeCodes: { count: codes.n, reserved: codes.reserved, used: codes.used, left: codes.left },
  };
}
