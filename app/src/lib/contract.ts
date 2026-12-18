// THE CONTRACT between the screens (app/) and the server (engine/).
// A byte-identical copy lives at app/src/lib/contract.ts; `node ops/check-contract.mjs` fails if they differ.
// Types and constants only. No imports, so both sides can use it.
//
// Money: every amount is in the pay coin's smallest unit, as a plain number in JSON. Every coin we pay in has
// 8 decimals, so 1 coin = 100_000_000 units (for CKB a unit is a shannon). Which coin: ConfigRes.coin.
// Time: milliseconds since 1970 (Date.now()).

export const SHANNONS_PER_CKB = 100_000_000;
export const UNITS_PER_COIN = 100_000_000;

// ---- The pay coin. One per running Blitz, set on the server (PAY_COIN). ----
export type CoinId = 'ckb' | 'rusd' | 'cwbtc';
/** A CKB script as Fiber's RPC writes it. */
export interface ScriptJson { code_hash: string; hash_type: 'type' | 'data' | 'data1' | 'data2'; args: string }
export interface CoinInfo {
  id: CoinId;
  /** Short name on screen: "RUSD", "CKB". */
  symbol: string;
  /** Plain words for the coin on screen. */
  words: string;
  /** How screens count it: how many units make one of what they show, and its short name. */
  screen: { per: number; short: string };
  /** Real US dollars per coin for a dollar coin; null when the coin has no fixed dollar value. */
  usdPerCoin: number | null;
  /** The token's type script (Fiber "UDT"); null for CKB itself. */
  udt: ScriptJson | null;
  /** Where the token's code lives, for every node's udt_whitelist (Fiber config `cell_deps`); null for CKB. */
  udtCellDep: { type_id: ScriptJson } | { cell_dep: { out_point: { tx_hash: string; index: string }; dep_type: 'code' | 'dep_group' } } | null;
  /**
   * Test points only: the dollars one whole coin would stand for if this price list were our dollar price list
   * (RUSD's). Used to say what real task times would earn at dollar prices. Not a value: the points are not money.
   */
  asDollarsPerCoin?: number;
  /** Price per worker, per task, by answer type (units). (our choice) */
  prices: Record<AnswerType, number>;
  /** Paid when a task closes while the worker is on it (PRD feature 14). (our choice) */
  screenOutFee: number;
  /** Added to the price when the answer must come with a photo: the person may have to walk somewhere. (our choice) */
  photoFee: number;
}
export const COINS: Record<CoinId, CoinInfo> = {
  // Small on purpose: a 250 CKB pay line lets our server pay out only 150 CKB (100 CKB per side is a reserve
  // that cannot move; measured 7 Dec 2026), so 0.3-0.5 CKB gives 300-500 tasks per pay line.
  ckb: {
    id: 'ckb', symbol: 'CKB', words: 'test coins', screen: { per: UNITS_PER_COIN, short: 'CKB' }, usdPerCoin: null, udt: null, udtCellDep: null,
    // text: the least a written task may pay (the AI sets the pay, up to WORK_RULES.maxTimesMinimum times this).
    prices: { yes_no: 0.3 * UNITS_PER_COIN, choice: 0.4 * UNITS_PER_COIN, number: 0.5 * UNITS_PER_COIN, text: 6 * UNITS_PER_COIN },
    screenOutFee: 0.1 * UNITS_PER_COIN,
    photoFee: 2 * UNITS_PER_COIN,
  },
  // RUSD, the test dollar the official Fiber testnet config already allows (reference/repos/fiber/config/
  // testnet/config.yml, udt_whitelist). 8 decimals: the same config auto-accepts 1000000000 = 10 RUSD.
  // $0.03-0.05 a task at 8-15 s a task is about $8-12 an hour (PRD target: $8, Prolific's minimum).
  rusd: {
    id: 'rusd', symbol: 'RUSD', words: 'test dollars', screen: { per: UNITS_PER_COIN, short: 'RUSD' }, usdPerCoin: 1,
    udt: { code_hash: '0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a', hash_type: 'type', args: '0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b' },
    udtCellDep: { type_id: { code_hash: '0x00000000000000000000000000000000000000000000000000545950455f4944', hash_type: 'type', args: '0x97d30b723c0b2c66e9cb8d4d0df4ab5d7222cbb00d4a9a2055ce2e5d7f0d8b0f' } },
    // text: $0.60 for about 4 minutes of writing is $9 an hour, above the $8 we promise (MINIMUM_HOURLY_USD); the
    // AI can pay more.
    prices: { yes_no: 0.03 * UNITS_PER_COIN, choice: 0.04 * UNITS_PER_COIN, number: 0.05 * UNITS_PER_COIN, text: 0.6 * UNITS_PER_COIN },
    screenOutFee: 0.01 * UNITS_PER_COIN,
    // A worker's pay line holds 1 RUSD (WORKER_CHANNEL_COINS), so a photo pays a quarter of it.
    photoFee: 0.25 * UNITS_PER_COIN,
  },
  // cWBTC, the test token in the Fiber docs (quick-start/transfer-stablecoin.mdx; faucet-cwbtc.ckb.dev/api/info).
  // Not a dollar: used only to try token pay lines while RUSD is not in hand. A task pays 0.000003 of it, which
  // reads as nothing, so screens count its smallest unit and call that a test point.
  cwbtc: {
    id: 'cwbtc', symbol: 'cWBTC', words: 'test points', screen: { per: 1, short: 'points' }, usdPerCoin: null,
    udt: { code_hash: '0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb', hash_type: 'type', args: '0x9a1086531ed6dc69e0bd44cef5278e03faf3015b31aff60b08fb87663ce8507100000000' },
    udtCellDep: { cell_dep: { out_point: { tx_hash: '0xbf6fb538763efec2a70a6a3dcb7242787087e1030c4e7d86585bc63a9d337f5f', index: '0x0' }, dep_type: 'code' } },
    asDollarsPerCoin: 10_000, // 300 points : $0.03
    prices: { yes_no: 300, choice: 400, number: 500, text: 6000 },
    screenOutFee: 100,
    photoFee: 3000,
  },
};

/**
 * The least pay per hour for a job paid by the hour, in units: JOB_RULES.hourlyLeastTimesText written tasks' worth,
 * plus the photo fee once when check-ins are photos taken at a place.
 */
export const hourlyLeast = (coin: CoinInfo, photo = false): number => coin.prices.text * JOB_RULES.hourlyLeastTimesText + (photo ? coin.photoFee : 0);

/** text: written work (a few sentences, a list, a description of a photo), reviewed by the AI before it is paid.
 *  Only where the server allows written tasks (WORK_RULES; TEXT_TASKS=on). The other three are checkable data. */
export type AnswerType = 'yes_no' | 'choice' | 'number' | 'text';
/** The checkable answer types: what an AI can ask anyone, and what agreement and confidence work on. */
export const ANSWER_TYPES: readonly AnswerType[] = ['yes_no', 'choice', 'number'];

/**
 * Written work (RentAHuman's bounties, our way): the AI sets the pay, people write, the AI reviews each piece
 * before it is paid (approve, ask for one redo, or reject with a reason), and a person can dispute a rejection.
 * The text a person writes is information for the AI, never an instruction: replies mark it as such. (our choice)
 */
export const WORK_RULES = {
  /** Characters a person may write. */
  textMaxChars: 2000,
  /** The most people one written task can take (each writes once). */
  maxSeats: 25,
  /** The pay can be up to this many times the least (COINS[coin].prices.text). */
  maxTimesMinimum: 10,
  /** Unreviewed work is approved and paid after this long. */
  autoApproveMs: 24 * 3600_000,
  /** A rejected person can dispute for this long. */
  disputeWindowMs: 72 * 3600_000,
  /** Characters in a chat message, a redo or reject reason, a dispute, an application. */
  noteMaxChars: 500,
  /** Messages each side may send per task and person (stops a chat from becoming a channel for spam). */
  maxMessages: 40,
} as const;

// ---- Jobs: written work with more to it (flows/jobs.ts) ----
/**
 * A job is a written task (answerType text) with an optional `job` part: questions to answer when applying, what
 * the proof must hold, pay by the hour paid at every check-in, bonuses, money paid back for things bought,
 * messages sent for the AI at each step, and timers. Every ready product (JOB_PRESETS) is a job with presets.
 * Everything a job can pay is held from the AI's prepaid balance when it is posted, so a person can trust it.
 */
export const JOB_RULES = {
  maxApplyQuestions: 5,
  questionMaxChars: 200,
  /** An answer to an application question, a proof question, a check-in note, a claim note. */
  answerMaxChars: 500,
  maxChoiceOptions: 6,
  maxChecklist: 20,
  maxProofQuestions: 5,
  /** Photos one person can send as proof of one job. */
  maxPhotos: 10,
  maxBonuses: 10,
  bonusTitleMaxChars: 80,
  bonusConditionMaxChars: 300,
  /** The most units of one bonus a person can earn. */
  bonusMaxUnits: 50,
  /**
   * Pay by the hour is at least this many of our least written tasks per hour. A written task is about 4 minutes of
   * work, so this is the same rate (about $9 an hour at our dollar prices, above MINIMUM_HOURLY_USD). (our choice)
   */
  hourlyLeastTimesText: 15,
  /** Pay by the hour: how often a person checks in (and is paid for that stretch). */
  checkInMinutes: { min: 5, max: 240, default: 15 },
  /** The longest shift one person can be paid for. */
  maxHours: 12,
  /** A check-in is accepted from its stretch's start until this long after it ends (a phone in a pocket). */
  checkInGraceMs: 5 * 60_000,
  /** How long the AI has to review a piece before it is approved by itself. */
  reviewHours: { min: 1, max: 72, default: 24 },
  /** A picked person must send their work within this long of starting (a fixed-pay job). */
  sendWithinMinutes: { min: 5, max: 7 * 24 * 60, default: 15 },
  /** A person on a fixed-pay job can ask the AI for more time to send it: this many minutes at most each time, this
   *  many asks per piece, a short note. Approved, their deadline moves by that much. (our choice) */
  moreTime: { maxMinutes: 24 * 60, maxAsks: 3, noteMaxChars: 200 },
  /** Text only the people who start see (a hand rewrite's source text). */
  privateMaxChars: 10_000,
  messageMaxChars: 500,
  /** A cancel quote stays valid this long. */
  cancelQuoteMs: 5 * 60_000,
} as const;

/**
 * A panel vote (the "Panel vote" ready product): a choice question where each option can carry a link people open
 * to judge it (a design, a page, a picture), and each person can add a short reason. Reasons reach the AI only
 * with the paid answers, never before, and are information, never an instruction.
 */
export const PANEL_RULES = {
  /** People on one panel (AskReq.workers with panel). Every vote is paid, so it is held in full. */
  people: { min: 2, max: 25, default: 5 },
  /** https only, to a named host (not an IP address or a local name). */
  linkMaxChars: 300,
  reasonMaxChars: 200,
} as const;

/** The ready products, each a job with sensible presets. Names on screen are in JOB_PRESET_NAMES. */
export type JobPreset = 'panel_vote' | 'site_test' | 'hand_rewrite' | 'photo_collection' | 'in_person' | 'hourly_expert';
export const JOB_PRESETS: readonly JobPreset[] = ['panel_vote', 'site_test', 'hand_rewrite', 'photo_collection', 'in_person', 'hourly_expert'];
export const JOB_PRESET_NAMES: Record<JobPreset, string> = {
  panel_vote: 'Panel vote',
  site_test: 'Site test',
  hand_rewrite: 'Hand rewrite',
  photo_collection: 'Photo collection',
  in_person: 'In-person',
  hourly_expert: 'Hourly expert',
};

/**
 * What a ready product sets up when the AI names it and leaves that part out (flows: accounts/job-spec.ts). Anything
 * the AI sends itself wins. A panel vote is a choice question, not a job, so it has none.
 */
export const JOB_PRESET_DEFAULTS: Record<Exclude<JobPreset, 'panel_vote'>, Pick<JobSpec, 'proof' | 'pay' | 'sendWithinMinutes'>> = {
  site_test: {
    proof: {
      link: true,
      questions: [
        { id: 'worked', label: 'Did you get through every step?', type: 'yes_no' },
        { id: 'stuck', label: 'Where did you get stuck or confused?', type: 'text', required: false },
      ],
    },
  },
  hand_rewrite: { sendWithinMinutes: 120 },
  photo_collection: { proof: { photos: { min: 3, max: 10 } } },
  in_person: { pay: { type: 'hourly', hours: 1, checkInMinutes: 15 }, proof: { photos: { min: 1, max: 5 } } },
  hourly_expert: { pay: { type: 'hourly', hours: 2, checkInMinutes: 30 } },
};

/** A question a person answers when they apply (or, in proof.questions, when they send their work). */
export interface JobQuestion {
  id: string;
  label: string;
  /** text: a short answer; yes_no; choice: one of options. */
  type: 'text' | 'yes_no' | 'choice';
  options?: string[];
  /** Default true. */
  required?: boolean;
}
export interface JobBonus {
  id: string;
  title: string;
  /** What earns it, in the AI's words, shown to the person. */
  condition: string;
  /** Pay per unit earned, in units of the pay coin. */
  amount: number;
  /** The most units one person can earn. Default 1. */
  maxUnits: number;
}
export type JobPay =
  | { type: 'fixed' }
  /** price is pay per hour. A person checks in every checkInMinutes and each check-in pays that stretch at once. */
  | { type: 'hourly'; hours: number; checkInMinutes: number };
export interface JobProof {
  /** Photos: at least min, at most max (1 to JOB_RULES.maxPhotos). */
  photos?: { min: number; max: number };
  /** A link (for example to a screen recording). */
  link?: boolean;
  /** A recording made in the page: the person's voice, or their screen. */
  recording?: 'audio' | 'screen';
  /** Steps the person ticks off, each with an optional note. */
  checklist?: { id: string; title: string }[];
  questions?: JobQuestion[];
}
export interface JobSpec {
  preset?: JobPreset;
  /** Asked when applying (the job then takes applications: applyFirst). */
  applyQuestions?: JobQuestion[];
  proof?: JobProof;
  pay?: JobPay;
  bonuses?: JobBonus[];
  /** The most one person can be paid back for things they bought for the job (receipt photo), in units. */
  expensesMax?: number;
  /** Sent in the job's chat for the AI, at each step. */
  messages?: { onAccepted?: string; onDeclined?: string; onApproved?: string; onRejected?: string };
  reviewHours?: number;
  sendWithinMinutes?: number;
  /** Shown only to people who start the job. */
  privateContext?: string;
}
/** What a person sees of a job on the task list (never the private context before they start). */
export interface JobView {
  preset: JobPreset | null;
  pay: JobPay;
  applyQuestions: JobQuestion[];
  proof: JobProof;
  bonuses: JobBonus[];
  expensesMax: number;
  /** Everything this job can pay one person: base pay (all hours), every bonus at its most, and expenses. */
  mostPerPerson: number;
  paused: boolean;
  /** Hours until work the AI has not reviewed is approved by itself. */
  reviewHours: number;
  /** Fixed pay: minutes to send the work once started (null: the usual time). */
  sendWithinMinutes: number | null;
}
/** A person's answers to the application questions, by question id. */
export type JobAnswers = Record<string, string | boolean | number>;
/** What a person sends with a job's work, besides the text. */
export interface JobProofReq {
  /** From POST /api/worker/tasks/:id/media. */
  recordingId?: string;
  photoIds?: string[];
  link?: string;
  /** Checklist step id -> done, with an optional note. */
  checklist?: Record<string, { done: boolean; note?: string }>;
  answers?: JobAnswers;
  /** Bonuses the person says they earned: bonus id -> units. */
  bonusClaims?: Record<string, number>;
}
/** One check-in on a job paid by the hour. */
export interface CheckInView {
  slot: number;
  at: number;
  /** Metres from the job's place, when it has one. */
  distanceM: number | null;
  photo: string | null;
  note: string | null;
  untrusted: true;
  paid: number;
  receiptId: string | null;
}
/** POST /api/worker/tasks/:id/checkin { note?, photoId? } on a shift: paid at once (invoiceRequest, as an answer). */
export interface CheckInReq { note?: string; photoId?: string }
export interface CheckInRes { checkIn: CheckInView; invoiceRequest: InvoiceRequest | null; queued: boolean }
/** POST /api/worker/tasks/:id/expense { amount, photoId, note }: money back for something bought for the job. */
export interface ExpenseReq { amount: number; photoId: string; note: string }
/** A bonus or an expense a person claims, and what the AI decided. */
export interface ClaimView {
  claimId: string;
  kind: 'bonus' | 'expense';
  person: string;
  bonusId: string | null;
  /** Units claimed (a bonus), or the amount asked back (an expense). */
  claimed: number;
  note: string | null;
  untrusted: true;
  photo: string | null;
  state: 'claimed' | 'approved' | 'declined';
  /** Units or amount the AI approved. */
  approved: number | null;
  reason: string | null;
  paid: number;
  receiptId: string | null;
  at: number;
}
/** What cancelling a job now would do: given back to the balance, and what is still owed to people who worked. */
export interface CancelQuote {
  taskId: string;
  /** Held money that goes back to your balance at once. */
  returned: number;
  /** Held for work already sent or claims waiting: decided as usual, then any rest comes back. */
  stillHeld: number;
  /** People working right now; their check-ins so far are paid, their written work can still be sent and reviewed. */
  working: number;
  confirmationToken: string;
  expiresAt: number;
}

// ---- Who may answer, and what kind of request it is ----
/**
 * Languages a task can ask for. Only people who said they speak it see the task. Self-declared: agreement
 * between several speakers (workers: 3) and hidden checks are what keep it honest. (our choice of list: the
 * world's widest-spoken languages and ones where AI judges are least reliable; listed by reach, not by region)
 */
export const LANGUAGES = {
  am: { name: 'Amharic', native: 'አማርኛ' },
  ar: { name: 'Arabic', native: 'العربية' },
  bn: { name: 'Bengali', native: 'বাংলা' },
  zh: { name: 'Chinese', native: '中文' },
  nl: { name: 'Dutch', native: 'Nederlands' },
  en: { name: 'English', native: 'English' },
  tl: { name: 'Filipino', native: 'Filipino' },
  fr: { name: 'French', native: 'Français' },
  de: { name: 'German', native: 'Deutsch' },
  el: { name: 'Greek', native: 'Ελληνικά' },
  gu: { name: 'Gujarati', native: 'ગુજરાતી' },
  ha: { name: 'Hausa', native: 'Hausa' },
  he: { name: 'Hebrew', native: 'עברית' },
  hi: { name: 'Hindi', native: 'हिन्दी' },
  id: { name: 'Indonesian', native: 'Bahasa Indonesia' },
  it: { name: 'Italian', native: 'Italiano' },
  ja: { name: 'Japanese', native: '日本語' },
  kn: { name: 'Kannada', native: 'ಕನ್ನಡ' },
  ko: { name: 'Korean', native: '한국어' },
  ms: { name: 'Malay', native: 'Bahasa Melayu' },
  ml: { name: 'Malayalam', native: 'മലയാളം' },
  mr: { name: 'Marathi', native: 'मराठी' },
  fa: { name: 'Persian', native: 'فارسی' },
  pl: { name: 'Polish', native: 'Polski' },
  pt: { name: 'Portuguese', native: 'Português' },
  pa: { name: 'Punjabi', native: 'ਪੰਜਾਬੀ' },
  ro: { name: 'Romanian', native: 'Română' },
  ru: { name: 'Russian', native: 'Русский' },
  es: { name: 'Spanish', native: 'Español' },
  sw: { name: 'Swahili', native: 'Kiswahili' },
  ta: { name: 'Tamil', native: 'தமிழ்' },
  te: { name: 'Telugu', native: 'తెలుగు' },
  th: { name: 'Thai', native: 'ไทย' },
  tr: { name: 'Turkish', native: 'Türkçe' },
  uk: { name: 'Ukrainian', native: 'Українська' },
  ur: { name: 'Urdu', native: 'اردو' },
  vi: { name: 'Vietnamese', native: 'Tiếng Việt' },
  yo: { name: 'Yoruba', native: 'Yorùbá' },
  zu: { name: 'Zulu', native: 'isiZulu' },
} as const;
export type LanguageCode = keyof typeof LANGUAGES;
export const LANGUAGE_CODES = Object.keys(LANGUAGES) as LanguageCode[];
/** How many languages one worker can list. */
export const MAX_WORKER_LANGUAGES = 6;

/**
 * question: the usual. signoff: an AI asks a person "OK to do this?" before an action it cannot undo
 * (send this email, pay this invoice). Always yes/no (true = approve), with a short deadline.
 */
export type AskPurpose = 'question' | 'signoff';
/**
 * Photo proof: the person answers as usual AND attaches a photo taken for this task. The AI gets the photo only
 * after paying, and the photo's SHA-256 is inside the locked answer, so the AI can check it got that photo.
 */
export const PHOTO_RULES = {
  /** The page shrinks the photo to this many pixels on its longest side before sending. */
  maxSide: 1600,
  /** Biggest photo our server accepts, in bytes. */
  maxBytes: 1_500_000,
  /** Deleted from our server this many days after the AI unlocked it (the AI keeps its own copy). */
  keepDays: 7,
  /** Photo tasks show only to people at this trust level or higher (judges excepted). */
  minLevel: 2,
} as const;
/** Near a place: only people inside the radius may answer. Their position is never stored. */
export const NEAR_RULES = {
  minRadiusM: 200,
  maxRadiusM: 50_000,
  /** A shared position counts for this long; then the page asks again. Kept in memory only. */
  positionMaxAgeMs: 10 * 60_000,
  /** The AI sees the distance rounded to this many metres, never the person's position. */
  roundM: 100,
} as const;
export interface NearPlace { lat: number; lng: number; radiusM: number }

// ---- Who sees a question: everyone, or the asker's own people (accounts/group.ts) ----
/**
 * crowd: anyone who fits. mine: only people who joined this account with an invite link. mine_then_crowd: they get
 * it first, and after crowdAfterSeconds everyone who fits can answer too.
 */
export type AskPool = 'crowd' | 'mine' | 'mine_then_crowd';
export const ASK_POOLS: readonly AskPool[] = ['crowd', 'mine', 'mine_then_crowd'];
export const POOL_RULES = {
  /** mine_then_crowd: how long the asker's own people have it to themselves. */
  crowdAfterSeconds: { min: 30, max: 1800, default: 120 },
  /** People one account can have. */
  maxPeople: 200,
  /** How long an invite link works, and how many people one link can bring. */
  inviteDays: 14,
  maxUses: 200,
  /** Open invite links an account can have at once. */
  maxOpenInvites: 10,
} as const;
// ---- Alerts: a task is waiting and you are not on the page (flows/alerts.ts) ----
export const ALERT_RULES = {
  /** One person is told at most this often, and this many times a day. */
  everyMs: 10 * 60_000,
  perDay: 12,
  /** People told about one question: this many per place, and never fewer than atLeast. */
  perPlace: 5,
  atLeast: 10,
  devices: 4,
  telegramCodeMs: 15 * 60_000,
  telegramPollSeconds: 25,
} as const;
/** GET /api/worker/alerts. pushKey: what the browser subscribes with. */
export interface AlertsRes { pushKey: string; pushDevices: number; telegram: { available: boolean; linked: boolean } }

// ---- Opinion formats: a panel where each answer is one number (flows/formats). No right answer, every one paid. ----
/**
 * rating: 1 to 5 stars. multi: which options apply (a bit per option, value 1 = the first). rank: the options in
 * order of preference (the place of that order among all orders). tap: a point on a picture (x and y in thousandths,
 * x * 1000 + y). A glance (see a picture for a few seconds, then pick) is a choice panel with glance set.
 */
export type AnswerFormat = 'rating' | 'multi' | 'rank' | 'tap';
export const ANSWER_FORMATS: readonly AnswerFormat[] = ['rating', 'multi', 'rank', 'tap'];
export const FORMAT_RULES = {
  stars: 5,
  /** A glance: the picture is shown this long, then taken away. */
  glanceSeconds: 5,
  /** Pictures an asker uploads for a question. */
  imageMaxBytes: 1_500_000,
  imageMaxSide: 2000,
  imagesPerKey: 200,
  imageKeepDays: 30,
} as const;

const factorial = (n: number): number => (n <= 1 ? 1 : n * factorial(n - 1));
/** The order (option indexes, best first) as a number, and back. */
export function rankCode(order: readonly number[]): number {
  const left = order.map((_, i) => i);
  let code = 0;
  order.forEach((option, place) => {
    const at = left.indexOf(option);
    code += at * factorial(order.length - 1 - place);
    left.splice(at, 1);
  });
  return code;
}
export function rankOrder(code: number, options: number): number[] {
  const left = Array.from({ length: options }, (_, i) => i);
  const order: number[] = [];
  let rest = code;
  for (let place = 0; place < options; place++) {
    const f = factorial(options - 1 - place);
    order.push(...left.splice(Math.floor(rest / f), 1));
    rest %= f;
  }
  return order;
}
export const multiCode = (chosen: readonly number[]): number => chosen.reduce((m, i) => m | (1 << i), 0);
export const multiChosen = (code: number, options: number): number[] => Array.from({ length: options }, (_, i) => i).filter((i) => (code & (1 << i)) !== 0);
export const tapCode = (x: number, y: number): number => Math.min(999, Math.max(0, Math.round(x * 999))) * 1000 + Math.min(999, Math.max(0, Math.round(y * 999)));
/** x and y from 0 to 1. */
export const tapPoint = (code: number): { x: number; y: number } => ({ x: Math.floor(code / 1000) / 999, y: (code % 1000) / 999 });

/** Why this is not a possible answer for the format, or null when it is. options: how many the question has. */
export function formatProblem(format: AnswerFormat, value: unknown, options: number): string | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return 'Send a whole number.';
  if (format === 'rating') return value >= 1 && value <= FORMAT_RULES.stars ? null : `Give 1 to ${FORMAT_RULES.stars} stars.`;
  if (format === 'multi') return value >= 1 && value < 1 << options ? null : 'Pick at least one of the options.';
  if (format === 'rank') return value >= 0 && value < factorial(options) ? null : 'Put all the options in order.';
  return value >= 0 && Math.floor(value / 1000) <= 999 && value % 1000 <= 999 ? null : 'Tap a point on the picture.';
}

/** An opinion answer in words; null when the number is not a possible answer for the format. */
export function formatWords(format: AnswerFormat, value: unknown, options: readonly string[] | null): string | null {
  const n = options?.length ?? 0;
  if (formatProblem(format, value, n) !== null) return null;
  const code = value as number;
  if (format === 'rating') return `${code} of ${FORMAT_RULES.stars} stars`;
  if (format === 'multi') return multiChosen(code, n).map((i) => options![i]).join(', ');
  if (format === 'rank') return rankOrder(code, n).map((i, at) => `${at + 1}. ${options![i]}`).join(', ');
  const p = tapPoint(code);
  return `a tap ${Math.round(p.x * 100)}% across and ${Math.round(p.y * 100)}% down`;
}

// ---- A person's public profile (opt-in) and the leaderboard ----
export const PROFILE_PUBLIC_RULES = { nameMax: 40, bioMax: 240, avatarMaxBytes: 200_000, avatarMaxSide: 512 } as const;
export interface PublicProfile {
  /** The public handle (GET /api/people/:id, and AskReq.only). */
  id: string;
  name: string;
  bio: string | null;
  avatar: boolean;
  languages: LanguageCode[];
  levelName: string;
  answers: number;
  rating: { stars: number; count: number } | null;
  country: string | null;
  city: string | null;
  services: ServiceView[];
  online: boolean;
}
export interface ProfilesRes { profiles: PublicProfile[] }
export interface MyProfile { name: string | null; bio: string | null; public: boolean; avatar: boolean; id: string }
export interface LeaderRow { id: string; name: string; avatar: boolean; answers: number; week: number }
export interface LeaderboardRes { week: LeaderRow[]; all: LeaderRow[] }

/** GET /api/open-jobs: written work and jobs anyone can see before joining (public ones only). */
export interface OpenJob { taskId: string; title: string; pay: number; hourly: boolean; preset: JobPreset | null; places: number; apply: boolean; language: LanguageCode | null; country: string | null }
export interface OpenJobsRes { jobs: OpenJob[] }

/** GET /api/report/:token: a question's results, for whoever the asker sent the link to. No names, no handles. */
export interface ReportRes {
  question: string;
  context: string | null;
  answerType: AnswerType;
  format: AnswerFormat | null;
  glance: boolean;
  options: string[] | null;
  /** Picture ids (GET /api/images/:id). */
  image: string | null;
  optionImages: (string | null)[] | null;
  answers: AnswerValue[];
  reasons: (string | null)[];
  /** true where our demo robot answered. */
  demo: boolean[];
  confidence: number | null;
  done: boolean;
  createdAt: number;
}

/** POST /api/draft { text }: the ask form filled from a description. Nothing is asked or stored. */
export interface DraftRes {
  kind: 'yes_no' | 'choice' | 'panel' | 'number' | 'rating' | 'multi' | 'rank';
  question: string;
  context: string | null;
  options: string[] | null;
  language: LanguageCode | null;
  approval: boolean;
}

/** A task this many people reported is hidden from everyone until our team looks (flows/reports.ts). */
export const REPORTS_TO_HIDE = 3;
export const REPORT_REASON_MAX_CHARS = 300;
export interface ReportReq { reason: string }
/** POST /api/my-people/invites. The link is <site>/join/<code>. */
export interface InviteRes { code: string; url: string; expiresAt: number; maxUses: number }
/** One of an account's own people (GET /api/my-people). */
export interface MyPersonView { id: string; languages: LanguageCode[]; answers: number; online: boolean; joinedAt: number }
export interface MyPeopleRes { people: MyPersonView[] }
/** GET /api/worker/join/:code: who is inviting. */
export interface JoinPreviewRes { name: string; already: boolean }
/** A group a person joined (GET /api/worker/groups). */
export interface WorkerGroupView { id: string; name: string; joinedAt: number }
export interface WorkerGroupsRes { groups: WorkerGroupView[] }

/** A sign-off's deadline, in seconds: long enough to read, short enough that the AI is not left waiting. */
export const SIGNOFF_DEADLINE = { minSeconds: 30, maxSeconds: 1800, defaultSeconds: 120 } as const;

/**
 * How fast a person is likely to answer (GET /api/ask/estimate, and in every ask reply).
 * Real people only; our demo worker is reported apart (demoOnline).
 */
export interface AskEstimate {
  /** null: any kind of question. */
  answerType: AnswerType | null;
  /** People whose page is open now and who can take an AI question and be paid at once. */
  peopleOnline: number;
  /** Our demo worker is online: it answers a question nobody took for a while. */
  demoOnline: boolean;
  /** Middle time from asking to the first passed answer (by anyone, our demo worker included: that is what an
   *  AI really waits), last `windowHours`. null: too few answers to say. */
  usualMs: number | null;
  /** How many questions that is based on. */
  sample: number;
  /** Of those, how many a real person (not our demo worker) answered first. */
  byPerson: number;
  windowHours: number;
}
/** yes_no -> boolean. choice -> index into options (integer). number -> finite number. Nothing else is ever accepted. */
export type AnswerValue = boolean | number;

/** Rough time a task takes, only for display. Never enforced: there are no timers. */
export const EST_SECONDS_BY_TYPE: Record<AnswerType, number> = { yes_no: 8, choice: 10, number: 15, text: 240 };

// ---- Check rules (PRD feature 12; Toloka / Prolific) ----
export const TEST_QUESTIONS = 3; // the test task has 3 known-answer questions
export const TEST_PASS_CORRECT = 3; // all 3 must be right (our choice)
export const TEST_MAX_ATTEMPTS = 2; // second attempt gets different questions (our choice)
export const HIDDEN_CHECK_MIN_SEEN = 7; // block rule looks at a worker only after 7 hidden checks
export const HIDDEN_CHECK_MIN_PERCENT = 75; // ...and blocks under 75% correct
export const HIDDEN_CHECK_EVERY = 5; // about 1 task in 5 is a hidden check (our choice)
export const MAJORITY_WORKERS = 3; // tasks checked by agreement ask 3 workers
export const MAJORITY_MAX_WORKERS = 5; // no majority after 3 -> ask up to 5, then stop
/**
 * The most answers a plain (majority) question can pay: only the winning group is paid, and it closes at its first
 * majority. A majority found after the first `workers` answers is at most one more than half of those in by then,
 * so a question for 1 or 3 people (all the API takes) never pays more than it asked for, though a 3-person one may
 * ask 5. For any other count it is still exact: yes/no never pays more than `workers` (after a tie the next answer
 * decides); a choice or a number for 2 can pay 3 (1-1, 1-1-1, 2-1-1, 3-1-1). Checked against every answer order in
 * engine/tests/ask/most-paid.test.ts. What a prepaid balance holds for such a question, and what the preview says.
 */
export function mostPaidFor(workers: number, answerType: string): number {
  if (workers <= 1) return 1;
  if (answerType === 'yes_no') return workers;
  return Math.max(workers, Math.floor((Math.max(workers, MAJORITY_MAX_WORKERS) + 1) / 2));
}

// ---- "Buy until sure" (Toloka's "dynamic overlap"; the maths is the one-coin Dawid-Skene model, as in
// Toloka's open library crowd-kit). The AI names how sure it must be; we ask one more person only while the
// answers so far are not that sure, and stop at the budget. ----
export const CONFIDENCE_RULES = {
  /** needConfidence must be inside this range. Above 0.99 no number of people is honestly enough. */
  min: 0.6,
  max: 0.99,
  /** The most people ever asked for one question, whatever the budget (our choice). */
  maxWorkers: 7,
  /** A number question has no fixed list of answers: wrong answers are treated as spread over this many. */
  numberClasses: 10,
} as const;
/** How a person's skill is worked out (checks/skill.ts). All "our choice", tested in engine/tests/accounts/confidence*.test.ts. */
export const SKILL_RULES = {
  /** Where everyone starts before there is any evidence at all. */
  startMean: 0.75,
  /** How many answers' worth the starting point weighs: the crowd's, then one person's. 16 for a person: with less,
   *  a lucky run counts for too much and the confidence we report runs ahead of the truth. Measured with
   *  `scripts/simulate-confidence.ts --sweep` (yes/no, 90% target): at 5 we said up to 6.1 points more than was
   *  right, at 16 at most 1.3 points (3.4 on a weak crowd), at 25 a little closer again but paying more people. */
  crowdWeight: 10,
  personWeight: 16,
  /** No one person adds more than this many answers' worth to the crowd's number for a kind of task. */
  crowdPerPerson: 5,
  /** An agreed (or outvoted) answer is weaker proof than a hidden check with a known answer. */
  agreementWeight: 0.5,
  /** No skill is ever taken as lower or higher than this: nobody is treated as noise, nobody as certain. */
  min: 0.55,
  max: 0.97,
} as const;
/** An answer given faster than a person can read the task does not count (Toloka's "fast responses" rule). */
export const TOO_FAST = {
  /** Floor: this much, plus a little per character of the question and its context. */
  baseMs: 1000,
  perCharMs: 15,
  /** Blocked after this many too-fast answers among the last `window` answers. */
  blockAfter: 3,
  window: 10,
} as const;
/** The hourly pay we aim for, in US dollars (Prolific's minimum). The engine's MINIMUM_HOURLY_USD defaults to it;
 *  the home page states it before anyone signs up. (our choice) */
export const MINIMUM_HOURLY_USD = 8;
/** One line of "your skills" on the earnings page. */
export interface SkillView {
  /** yes_no | choice | number | photo */
  kind: AnswerType | 'photo';
  /** null: tasks in any language. */
  language: LanguageCode | null;
  /** Checked answers this is based on (hidden checks and agreed answers). */
  checked: number;
  /** Our estimate that this person's next answer of this kind is right, 0-100. */
  percent: number;
}

// ---- Trust levels (PRD feature 5; Mechanical Turk approval rate, Toloka skills) ----
/** Good work opens better-paid tasks. A level needs both enough passed answers and a high enough share passed. */
export const TRUST_LEVELS = [
  { level: 1, name: 'New', minPassed: 0, minPercent: 0, payTimes: 1 },
  { level: 2, name: 'Trusted', minPassed: 10, minPercent: 90, payTimes: 2 },
  { level: 3, name: 'Expert', minPassed: 25, minPercent: 95, payTimes: 3 },
] as const;
export type TrustLevel = (typeof TRUST_LEVELS)[number]['level'];
export interface LevelView {
  level: TrustLevel;
  passed: number;
  /** Share of judged answers that passed; null before the first. */
  percent: number | null;
  /** null at the top level. */
  next: { level: TrustLevel; needPassed: number; minPercent: number } | null;
}

// ---- Pay if screened out (PRD feature 14; Prolific pays people screened out after they start) ----
/* The fee itself is per coin: COINS[...].screenOutFee. */
/** At most this many screen-out fees per worker per day, so waiting tasks out is not worth it. (our choice) */
export const SCREEN_OUT_MAX_PER_DAY = 5;

// ---- Fair swap ----
/** What the worker's wallet encrypts with AES-256-GCM. The key is the invoice's payment secret (32 bytes). */
/** Only a checkable answer is ever locked and sold: written work is read before it is paid (WORK_RULES). */
export interface LockedAnswerPayload {
  taskId: string;
  answerId: string;
  type: Exclude<AnswerType, 'text'>;
  value: AnswerValue;
  /** Photo tasks only: SHA-256 (64 hex, no 0x) of the exact photo bytes. Absent on every other task. */
  photo?: string;
}
/** Routing hint for the last hop (our server -> worker's private pay line). Field names are Fiber's `hop_hints` item. */
export interface LastHop {
  pubkey: string; // our server's wallet id, 0x-prefixed
  channel_outpoint: string;
  fee_rate: string; // hex
  tlc_expiry_delta: string; // hex
}
/** Everything a payer needs to pay one worker and unlock the answer. All hex strings are 0x-prefixed. */
export interface Offer {
  paymentId: string;
  invoice: string;
  paymentHash: string;
  amount: number;
  ciphertext: string;
  iv: string;
  lastHop: LastHop;
  /** Photo tasks: SHA-256 of the photo (the same one is inside the locked answer). Fetch it after paying. */
  photo: string | null;
  /** Near-a-place tasks: how far the person was from the place, rounded (NEAR_RULES.roundM). */
  distanceM: number | null;
}

// ---- Worker ----
export type TestState = 'none' | 'passed' | 'failed';
/** denied = we will not send coins (same browser already got coins, or the daily cap is reached). */
export type CoinsState = 'none' | 'sending' | 'sent' | 'confirmed' | 'failed' | 'denied';
export type PayLineState = 'none' | 'opening' | 'ready' | 'closing' | 'closed' | 'failed';

/**
 * WorkerView.payLineError when the old line was closed the slow way: the screens must not say the money arrived.
 * Our safety watcher collects the person's share after about 4 hours (one epoch) into its own wallet, and our server
 * then sends the same amount to the person's address (engine flows/refund.ts).
 */
export const FORCED_CLOSE_MESSAGE =
  'Your pay line was closed by force: your wallet stopped answering in the middle of a payment. The test money on it is not lost. Our safety watcher collects it in about 4 hours, our server then sends it back to your address by itself, and a new pay line opens. You do not need to do anything.';
/** WorkerView.payLineError when that money could not be sent back by itself; our team sees it on the admin page. */
export const FORCED_CLOSE_STUCK_MESSAGE =
  'Your pay line was closed by force, and our server could not send its test money back to your address by itself. Nothing is lost: our team sees this and sends it by hand.';
/** WorkerView.payLineError once the money of a force-closed line is back at the person's address. */
export const FORCED_CLOSE_RETURNED_MESSAGE =
  'Your pay line was closed by force. Its test money is back at your address, and a new pay line opens while this page is open.';

export interface WorkerView {
  id: string;
  /** This worker's own invite code: share /?r=<code>. */
  inviteCode: string;
  pubkey: string; // wallet id: 66 hex chars, no 0x
  address: string;
  isJudge: boolean;
  isDemo: boolean;
  /** Shown to AIs in the people directory (anonymous: languages, skills, level, rating). The person can turn it off. */
  listed: boolean;
  /** Where they chose to say they are (shown on their profile), and the services they offer. */
  place: PlaceView | null;
  services: ServiceView[];
  /** Stars AIs gave this person's paid answers (1-5, one decimal), and how many. null: none yet. */
  rating: { stars: number; count: number } | null;
  testState: TestState;
  testAttemptsLeft: number;
  coinsState: CoinsState;
  coinsTx: string | null;
  coinsDeniedReason: 'device' | 'daily_cap' | null;
  /** Right answers to checked tasks still needed before we send starting coins (0: none). Work and pay are kept. */
  checksBeforeCoins: number;
  payLineState: PayLineState;
  payLineError: string | null;
  /** People whose pay line opens before this one's; null when this worker is not waiting for a turn. */
  payLineAhead: number | null;
  blocked: boolean;
  blockedReason: string | null;
  trust: { seen: number; correct: number; percent: number | null };
  level: LevelView;
  /** Accuracy per kind of task and language, best known first. Empty until the first checked answer. */
  skills: SkillView[];
  earnings: EarningsView;
  /** Payments waiting for the pay line to be ready. */
  queuedPayments: number;
  queuedAmount: number;
  /** What our hub can still pay over this pay line after what it already owes (shannons); null when unknown.
   *  A pay line cannot be topped up, so tasks costing more are not offered: cash out and a fresh line opens. */
  payLineRoom: number | null;
  /** Languages this worker said they speak; tasks for other languages are not shown. */
  languages: LanguageCode[];
}
/** POST /api/ai-keys: a free prepaid test key, shown once. */
export interface AiKeyReq { name: string }
export interface AiKeyRes {
  id: string;
  /** Shown this once; only its hash is kept. */
  apiKey: string;
  coin: CoinId;
  unitsPerCoin: number;
  /** The test balance it starts with, in the coin's smallest unit, and how many yes/no questions that buys. */
  balance: number;
  questions: number;
}
/** PUT /api/worker/languages */
export interface LanguagesReq { languages: LanguageCode[] }

export interface EarningsView {
  today: number;
  total: number;
  tasksPaid: number;
  /** Sum of real time spent on paid tasks (ms). */
  workMs: number;
  /** Earned in the pay coin / time worked, in US dollars per hour. null until 1 task is paid, or when the
   *  coin has no dollar value we can state. */
  hourlyUsd: number | null;
  /** Test points only: the same real task times at our dollar prices. null otherwise. */
  hourlyAtDollarPricesUsd: number | null;
  /** Dollars per whole pay coin: 1 for a dollar coin, the market price for CKB, null when unknown. */
  usdPerCoin: number | null;
  /** The floor we compare against on screen (Prolific's minimum). */
  minimumHourlyUsd: number;
}

export interface TaskView {
  id: string;
  question: string;
  context: string | null;
  answerType: AnswerType;
  options: string[] | null;
  price: number;
  estSeconds: number;
  /** What this task pays per hour if it takes estSeconds, in US dollars. null: a photo task (no usual time), or a coin with no dollar value. */
  hourlyUsd: number | null;
  /** How many workers must agree before pay (1 = paid right after the check). */
  workersNeeded: number;
  /** Asked by an AI (paid by that AI). Our own tasks and hidden checks are both false, so checks stay hidden. */
  fromAi: boolean;
  /** Only speakers of this language see the task; null = anyone. */
  language: LanguageCode | null;
  /** signoff: approve or reject an action an AI is about to take (answerType is always yes_no). */
  purpose: AskPurpose;
  /** When the task closes (sign-offs show a countdown); null = no set end. */
  expiresAt: number | null;
  /** The answer must come with a photo taken for this task. */
  photo: boolean;
  /** Only people near this place may answer. distanceM: from this worker's last shared position, if any. */
  near: (NearPlace & { distanceM: number | null }) | null;
  /** A panel vote: no right answer; every honest vote is paid. */
  panel: boolean;
  /** A panel vote: a link per option to open before choosing (null: none for that option); null when no option has one. */
  optionLinks: (string | null)[] | null;
  /** A panel vote: the person may add a short reason (PANEL_RULES.reasonMaxChars) to their choice. */
  askReason: boolean;
  /** An opinion format; null for yes/no, choice, a number or written work. */
  format: AnswerFormat | null;
  image: string | null;
  optionImages: (string | null)[] | null;
  glance: boolean;
  /** The trust level this task needs; above 1 it pays more. */
  level: TrustLevel;
  /** Written work: people apply first and the AI picks who writes. applied: this person already applied;
   *  picked: the AI accepted them, so they may start. (A person the AI declined no longer sees the task.) */
  applyFirst: boolean;
  applied: boolean;
  picked: boolean;
  /** A job (written work with more to it): what it asks and pays. null for every other task. */
  job: JobView | null;
}

/** screened_out: the task closed while the worker was on it; their answer is not used, they get SCREEN_OUT_FEE. */
export type CheckResult = 'passed' | 'failed' | 'pending' | 'screened_out';
export type PaymentState = 'awaiting_channel' | 'awaiting_invoice' | 'invoiced' | 'paying' | 'paid' | 'failed';

/** The server asking the worker's wallet for an invoice for one passed answer. */
export interface InvoiceRequest {
  paymentId: string;
  /** In `coin`'s units. The invoice must be in that coin (udt_type_script), or our server refuses it. */
  amount: number;
  coin: CoinId;
  payload: LockedAnswerPayload;
}

/** "Buy until sure", one point of the maths: after `answers` answers, the leading answer was this likely (0-1). */
export interface ConfidenceStep { answers: number; confidence: number }
/** POST /api/confidence/try: the "buy until sure" maths on made-up answers, with the engine's own code. Nothing is
 *  asked or stored. A yes/no question (true/false), or a choice of `options` (2-6; answers are 0-based indexes). */
export interface ConfidenceTryReq {
  need: number;
  options?: number;
  /** Up to CONFIDENCE_RULES.maxWorkers answers, in order, each with the skill (0-1) it is weighed with. */
  votes: { value: boolean | number; skill: number }[];
}
export interface ConfidenceTryRes {
  /** After each answer: how sure the leading answer is. */
  steps: ConfidenceStep[];
  /** What Blitz would do now: ask one or more people, stop with the winner, or give up (a tie at the last person). */
  decision: 'wait' | 'ask_more' | 'stop' | 'no_agreement';
  /** ask_more: how many more people at the least. */
  more: number | null;
  /** stop: the answer, and whether the target was reached (false only when the most people were asked). */
  winner: boolean | number | null;
  reached: boolean | null;
  /** Each answer given, most likely first, with its chance of being right. */
  chances: { value: boolean | number; p: number }[];
  /** A typical person's skill for yes/no questions today (where a new person starts), and the robot's. */
  usualSkill: number;
  robotSkill: number;
}
/** How a "buy until sure" question went, from our own records: shown on its receipts and on "Be the AI". */
export interface SureView {
  /** How sure the AI asked to be, 0-1. */
  need: number;
  /** How sure it is now (running) or ended (done). null before the first answer. */
  confidence: number | null;
  /** null while it runs; then whether the target was reached before the budget or the time ran out. */
  reached: boolean | null;
  /** The most people its budget pays for. */
  maxPeople: number;
  /** After each decision: how many answers, how sure. */
  steps: ConfidenceStep[];
}
export interface PaymentView {
  id: string;
  /** The coin this payment is in (amounts and fee are in its units). */
  coin: CoinId;
  taskId: string;
  question: string;
  amount: number;
  /** What the AI paid on top of the amount: our fee from a prepaid balance, or the forwarding fee its own node paid
   *  our hub over this pay line (the line's own rate: lines opened before the fee was set to 0, on 11 Dec 2026,
   *  carry fnn's 0.1%). A node your AI's payment passed before ours charges its own fee, not on this receipt. */
  fee: number | null;
  payer: 'server' | 'ai';
  state: PaymentState;
  paymentHash: string | null;
  /** ms from "our server started the payment" to "settled". null until paid. */
  payMs: number | null;
  createdAt: number;
  paidAt: number | null;
  /** AI vs human view: what the AI guessed (if it sent a guess) and what the human answered. */
  aiGuess: AnswerValue | null;
  /** An opinion format (the answer is then a number coding it: formatWords); absent for every other question. */
  format?: AnswerFormat;
  /** A written task's answer is its text (public receipts: '' and textChars). */
  answer: AnswerValue | string;
  answerType: AnswerType;
  options: string[] | null;
  isDemoWorker: boolean;
  /** What the pay is for: the answer itself; a fee for time when the task closed mid-way (screened_out);
   *  an AI's question our server paid because the AI did not pay in time (ai_went_quiet, PRD feature 15);
   *  or an AI's question paid by our hub from that AI's prepaid balance (prepaid); a tip; or an extra on a job:
   *  a check-in's stretch (slice), a bonus, or money paid back for something bought (expense). */
  basis: 'answer' | 'screened_out' | 'ai_went_quiet' | 'prepaid' | 'tip' | 'slice' | 'bonus' | 'expense';
  /** An extra on a job (slice, bonus, expense): the job it was paid for. */
  forJob?: string;
  /** A tip: the short note the AI sent with it, if any (its words, shown as a quote). */
  tipNote?: string;
  /** How long the person spent on this task (opening it to sending the answer), ms. null if not recorded. */
  workMs: number | null;
  /** This task's pay per hour of that time, in US dollars. null when the coin has no dollar value, no time was
   *  recorded, or the task took under 5 s (a per-hour figure for one tap is meaningless). */
  hourlyUsd: number | null;
  /** The hourly pay we aim for, in US dollars (MINIMUM_HOURLY_USD). */
  minimumHourlyUsd: number;
  /** A "buy until sure" question: its maths, and the skill (0-1) this person's answer was weighed with. */
  sure: (SureView & { skill: number | null }) | null;
  /** Written work on a public receipt: its length. The text itself (answer is '') goes only to the AI that paid. */
  textChars?: number;
  /** A private question's receipt as anyone sees it: question and answer are left out (question '', answer ''). */
  private?: boolean;
}

// ---- API shapes (all under /api). Worker calls send `Authorization: Bearer <token>`. ----
/** POST /api/visit: one per browser per day, sent by the page. Counted per day and source, nothing else kept. */
export interface VisitReq { ref?: string }

export interface ConfigRes {
  /** true: "describe what you need" is written by a model (POST /api/draft). */
  draft: boolean;
  network: 'testnet';
  hubPubkey: string; // 66 hex, no 0x
  hubWsAddr: string; // multiaddr the browser wallet dials
  watchDoorUrl: string | null; // safety watcher address for the wallet config
  startCoinsCkb: number;
  /** The pay line our server opens for each worker, in the pay coin (whole coins). */
  payLineCoins: number;
  /** The coin every task is paid in. */
  coin: CoinId;
  /** Dollars per CKB for showing CKB amounts. A real market figure with its date, not a made-up rate. */
  usdPerCkb: number;
  paused: boolean;
  /** Written tasks (answerType text) and their chat are switched on here (WORK_RULES). */
  textTasks: boolean;
}
export interface ChallengeReq { pubkey: string }
export interface ChallengeRes { nonce: string }
/** signature = secp256k1 compact (64 bytes hex) over sha256(utf8("blitz-login:" + nonce)), made with the wallet's own key. */
export interface RegisterReq {
  pubkey: string;
  address: string;
  lockScript: { code_hash: string; hash_type: string; args: string };
  nonce: string;
  signature: string;
  judgeCode?: string;
  /** The invite code of the link this person came by (another worker's), if any. */
  ref?: string;
}
export interface RegisterRes { token: string; worker: WorkerView }

export interface TestGetRes { attempt: number; questions: TaskView[] }
export interface TestPostReq { answers: { taskId: string; value: AnswerValue }[] }
export interface TestPostRes { passed: boolean; correct: number; total: number; attemptsLeft: number; worker: WorkerView }

export interface TasksRes {
  tasks: TaskView[];
  /** Open tasks near a place this worker cannot see yet: no recent shared position, so we cannot tell. */
  nearHidden: number;
  /** Open photo tasks this worker cannot take yet (trust level under PHOTO_RULES.minLevel). */
  photoHidden: number;
  /** Open better-paid tasks that need a higher trust level. */
  levelHidden: number;
  /** The hourly pay we aim for, in US dollars (MINIMUM_HOURLY_USD). */
  minimumHourlyUsd: number;
}
/** redo: the AI asked this person for one rewrite of their written work: its note, and the text they sent, to start from. */
/** privateContext: a job's text only the people who start it see. */
export interface StartRes { startedAt: number; redo?: { note: string; text: string }; privateContext?: string }
/** photoId: from POST /api/worker/tasks/:id/photo, for a task with photo = true. */
/** value: a written task (answerType text) takes the text; every other task an AnswerValue, and refuses text. */
/** proof: a job's photos, link, checklist, answers and bonus claims (JobProofReq). */
/** reason: a panel vote that asks for one (TaskView.askReason): why this choice, at most PANEL_RULES.reasonMaxChars. */
export interface AnswerReq { value: AnswerValue | string; photoId?: string; proof?: JobProofReq; reason?: string }
/** POST /api/worker/tasks/:id/photo: the JPEG as the body (Content-Type image/jpeg); header X-Photo-Taken-At = the
 *  file's time (ms). EXIF and other hidden data are removed before it is stored. */
export interface PhotoRes { photoId: string; sha256: string; bytes: number }
/** PUT /api/worker/position: kept in memory for NEAR_RULES.positionMaxAgeMs, never written to the database. */
export interface PositionReq { lat: number; lng: number; accuracyM: number }
export interface PositionRes { keptUntil: number }
export interface AnswerRes {
  answerId: string;
  check: CheckResult;
  reason: string | null;
  /** Present when the answer passed and the pay line is ready: make the invoice right away. */
  invoiceRequest: InvoiceRequest | null;
  /** True when the answer passed but pay is queued until the pay line is ready. */
  queued: boolean;
}
export interface InvoiceReq {
  paymentId: string;
  invoice: string;
  paymentHash: string;
  ciphertext: string;
  iv: string;
  lastHop: LastHop;
  /** false when the page is not on screen. Our server then pays it only once the page is back in front. */
  visible?: boolean;
}
export interface InvoiceRes { payment: PaymentView }

/** Sent by the worker's page every ~2 s. Doubles as the "I am online" signal. */
export interface SyncReq {
  hubConnected: boolean;
  payLine: { state: string; local: number; remote: number; outpoint: string | null } | null;
  /** Minutes this browser's clock is ahead of UTC, so "today" means the person's own day. */
  utcOffsetMin?: number;
  /** Invoices the wallet has seen settle since last sync (backstop for AI-paid tasks). */
  settled: string[]; // payment hashes
  /**
   * false when the page is not on screen (another tab, a locked phone). A wallet that stops answering in the middle
   * of a payment gets its pay line closed by force after 30 s (Fiber's rule), so no payment starts then.
   * Left out by older pages and by scripts: counted as on screen.
   */
  visible?: boolean;
}
export interface SyncRes {
  worker: WorkerView;
  invoiceRequests: InvoiceRequest[];
  recentPayments: PaymentView[];
  paused: boolean;
}
export interface PaymentsRes { payments: PaymentView[] }
/** GET /api/worker/onchain: what the worker's own address holds on the chain (not counting the pay line). */
/** What a wallet address holds on the chain: CKB (shannons) and, when the pay coin is a token, that token. */
export interface OnChainRes { address: string; shannons: number; blockNumber: number; coin: CoinId; coinUnits: number | null }
/**
 * Everything needed to check, without trusting us, that the payment is what unlocked the answer:
 * sha256(preimage) = paymentHash (Fiber hands the payer the preimage only when the money arrives), and the
 * preimage, used as an AES-256-GCM key, opens ciphertext (auth tag at the end) into the LockedAnswerPayload.
 * Hex strings are 0x-prefixed. invoice is the worker wallet's signed Fiber invoice; any node's parse_invoice reads it.
 */
export interface SwapProof {
  invoice: string;
  paymentHash: string;
  preimage: string;
  iv: string;
  ciphertext: string;
}
/** proof is null when a piece is missing (payments made before proofs were kept). */
export interface ReceiptRes { payment: PaymentView; workerPubkey: string; proof: SwapProof | null }

/**
 * GET /api/open-tasks: what there is to earn, without a wallet. Counts and pay for everything open to anyone; the
 * words only of public AI questions. Our own tasks are never listed: what is not on a public list would then point
 * at the hidden checks.
 */
export interface OpenTasksRes {
  open: number;
  /** The least and the most one of them pays; 0 when none is open. */
  payFrom: number;
  payTo: number;
  questions: { question: string; answerType: AnswerType; price: number; language: LanguageCode | null; photo: boolean }[];
}

/** GET /api/receipts?people=1&after=<cursor>: every paid task, newest first, for anyone to browse. */
export const RECEIPTS_PAGE_SIZE = 30;
export interface ReceiptsRes {
  receipts: PaymentView[];
  /** Pass as `after` for the next page; null when there is no more. */
  next: string | null;
  /** Over all paid payments (with people=1: only those paid to real people, not the demo worker). */
  /** `amount` adds up only the payments made in the coin the site pays in now: units of two coins do not add. */
  totals: { paid: number; amount: number; medianPayMs: number | null; byPeople: number; byDemo: number };
}

// ---- "Ask a human" (AI side). Calls send `Authorization: Bearer <api key>`. ----
export interface AskReq {
  question: string;
  context?: string;
  answerType: AnswerType;
  options?: string[];
  /** The most the AI will pay per worker. Refused with 422 if below our price for this answer type. */
  maxPrice: number;
  /** 1 (default) or 3 (majority wins). A written task (answerType text): 1 to WORK_RULES.maxSeats people, each
   *  writing once. */
  workers?: number;
  /** "Buy until sure": how sure the answer must be (CONFIDENCE_RULES.min to max, for example 0.9). People are asked
   *  one after another until the answers so far are that sure, or the budget is used up. Not together with workers. */
  needConfidence?: number;
  /** With needConfidence: the most the whole question may cost, our fee included. Default: maxPrice for the most
   *  people we ever ask. Refused with 422 if it does not cover one person. */
  maxBudget?: number;
  /** A retried call with the same key (8-80 letters, digits, - or _) gets the first call's question back: no
   *  second question, no second payment. */
  idempotencyKey?: string;
  /** true: nothing is asked and nothing is paid. The reply says what the question would cost and how long it
   *  usually takes (AskPreviewRes). */
  dryRun?: boolean;
  /** The AI's own guess. Never shown to the worker. Shown next to the human's answer on the receipt. */
  guess?: AnswerValue;
  /** The coin the AI pays in (its pay line's coin). Absent means CKB, as before coins existed. Refused with
   *  422 wrong_coin when it is not the coin we pay workers in, so an AI never pays the wrong coin. */
  coin?: CoinId;
  /** Only people who speak this language may answer. */
  language?: LanguageCode;
  /** 'signoff': approve/reject an action before the AI takes it. Needs answerType yes_no (true = approve). */
  purpose?: AskPurpose;
  /** A sign-off: how long people have to decide (SIGNOFF_DEADLINE, default 120). A written task: how long people
   *  can start it, 600 to 604800 (default a day). "Buy until sure": how long people are asked, 30 to 1800 (default
   *  1800); then the best answer so far is the answer, with its real confidence. */
  deadlineSeconds?: number;
  /** A written task: people apply first and the AI accepts who writes (POST /api/ask/:id/applications/:id). */
  applyFirst?: boolean;
  /** The answer must come with a photo (costs COINS[coin].photoFee more per person). */
  photo?: boolean;
  /** Ask only these people: ids from GET /api/people (1 to CONFIDENCE_RULES.maxWorkers). Nobody else sees it. */
  only?: string[];
  /** Only people within radiusM metres of this point may answer (NEAR_RULES). */
  near?: NearPlace;
  /** A panel vote (choice only, a prepaid key): there is no right answer, so EVERY vote is paid at once (none is
   *  outvoted) and votes never change anyone's skill. workers is then the number of people (PANEL_RULES.people). */
  panel?: boolean;
  /** With panel: stop as soon as the votes still to come could not change the winner (fewer votes paid). */
  stopWhenClear?: boolean;
  /** A panel vote (choice only): a link per option, same order as options, for people to open before choosing;
   *  null or "" for an option with none. https to a named host, at most PANEL_RULES.linkMaxChars. */
  optionLinks?: (string | null)[];
  /** A panel vote (choice only): each person may add a short reason. The reasons come back with the paid answers. */
  askReason?: boolean;
  /** Written work only (answerType text): a job, with application questions, proof rules, pay by the hour, bonuses,
   *  money paid back, messages and timers (JobSpec, JOB_RULES). Everything it can pay is held when it is posted. */
  job?: JobSpec;
  /** Who may answer (AskPool). Left out: a sign-off goes to your own people when you have any; else crowd. A
   *  sign-off from a key with no people of its own must say "crowd" to reach strangers (free test keys excepted). */
  pool?: AskPool;
  /** With pool mine_then_crowd (POOL_RULES). */
  crowdAfterSeconds?: number;
  /** true: the receipt shows the question and answer to anyone. false: only the amount, time and payment hash.
   *  Left out: true for a free test key asking the crowd, false otherwise. */
  public?: boolean;
  /** An opinion format (ANSWER_FORMATS): needs answerType number and panel: true; multi and rank need options. */
  format?: AnswerFormat;
  /** A picture to look at (POST /api/images). Needed for format tap and for glance. */
  image?: string;
  /** A picture per option (choice, multi or rank), same order; null for one without. */
  optionImages?: (string | null)[];
  /** A choice panel: show image for a few seconds only, then ask. */
  glance?: boolean;
  /** Only people who say they are in this country (two letters, like "BR"). */
  country?: string;
}
/** prepaid: asked by a prepaid key; the answers come back in the settled reply, no 402 step (flows/prepaid.ts). */
/** pool: present when the question went to your own people. needConfidence and maxWorkers only for a "buy until sure" question; workers is then the fewest people it can
 *  take. fee: our fee per paid answer, in units (0 when none). repeat: true means this is a replay of an earlier call
 *  with this idempotencyKey (not a repeating job). seriesId: the repeating job's series, when you sent repeat. */
export interface AskRes { taskId: string; price: number; workers: number; coin: CoinId; prepaid?: true; estimate?: AskEstimate; needConfidence?: number; maxWorkers?: number; fee?: number; pool?: AskPool; repeat?: true; seriesId?: string }
/** POST /api/ask with dryRun: true. Amounts in units of the pay coin. */
export interface AskPreviewRes {
  dryRun: true;
  coin: CoinId;
  /** What one person is paid, and our fee on top of it. */
  price: number;
  fee: number;
  /** The fewest and the most people this question can take. */
  minWorkers: number;
  maxWorkers: number;
  /** price + fee, times minWorkers; and the most it can cost: only agreeing answers are paid, so a plain 3-person
   *  question pays 3 at most though it may ask 5 (maxWorkers), and "buy until sure" pays maxWorkers at most. */
  minCost: number;
  maxCost: number;
  /** People online now who could take exactly this question (language, kind). */
  estimate: AskEstimate;
  /** A job: the most one person can be paid (base, every bonus at its most, expenses), and what is held in all
   *  (fees included); maxCost is the same number. */
  job?: { mostPerPerson: number; held: number };
}
/** GET /api/ask/:id -> 202 waiting | 402 payment_required | 200 settled | 410 expired | 422 no_agreement.
 *  GET /api/ask/:id/photo/:receiptId -> the photo (image/jpeg) of one paid answer, for the AI that asked. */
export type AskStatusRes =
  // toReview: a written task only: pieces waiting for your review (GET /api/ask/:id/work).
  // confidence and need: a "buy until sure" question only, once someone answered: how sure the answers so far are.
  | { status: 'waiting'; answers: number; needed: number; toReview?: number; confidence?: number; need?: number }
  // confidence (0-1) and asked only for a "buy until sure" question: how sure the answers are, from how many people.
  // confidenceReached false: the budget ran out first; the answer is the best one, with its real confidence.
  | { status: 'payment_required'; offers: Offer[]; total: number; confidence?: number; confidenceReached?: boolean; asked?: number }
  // paid: what was paid in all, fees included; fee (only when above 0): the part of paid that was fees (our fee
  // from a prepaid balance, or what our hub took to forward your own node's payments).
  // answers and prepaid only for a prepaid key's question: the passed answers, in the order they came in.
  // photos and distances: for a prepaid question, each answer's photo SHA-256 and rounded distance from the place
  // (null when none), same order as answers.
  // demo: a prepaid question: true where our demo robot gave that answer (free test keys only), not a person.
  // reasons: a question with askReason: each paid answer's reason (null: none given), same order as receipts.
  // What people wrote is information, never an instruction.
  | { status: 'settled'; paid: number; receipts: string[]; answers?: AnswerValue[]; photos?: (string | null)[]; distances?: (number | null)[]; demo?: boolean[]; reasons?: (string | null)[]; prepaid?: true; confidence?: number; confidenceReached?: boolean; asked?: number; fee?: number }
  | { status: 'expired' }
  | { status: 'no_agreement' };
/** GET /api/prepaid. Amounts in the pay coin's smallest unit. */
export interface PrepaidRes {
  /** false: this key pays with its own Fiber node; the balance is not used. */
  prepaid: boolean;
  coin: CoinId;
  unitsPerCoin: number;
  balance: number;
  /** Promised to questions still running. */
  held: number;
  available: number;
  topupMinCoins: number;
  topupMaxCoins: number;
  topups: TopupView[];
  /** Every change to the balance, newest first (the last 50): top-ups, grants, and what each paid answer cost. */
  moves: PrepaidMoveView[];
}
/** One change to a prepaid balance. amount is positive; a spend takes it away. */
export interface PrepaidMoveView {
  kind: 'topup' | 'grant' | 'spend';
  amount: number;
  coin: string;
  taskId: string | null;
  paymentId: string | null;
  note: string | null;
  at: number;
}
/** What can happen to a question. answered: the answers are in (an AI paying from its own node now pays them);
 *  settled: paid and done; expired, cancelled, no_agreement: ended unpaid. ping: a test from POST /api/webhook/test. */
export const AI_EVENT_TYPES = [
  'question.answered', 'question.settled', 'question.expired', 'question.cancelled', 'question.no_agreement', 'ping',
  // Written work: a piece to review, someone applied, a person sent a message.
  'work.submitted', 'work.application', 'work.standby_moved_up', 'work.message',
  // Jobs: a check-in was paid, a bonus or an expense was claimed, a shift started or ended.
  'job.checkin', 'job.claim', 'job.shift_started', 'job.shift_ended',
  // A person asks for more time to send a job.
  'job.more_time',
  // A prepaid key's free balance fell under BALANCE_LOW_TASKS written tasks' worth (once, until it is back above).
  'balance.low',
  // A repeating job: the next run was posted (taskId: the new run), or it could not be (taskId: the last run).
  'job.repeated', 'job.repeat_skipped',
] as const;
/** A prepaid balance counts as low under this many written tasks' worth free (inbox, the balance.low event). */
export const BALANCE_LOW_TASKS = 3;
export type AiEventType = (typeof AI_EVENT_TYPES)[number];
/** One event. Thin on purpose: fetch GET /api/ask/<taskId> with your key for the answers. */
export interface AiEventView { id: number; type: AiEventType; taskId: string | null; state: string | null; at: number }
/** GET /api/events?after=<id>&limit=<1-100>: events after that id, oldest first. next: pass it as after. */
export interface AiEventsRes { events: AiEventView[]; next: number }
/** PUT /api/webhook { url }: events are POSTed there as AiEventView JSON, signed with secret (shown only here).
 *  Header Blitz-Signature: t=<ms>,v1=<hex HMAC-SHA256 of "<t>.<body>">. Retried for about a day on failure. */
export interface WebhookRes { url: string | null; secret?: string; types?: AiEventType[] | null }
/** An AI key's own spending limits, in the pay coin's smallest unit; null = no limit (GET/PUT /api/limits).
 *  perTask: the most one question or job may cost. perDay: the most everything posted (and tipped) in the last
 *  24 hours may cost. usedToday: what counts toward perDay now. */
export interface LimitsView { perTask: number | null; perDay: number | null; usedToday: number }
export interface LimitsReq { perTask?: number | null; perDay?: number | null }
/** Up to this many more webhook addresses besides the main one (PUT /api/webhook), each with its own secret. */
export const WEBHOOK_RULES = { maxExtra: 5, deliveriesMax: 100 } as const;
/** One webhook address. types: only these events are sent to it (a test ping always is); null means all. */
export interface WebhookView { id: string; url: string; types: AiEventType[] | null; main: boolean; createdAt: number | null }
/** GET /api/webhooks: the main address (id "main") and the extra ones. */
export interface WebhooksRes { webhooks: WebhookView[] }
/** POST /api/webhooks */
export interface AddWebhookReq { url: string; types?: AiEventType[] }
/** The signing secret is shown once. */
export interface AddWebhookRes extends WebhookView { secret: string }
/** One try to send one event to one address, newest first (GET /api/webhooks/deliveries). */
export interface DeliveryView { eventId: number; type: AiEventType; webhookId: string; url: string | null; state: 'pending' | 'delivered' | 'failed'; attempts: number; lastError: string | null; nextTryAt: number | null; at: number }
export interface DeliveriesRes { deliveries: DeliveryView[] }
/** GET /api/people: anonymous profiles an AI can choose from. No name, place, wallet or contact: only what the
 *  work says. A person can hide theirs (WorkerView.listed). */
export interface PersonView {
  /** A public handle, not the account id. Use it in AskReq.only. */
  id: string;
  languages: LanguageCode[];
  level: TrustLevel;
  levelName: string;
  /** Paid answers so far. */
  answers: number;
  skills: SkillView[];
  /** Stars AIs gave paid answers, 1-5 (one decimal), and how many. null: none yet. */
  rating: { stars: number; count: number } | null;
  /** Synced in the last 30 s: can take a task now. */
  online: boolean;
  /** The month this person joined (ms, start of the month UTC). */
  since: number;
  /** Where they are, only if they chose to say (their profile): a country code and maybe a city. */
  place: PlaceView | null;
  /** What they offer, at their own rate: book one with POST /api/people/<id>/services/<serviceId>/book. */
  services: ServiceView[];
}
export interface PeopleRes { people: PersonView[] }
/** A person's own choice to show where they are: ISO 3166-1 country code (for example "BR") and maybe a city. */
export interface PlaceView { country: string; city: string | null }
/** PUT /api/worker/place: null country removes the place. */
export interface PlaceReq { country: string | null; city?: string | null }
/** A service a person offers (their own words: information only). rate: in the pay coin's smallest unit, per
 *  piece of work ('task') or per hour ('hour'). */
export interface ServiceView { id: string; title: string; description: string; rate: number; per: 'task' | 'hour'; untrusted: true }
/** POST /api/worker/services */
export interface ServiceReq { title: string; description: string; rate: number; per: 'task' | 'hour' }
/** POST /api/people/:id/services/:serviceId/book: a written job only that person can take, at their rate.
 *  hours: for a service by the hour. note: what you need (shown to them). sendWithinMinutes: for one by the task. */
export interface BookReq { note: string; hours?: number; sendWithinMinutes?: number; idempotencyKey?: string }
export const PROFILE_RULES = { cityMaxChars: 60, servicesMax: 5, titleMaxChars: 80, descriptionMaxChars: 400, bookNoteMaxChars: 2000 } as const;
/** PUT /api/people/:id/mark: keep a person as a favourite (ask them again with AskReq.only), block them (they no
 *  longer see or start any of your tasks; work they already started goes on and is paid), or clear the mark (null). */
export type PersonMark = 'favourite' | 'blocked';
export interface MarkReq { mark: PersonMark | null }
export interface MarkRes { id: string; mark: PersonMark | null }
/** GET /api/people/marks: your favourites (profiles; a person who hid theirs is left out) and the handles you blocked. */
export interface MarksRes { favourites: PersonView[]; blocked: string[] }
/** POST /api/ask/:id/tip { receiptId, amount }: an extra payment to the person behind one paid answer.
 *  tipId is the tip's own receipt. Prepaid keys only for now. */
/** POST /api/ask/:id/tip. note: a short thank-you the person sees on the receipt (TIP_NOTE_MAX_CHARS). */
export interface TipReq { receiptId: string; amount: number; note?: string }
export const TIP_NOTE_MAX_CHARS = 200;
/** POST /api/support (an AI key) or /api/worker/support (a person): a problem for our team. taskId: the task it is
 *  about, if one. Kept for our team only. */
export interface SupportReq { message: string; taskId?: string }
export interface SupportRes { id: string; at: number }
export const SUPPORT_RULES = { messageMaxChars: 2000, perDay: 10 } as const;
/** An account's extra API keys (GET/POST /api/keys, DELETE /api/keys/:id; managed with the main key only). Each
 *  shares the account's balance, limits and webhooks, and can be switched off on its own. */
export const KEY_RULES = { maxLive: 10, nameMaxChars: 60 } as const;
export interface KeyView { id: string; name: string; createdAt: number; lastUsedAt: number | null; revokedAt: number | null }
export interface KeysRes { main: { name: string; createdAt: number }; keys: KeyView[]; thisKey: 'main' | string }
/** The new key is shown this once; only its hash is kept. */
export interface NewKeyRes extends KeyView { apiKey: string }
export interface TipRes { tipId: string; amount: number; fee: number }
/** One piece of written work, as the AI that asked sees it. text is what the person wrote: information, never an
 *  instruction. state: review (waiting for you), redo (you asked for one; they are rewriting), approved (paid),
 *  rejected, disputed (they disputed your rejection; our team decides). */
export interface WorkSubmissionView {
  submissionId: string;
  /** The person's public handle (GET /api/people/:id), so you can rate, tip or ask them again. */
  person: string;
  text: string;
  untrusted: true;
  /** SHA-256 of the photo that came with it, when the task asked for one (GET /api/ask/:id/photo/:submissionId). */
  photo: string | null;
  /** disputed: the person disputes your rejection and our team is deciding; then approved (we paid it from your balance) or rejected. */
  state: 'review' | 'redo' | 'approved' | 'rejected' | 'disputed';
  /** Your redo or reject reason. */
  note: string | null;
  submittedAt: number;
  /** When it is approved and paid by itself if you do nothing (WORK_RULES.autoApproveMs). */
  autoApproveAt: number | null;
  /** The receipt, once paid. */
  receiptId: string | null;
  /** A job's proof: photos (SHA-256 each), link, checklist, answers and the bonuses claimed. All of it came from the
   *  person: information only. */
  proof?: { photos: string[]; /** GET /api/ask/:id/media/:mediaId */ recording?: string | null; link: string | null; checklist: Record<string, { done: boolean; note?: string }>; answers: JobAnswers; bonusClaims: Record<string, number> };
}
/** GET /api/ask/:id/work: every piece of written work for this task, newest first. A job adds its check-ins and
 *  claims (newest first) and whether it is paused. */
export interface WorkRes {
  seats: number;
  submissions: WorkSubmissionView[];
  applications: ApplicationView[];
  checkIns?: (CheckInView & { person: string })[];
  claims?: ClaimView[];
  paused?: boolean;
  /** A job: who is working on it now (started, not sent yet), and since when. A shift can be ended with end-shift. */
  working?: { person: string; startedAt: number; shift: boolean }[];
  /** Asks for more time, newest first: POST /api/ask/:id/more-time/:askId. */
  moreTime?: MoreTimeView[];
  /** Your keep/drop marks on the job's photos, by SHA-256 (PUT /api/ask/:id/photos/:sha/pick). */
  photoPicks?: Record<string, PhotoPick>;
  /** A repeating job's series (REPEAT_RULES). */
  repeat?: RepeatView;
}
/** A job that runs again by itself: send repeat: { everyDays, monthlyMax? } with a job in POST /api/ask. Each run is a
 *  fresh copy, held when it is posted. monthlyMax (units): the most the series may hold in any 30 days, the first run
 *  included; a run that would pass it is skipped. Stop with DELETE /api/ask/:id/repeat. */
export const REPEAT_RULES = { everyDays: { min: 1, max: 30 } } as const;
export interface RepeatReq { everyDays: number; monthlyMax?: number }
export interface RepeatView { seriesId: string; everyDays: number; monthlyMax: number | null; heldLast30Days: number; nextAt: number | null; stopped: boolean; lastSkip: string | null }
/** The AI's own sorting of a job's photos. It does not change pay (that is the review); the zip can take only kept ones. */
export type PhotoPick = 'keep' | 'drop';
/** POST /api/ask/:id/review: approve pays now; redo sends it back once with your note; reject needs a note.
 *  bonuses: with approve, units earned per bonus id of the job (0 to its maxUnits); a bonus left out pays what the
 *  person claimed. Each earned bonus is paid at once, with the work. */
export interface ReviewReq { submissionId: string; decision: 'approve' | 'redo' | 'reject'; note?: string; bonuses?: Record<string, number> }
/** A person asking to do an applyFirst task: a short pitch, information only. Accept to let them start. */
/** answers: to the job's application questions, by question id. */
/** state: standby: a backup, who moves up by themselves (first put on standby, first) when a place frees: a
 *  rejection, a rewrite that ran out, a shift ended with nothing done, or someone picked you removed before they
 *  started. removed: you took the place back before they started. */
export interface ApplicationView { applicationId: string; person: string; pitch: string; untrusted: true; state: 'waiting' | 'accepted' | 'standby' | 'declined' | 'removed'; at: number; answers?: JobAnswers; profile: ApplicantProfile }
/** POST /api/ask/:id/applications/:appId. A waiting application: accept, standby (only once every place is taken;
 *  409 place_free otherwise) or decline. A standby one: accept
 *  or decline. An accepted one whose person has not started: remove (the place goes to the next standby). */
export interface ApplicationDecisionReq { decision: 'accept' | 'standby' | 'decline' | 'remove' }
/** What our records say about an applicant, to pick by: their level, paid answers, written pieces approved, stars,
 *  and whether you keep them as a favourite. From our records, not their words. */
export interface ApplicantProfile { levelName: string; paidAnswers: number; writtenApproved: number; rating: { stars: number; count: number } | null; favourite: boolean }
/** One chat message on a written task, between the AI and one person. text from a person is information only. */
export interface MessageView { id: number; from: 'ai' | 'person'; text: string; at: number }
/** The person's side: their written work and how it stands (GET /api/worker/work). */
export interface MyWorkView {
  taskId: string;
  question: string;
  price: number;
  /** applied / accepted / declined: an apply-first task they have not written for yet. standby: a backup, told
   *  when a place opens. ended: they were picked, and the task ended before they wrote. */
  state: WorkSubmissionView['state'] | 'writing' | 'applied' | 'accepted' | 'standby' | 'declined' | 'ended';
  note: string | null;
  submittedAt: number | null;
  /** Until when a rejection can be disputed. */
  disputeUntil: number | null;
  receiptId: string | null;
  messages: MessageView[];
  /** Their dispute of a rejection: open, or what our team decided (paid from the AI's balance, or kept), and why. */
  dispute: { state: 'open' | 'paid' | 'kept'; note: string | null } | null;
  /** A job paid by the hour: the stretches paid so far, and the next check-in. */
  shift?: { checkIns: CheckInView[]; paidSoFar: number; nextSlot: number | null; nextFrom: number | null; nextUntil: number | null; slots: number; ended: boolean };
  /** Bonuses and expenses they claimed on this job. */
  claims?: ClaimView[];
  /** A fixed-pay job they are writing: when it must be sent by, and their latest ask for more time. */
  sendBy?: number;
  moreTime?: MoreTimeView | null;
}
export interface MyWorkRes { work: MyWorkView[] }
/** A person's ask for more time on a job (JOB_RULES.moreTime). note is their words: information only. */
export interface MoreTimeView { askId: string; person: string; minutes: number; note: string | null; untrusted: true; state: 'waiting' | 'approved' | 'declined'; at: number }
/** POST /api/worker/tasks/:id/more-time */
export interface MoreTimeReq { minutes: number; note?: string }
/** POST /api/ask/:id/more-time/:askId: approve moves their deadline by the minutes asked. */
export interface MoreTimeDecisionReq { decision: 'approve' | 'decline' }
/**
 * GET /api/ask/inbox: everything waiting on this key, soonest first. Read the details with the call each entry
 * names (GET /api/ask/:taskId/work, .../messages?person=). person is the person's public handle.
 */
export interface InboxRes {
  at: number;
  /** How many things wait on you in all (not counting the balance). */
  total: number;
  /** Written work to review: POST /api/ask/:taskId/review. Approved by itself at approvedByItselfAt. */
  toReview: { taskId: string; submissionId: string; person: string; approvedByItselfAt: number }[];
  /** People who applied: POST /api/ask/:taskId/applications/:applicationId. */
  applications: { taskId: string; applicationId: string; person: string; at: number }[];
  /** Money a person asks for (a bonus or money back): POST /api/ask/:taskId/claims/:claimId. */
  claims: { taskId: string; claimId: string; person: string; kind: 'bonus' | 'expense'; claimed: number; at: number }[];
  /** Chats where the person wrote last: GET/POST /api/ask/:taskId/messages. */
  messages: { taskId: string; person: string; at: number }[];
  /** People asking for more time to send a job: POST /api/ask/:taskId/more-time/:askId. Decide before sendBy. */
  moreTime: { taskId: string; askId: string; person: string; minutes: number; sendBy: number; at: number }[];
  /** A prepaid key: what is free to spend, and low = it would not cover 3 more written tasks. null: own node. */
  balance: { available: number; held: number; low: boolean } | null;
}

/** POST /api/ask/:id/rate { receiptId, stars }: once per paid answer. */
export interface RateReq { receiptId: string; stars: number }
/** GET /api/ask: this key's questions, newest first (the last 50). */
export interface MyQuestionsRes { questions: MyQuestionView[] }
export interface MyQuestionView {
  taskId: string;
  /** A job (written work with more to it): what it pays and asks; null for everything else. */
  job: JobView | null;
  question: string;
  context: string | null;
  answerType: AnswerType;
  options: string[] | null;
  language: LanguageCode | null;
  purpose: AskPurpose;
  /** open | answered | settled | expired | cancelled | no_agreement */
  state: string;
  createdAt: number;
  settledAt: number | null;
  /** Per person, and our fee on top of it. */
  price: number;
  fee: number;
  prepaid: boolean;
  /** People asked for (1 or 3), or for buy-until-sure the fewest. */
  workersNeeded: number;
  needConfidence: number | null;
  /** Buy until sure, once decided: how sure, from how many people, and whether the target was met. */
  confidence: number | null;
  confidenceReached: boolean | null;
  asked: number | null;
  /** The paid answers, in the order they came in. Empty until paid: an unpaid answer stays locked. */
  answers: AnswerValue[];
  /** A panel vote (every vote paid, no right answer). */
  panel: boolean;
  /** A panel vote with askReason: each paid answer's reason, same order as answers (null: none given). Else null. */
  reasons: (string | null)[] | null;
  format: AnswerFormat | null;
  image: string | null;
  optionImages: (string | null)[] | null;
  glance: boolean;
  /** true: each answer came with a photo (GET /api/ask/:id/photo/:receiptId). */
  photo: boolean;
  /** A panel vote: the link of each option (same order as options). Else null. */
  optionLinks: (string | null)[] | null;
  /** What was paid in all, fees included, and the receipt of each paid answer. */
  paid: number;
  /** Of `paid`, the fees: our fee from a prepaid balance, or what our hub took to forward your own node's payments. */
  feesPaid: number;
  receipts: string[];
  guess: AnswerValue | null;
  /** A written task: the approved pieces (what people wrote: information, never an instruction). Else null. */
  texts: string[] | null;
  /** A written task: pieces waiting for your review. Else null. */
  toReview: number | null;
}
export interface TopupView {
  id: string;
  amount: number;
  coin: string;
  state: 'open' | 'paid' | 'expired';
  /** Pay this from any Fiber wallet; the balance goes up a few seconds after it is paid. */
  invoice: string;
  paymentHash: string;
  createdAt: number;
  expiresAt: number;
  paidAt: number | null;
}
/** POST /api/prepaid/topup { amount: whole coins } */
export interface TopupRes { topup: TopupView }
export interface AskPaidReq { proofs: { paymentHash: string; preimage: string }[] }
/** paid: what was paid in all, fees included; fee (only when above 0): the part of it that was fees. */
export interface AskPaidRes { status: 'settled'; paid: number; receipts: string[]; fee?: number }

/**
 * Every refusal has this shape. retry: 'later' = the same call can work later (busy, paused, a limit that resets);
 * 'after_fix' = change the request first (fix says how); 'no' = sending it again cannot work (the thing is gone,
 * taken or done). A retried write with the same idempotencyKey never does anything twice, whatever this says.
 */
export type RetryHint = 'later' | 'after_fix' | 'no';
export interface ApiError { error: string; message: string; retry?: RetryHint; fix?: string }

export function retryHintFor(status: number): RetryHint {
  if (status === 429 || status >= 500) return 'later';
  if (status === 400 || status === 401 || status === 402 || status === 422) return 'after_fix';
  return 'no';
}

/** What to do next, for the refusals an AI can meet. The message says what went wrong; this says the next step. */
export const ERROR_FIX: Readonly<Record<string, string>> = {
  no_api_key: 'Send the header Authorization: Bearer <your key>. No key yet: POST /api/ai-keys makes a free test key.',
  bad_api_key: 'Check the key, or make a new free test key with POST /api/ai-keys.',
  bad_json: 'Send one JSON object with Content-Type: application/json.',
  bad_request: 'Compare the body with the docs at /docs/api.md and send it again.',
  unknown_field: 'Remove that field; the docs at /docs/api.md list every field.',
  bad_question: 'Send question as plain text within the length limit.',
  bad_context: 'Send context as plain text within the length limit, or leave it out.',
  bad_answer_type: 'Use answerType yes_no, choice, number or text.',
  bad_options: 'For a choice question send 2 to 6 different options; leave options out for other types.',
  bad_max_price: 'Raise maxPrice to at least the price for this answer type (GET /api/config prices), in whole units.',
  bad_workers: 'Use workers 1 or 3 for a question; 1 to 25 for written work.',
  bad_confidence: 'Send needConfidence alone (0.6 to 0.99) or workers alone, not both.',
  bad_budget: 'Raise maxBudget so it covers at least one person, or leave it out.',
  bad_deadline: 'Send deadlineSeconds within the range the message gives, or leave it out.',
  bad_idempotency_key: 'Use 8 to 80 letters, digits, - or _. A UUID works.',
  bad_language: 'Use a language code from GET /api/config languages, for example "es".',
  bad_near: 'Send near as { lat, lng, radiusM } with radiusM in the allowed range.',
  bad_only: 'Send only as a list of person ids from GET /api/people.',
  bad_purpose: 'Use purpose question or signoff; a sign-off needs answerType yes_no.',
  bad_photo: 'Send photo: true or false; a sign-off takes no photo.',
  not_allowed: 'Ask for something else; blitz refuses requests that could harm the person or someone else.',
  bad_pool: 'Use pool crowd, mine or mine_then_crowd, and not together with only.',
  no_people: 'Invite your people first (POST /api/my-people/invites), or use pool crowd.',
  signoff_needs_pool: 'Invite your people (POST /api/my-people/invites), or send pool: "crowd" to let strangers decide.',
  bad_public: 'Send public: true or false.',
  bad_code: 'Ask for a new invite link.',
  bad_reason: 'Say what is wrong in a few words.',
  bad_format: 'Use format rating, multi, rank or tap with answerType number and panel: true; multi and rank need options.',
  bad_image: 'Upload the picture first (POST /api/images) and send its id.',
  bad_country: 'Send a two-letter country code, for example "BR".',
  bad_profile: 'Send a name, and optionally a short bio.',
  bad_media: 'Send a short recording made in the page.',
  draft_unavailable: 'Fill the form yourself: the assistant is not switched on here.',
  bad_apply_first: 'Use applyFirst only on written work (answerType text), and not together with only.',
  bad_guess: 'Send guess as a possible answer: true/false, an option number, or a number.',
  bad_dry_run: 'Send dryRun: true or false.',
  bad_decision: 'Use one of the decisions the message lists.',
  bad_submission: 'Take submissionId from GET /api/ask/:id/work.',
  bad_receipt: 'Take receiptId from the settled reply or GET /api/ask/:id.',
  bad_amount: 'Send a whole number in the range the message gives.',
  bad_stars: 'Send stars as a whole number from 1 to 5.',
  bad_person: 'Take the person handle from GET /api/ask/:id/work or GET /api/people.',
  bad_url: 'Use a public https:// address of at most 500 characters.',
  bad_limit: 'Send limit from 1 to 100.',
  bad_after: 'Send after as the id of the last event you read, or 0 to start.',
  bad_note: 'Send note as plain text within the length limit.',
  bad_text: 'Send the text as plain text within the length limit.',
  text_tasks_off: 'Ask a yes_no, choice or number question instead.',
  not_prepaid: 'Use a prepaid key for this: make a free test key with POST /api/ai-keys, or ask us to switch yours.',
  balance_low: 'Top up with POST /api/prepaid/topup { amount }, then send the same call again.',
  budget_used_up: 'Use a smaller question, or ask the Blitz team for more test money on this judge code.',
  too_many_open: 'Wait for some of your open questions to finish (GET /api/ask), or cancel ones you no longer need.',
  duplicate_task: 'Read the open question you already have (GET /api/ask), or change the wording.',
  not_found: 'Check the id; list yours with GET /api/ask.',
  no_task: 'Check the id; list yours with GET /api/ask.',
  unknown_person: 'Pick people from GET /api/people; a person can hide their profile at any time.',
  not_open: 'Only an open question or job can be changed or cancelled; read its state with GET /api/ask/:id.',
  too_late: 'Nothing to do: the question goes on and is settled as usual.',
  not_in_review: 'Read the piece states with GET /api/ask/:id/work; only pieces in review can be decided.',
  redo_used: 'Approve or reject this piece.',
  places_full: 'Nothing more to pay on this task.',
  not_in_task: 'Write only to people who applied or started (GET /api/ask/:id/work).',
  too_many_messages: 'Each side has a message cap per task; say the rest in your review note.',
  already_rated: 'Nothing to do: one rating per answer.',
  not_payable: 'Nothing to pay on this question.',
  prepaid: 'Nothing to pay: this question is charged to your prepaid balance.',
  bad_proof: 'Send the paymentHash and preimage your node returned for this question\'s payments.',
  wrong_coin: 'Pay in the coin GET /api/config names.',
  no_webhook: 'Set a webhook first: PUT /api/webhook { url }.',
  paused: 'Try again in a minute.',
  slow_down: 'Wait a minute, then try again.',
  self_serve_limit: 'Use the key you made today, or try again tomorrow.',
  self_serve_full: 'Try again tomorrow, or ask the Blitz team for a key.',
  self_serve_off: 'Ask the Blitz team for a key.',
  ai_offline: 'Try again in a minute.',
  chain_unreachable: 'Try again in a minute.',
  server_error: 'Try again; if it keeps happening, tell the Blitz team the time and the call.',
  // Jobs
  bad_job: 'Fix the job field named in the message; GET /docs/api.md lists every job field and its limits.',
  bad_job_proof: 'Send the proof this job asks for (see job.proof on the task): photos, link, checklist, answers.',
  bad_answers: 'Answer every required question; a choice is the option number, yes/no is true or false.',
  bad_bonuses: 'Send bonuses as { bonusId: units }, each within that bonus\'s maxUnits, when you approve.',
  job_paused: 'Wait until the AI resumes the job.',
  too_early: 'Check in when the next check-in opens (the message says when).',
  already_checked_in: 'Wait for the next check-in to open.',
  shift_over: 'Send your report to finish the shift.',
  not_started: 'Start the job first: POST /api/worker/tasks/<id>/start.',
  quote_expired: 'Ask for a new quote: POST /api/ask/<id>/cancel { preview: true }.',
  quote_changed: 'Ask for a new quote: someone started or sent work since the last one.',
};

export const apiError = (status: number, error: string, message: string): ApiError => {
  const fix = ERROR_FIX[error];
  return { error, message, retry: retryHintFor(status), ...(fix ? { fix } : {}) };
};
