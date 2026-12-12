// Shapes of the admin API (/api/admin) and the Inside view API (/api/inside).
// A byte-identical copy lives at app/src/app/inside/judge-api.ts (the screens cannot import from the engine);
// engine/tests/judge/api-copy.test.ts fails if the two differ.
// Types and constants only. No imports, so both sides can use it.
//
// Money: in a coin's smallest unit (1 coin = 100_000_000 units; for CKB these are shannons), plain numbers.
// Pay amounts are in the pay coin (JCoinId). Time: ms since 1970.

/** Same values as contract.ts CoinId. */
export type JCoinId = 'ckb' | 'rusd' | 'cwbtc';
export type JAnswerType = 'yes_no' | 'choice' | 'number' | 'text';
export type JAnswerValue = boolean | number;

/** Browser storage keys. The judge code key is shared with the "screens" part (it reads it when registering). */
export const JUDGE_CODE_STORAGE_KEY = 'blitz.judgeCode';
export const ADMIN_PASSWORD_STORAGE_KEY = 'blitz.adminPassword'; // sessionStorage only: gone when the tab closes
export const JUDGE_CODE_HEADER = 'X-Judge-Code';

export const EXPLORER_BASE = 'https://testnet.explorer.nervos.org';

/** A link to the public CKB testnet explorer. Only made when a real transaction hash or address exists. */
export interface ExplorerLink {
  kind: 'transaction' | 'address';
  label: string;
  url: string;
}

// ---------------------------------------------------------------- judge code

/** GET /api/inside/judge-code/:code (no login needed: the code is the secret). */
export interface JudgeCodeCheckRes {
  valid: boolean;
  /** The code exactly as stored. Save this one, not what was typed. null when not valid. */
  code: string | null;
  label: string | null;
  budget: number;
  used: number;
  left: number;
}

// ---------------------------------------------------------------- inside view (read-only)

export interface SummaryWindow {
  newWorkers: number;
  /** Answers handed in for real tasks (test questions are not counted). */
  tasksAnswered: number;
  paymentsPaid: number;
  totalPaid: number;
  totalFees: number;
  paidByServer: number;
  paidByAi: number;
  /** ms from "payment started" to "settled". null when nothing was paid in this window. */
  medianPayMs: number | null;
  p95PayMs: number | null;
}

/** One step of the sign-up funnel. */
export interface FunnelStep {
  key: 'visit' | 'wallet' | 'test' | 'coins' | 'payline' | 'paid';
  label: string;
  /** People who reached this step (once each). */
  people: number;
  /** Share of the people who made a wallet, 0-100 with one decimal. null for visits and wallet, or no people. */
  percentOfStart: number | null;
  /** Share of the step before, 0-100 with one decimal: where people drop off. null for the first step or none before.
   *  Wallet vs visits is rough: visits are per browser per day, not per person. */
  percentOfPrevious: number | null;
  /** Middle time from the step before to this one. null when nobody reached it. */
  medianMsFromPrevious: number | null;
}
export interface FunnelGroup {
  /** Site visits (one per browser per day) in the window; a rough top of the funnel. */
  visits: number | null;
  steps: FunnelStep[];
}
/** GET /api/inside/funnel?days=7: people who signed up in the last `days` whole UTC days (today included), demo worker left out.
 *  Visits use the same days. */
export interface FunnelRes {
  generatedAt: number;
  days: number;
  all: FunnelGroup;
  /** Came by a worker's invite link. */
  byInvite: FunnelGroup;
  direct: FunnelGroup;
  /** How many people the top inviters brought (no names). */
  topInviterCounts: number[];
}

/** GET /api/inside/summary */
export interface InsideSummaryRes {
  generatedAt: number;
  paused: boolean;
  workers: { total: number; demo: number; judges: number; onlineNow: number; payLinesReady: number; blocked: number };
  tasks: { open: number; askedByAi: number };
  payments: { waiting: number; failed: number };
  allTime: SummaryWindow;
  last24h: SummaryWindow;
}

export interface FeedWorker {
  /** Short wallet id, e.g. "02ab12…9f3c". Never the full id. */
  shortId: string;
  isDemo: boolean;
  isJudge: boolean;
}

export interface FeedItem {
  id: number;
  at: number;
  /** The raw event type, e.g. "payment.paid". */
  type: string;
  /** The same thing in plain words. */
  title: string;
  /** What kind of thing happened, for the coloured dot. */
  tone: 'money' | 'good' | 'bad' | 'info';
  worker: FeedWorker | null;
  payer: 'server' | 'ai' | null;
  /** True when the payer is our own demo AI. */
  aiIsDemo: boolean;
  answerType: JAnswerType | null;
  amount: number | null;
  fee: number | null;
  payMs: number | null;
  /** A short, safe reason (never an answer, a secret or an invoice). */
  detail: string | null;
  links: ExplorerLink[];
}

/** GET /api/inside/feed?after=<event id>&limit=<n>. Newest first. */
export interface InsideFeedRes {
  items: FeedItem[];
  /** Pass this as `after` next time. Stays the same when there is nothing new. */
  lastId: number;
}

/** 'public': a public channel to a Fiber node we do not run, our route to and from the public network. */
export type PayLineKind = 'worker' | 'ai' | 'public' | 'other';

export interface PayLineView {
  shortPeerId: string;
  kind: PayLineKind;
  isDemo: boolean;
  isJudge: boolean;
  /** Plain word: opening | ready | closing | closed | failed | unknown. */
  state: 'opening' | 'ready' | 'closing' | 'closed' | 'failed' | 'unknown';
  /** What the wallet itself calls the state (Fiber's name), for the "under the hood" note. null when read from our records. */
  rawState: string | null;
  /** The coin this pay line is in; null for a token we do not know. Its amounts are in that coin's units. */
  coin: JCoinId | null;
  /** Our server's side / the other side, in the line's coin units. null when our server's wallet could not be asked. */
  ours: number | null;
  theirs: number | null;
  /** Money in payments that are in flight right now. */
  pending: number | null;
  /** Is the other wallet connected to our server right now? null when unknown. */
  connected: boolean | null;
  createdAt: number | null;
  /** 'wallet' = read live from our server's wallet. 'records' = from our database (wallet not reachable). */
  source: 'wallet' | 'records';
  links: ExplorerLink[];
}

/** GET /api/inside/paylines */
export interface InsidePayLinesRes {
  checkedAt: number;
  /** false = "our server's wallet is not reachable"; the list then comes from our records, without balances. */
  walletReachable: boolean;
  message: string | null;
  server: {
    shortId: string;
    /** Full wallet id of our server (public: the worker's wallet needs it to connect). */
    walletId: string;
    version: string | null;
    connectedWallets: number | null;
    links: ExplorerLink[];
  } | null;
  totals: { payLines: number; ready: number; ours: number | null; theirs: number | null };
  payLines: PayLineView[];
}

/** GET /api/inside/watcher */
export interface InsideWatcherRes {
  checkedAt: number;
  reachable: boolean;
  shortId: string | null;
  version: string | null;
  /**
   * true = the safety watcher answered with a different wallet id than our server's wallet, so it is a separate node.
   * false = same id (it is NOT separate). null = could not compare (one of the two did not answer).
   */
  separateFromServer: boolean | null;
  /** Is the door that worker wallets use to reach the watcher set up? */
  doorConfigured: boolean;
  message: string;
  /** Said plainly on the page (PRD feature 11): we run it ourselves. */
  whoRunsIt: string;
}

// ---------------------------------------------------------------- admin

export type AdminTaskKind = 'platform' | 'golden' | 'test';

/** POST /api/admin/tasks */
export interface AdminAddTaskReq {
  /** platform = a normal paid task. golden = a hidden check. test = a test-task question. */
  kind: AdminTaskKind;
  question: string;
  context?: string | null;
  answerType: JAnswerType;
  /** choice only: 2 to 6 options. */
  options?: string[] | null;
  /** Shannons per worker. Left out = our price for this answer type. */
  price?: number | null;
  /** platform only: 1, or 3 for "majority wins". */
  workersNeeded?: number | null;
  /** golden and test only: the right answer. Never leaves the admin API. */
  knownAnswer?: JAnswerValue | null;
}

export interface AdminTask {
  id: string;
  kind: 'platform' | 'ai' | 'golden' | 'test';
  question: string;
  context: string | null;
  answerType: JAnswerType;
  options: string[] | null;
  price: number;
  workersNeeded: number;
  state: string;
  createdAt: number;
  /** Only for golden and test tasks. Admin only. */
  knownAnswer: JAnswerValue | null;
  answers: number;
  payments: number;
  paid: number;
  askedByDemoAi: boolean;
  judgeCodeLabel: string | null;
}
export interface AdminTasksRes {
  tasks: AdminTask[];
  /** Open tasks by kind, so the admin sees at once when test questions or hidden checks run low. */
  open: { platform: number; ai: number; golden: number; test: number };
}
export interface AdminAddTaskRes { task: AdminTask }
export interface AdminCancelTaskRes { task: AdminTask }

/** POST /api/admin/judge-codes */
/** Budgets are in whole pay coins (ConfigRes.coin). */
export interface AdminCreateCodeReq { label: string; budgetCoins: number }
export interface AdminJudgeCode {
  code: string;
  label: string | null;
  budget: number;
  used: number;
  left: number;
  createdAt: number;
  /** Workers who registered with this code. */
  workers: number;
  /** "Be the AI" questions asked with this code. */
  questions: number;
}
export interface AdminCreateCodeRes { code: AdminJudgeCode; link: string }
export interface AdminJudgeCodesRes { codes: AdminJudgeCode[] }
/** POST /api/admin/judge-codes/:code/budget */
export interface AdminSetBudgetReq { budgetCoins: number }

/** GET /api/admin/status, POST /api/admin/pause, POST /api/admin/resume */
export interface AdminStatusRes {
  /** Force-closed money that is not being sent back by itself (engine flows/refund.ts): our team must look. */
  refundsStuck?: number;
  paused: boolean;
  workers: number;
  openTasks: number;
  flagged: number;
  judgeCodes: number;
}

export interface AdminFlagEvent { at: number; reason: string; paymentId: string | null }
export interface AdminFlaggedWorker {
  id: string;
  walletId: string;
  shortId: string;
  address: string;
  isDemo: boolean;
  isJudge: boolean;
  blocked: boolean;
  blockedReason: string | null;
  hiddenChecks: { seen: number; correct: number; percent: number | null };
  paidCount: number;
  paidTotal: number;
  flags: AdminFlagEvent[];
  createdAt: number;
  lastSeenAt: number | null;
  links: ExplorerLink[];
}
export interface AdminFlagsRes { workers: AdminFlaggedWorker[] }
/** POST /api/admin/workers/:id/block */
export interface AdminBlockReq { reason: string }
/** POST /api/admin/workers/:id/unblock */
export interface AdminUnblockReq {
  /** Default true: the hidden-check counters start again from zero, otherwise the very next hidden check blocks the worker again. */
  freshStart?: boolean;
}
export interface AdminWorkerRes { worker: AdminFlaggedWorker }

export interface AdminWalletMoney {
  /** CKB testnet address to send practice money to (top up). null when we could not work it out. */
  address: string | null;
  /** Shannons (CKB) sitting on-chain at that address right now. null when the chain could not be asked. */
  onChain: number | null;
  /** The part of that which is plain CKB, the only part that can fund a new pay line or starting coins. null when unknown. */
  onChainPlain: number | null;
  /** The pay coin held on-chain there, in its units, when it is a token. null for CKB or when unknown. */
  onChainCoin: number | null;
  links: ExplorerLink[];
}

/** GET /api/admin/budget. Read-only numbers: nothing here moves money. */
export interface AdminBudgetRes {
  checkedAt: number;
  walletReachable: boolean;
  message: string | null;
  /** Money already inside pay lines. `ours` is what our server can still pay out through them. */
  payLines: { total: number; ready: number; opening: number; ours: number | null; theirs: number | null };
  /** Our server's wallet: pays for opening new pay lines. */
  serverWallet: AdminWalletMoney;
  /** The wallet that sends starting coins to new workers. */
  startCoinsWallet: AdminWalletMoney & { configured: boolean; sameAsServerWallet: boolean | null };
  startCoinsCkb: number;
  /** What we put into each new pay line, in whole pay coins. */
  payLineCoins: number;
  /** CKB our server locks in each new pay line besides that (all of it for a CKB pay line). */
  payLineCkb: number;
  payCoin: JCoinId;
  /** How many more new workers the on-chain money covers (starting coins + a pay line each). null when unknown. */
  newWorkersCovered: number | null;
  workers: {
    fundedToday: number;
    fundedLast24h: number;
    maxPerDay: number;
    leftToday: number;
    /** Workers who were refused starting coins today because the daily cap was reached. */
    deniedTodayByCap: number;
  };
  /** Pay we owe right now: answers that passed and are not paid yet (our server is the payer). */
  owed: { payments: number; amount: number };
  /** Pay our server still owes in an older coin (PAY_COIN changed). Not paid automatically: see README. */
  owedOtherCoins: { coin: JCoinId; payments: number; amount: number }[];
  judgeCodes: { count: number; reserved: number; used: number; left: number };
}
