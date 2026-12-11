// MOCK ENGINE for screen tests. Not the real server: no Fiber, no database, no real money movement.
// It speaks the worker API from app/src/lib/contract.ts with in-memory state and a scriptable
// scenario, so every screen state (waiting for coins, queued pay, paid, blocked, paused, server
// down...) can be reached on purpose and looked at.
//
// Run:   node tests/mock-engine.mjs            (PORT, default 8472; QUIET=1 hides the request log)
// Use:   ENGINE_URL=http://127.0.0.1:8472 npx next dev -p 3012
// Script it:  POST /_mock/scenario, /_mock/reset, ...   (also served under /api/_mock/... so a page
//             can reach them through the Next rewrite, which only forwards /api/*)
//
// Zero dependencies on purpose: it must run without touching package.json.

import http from 'node:http';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.env.PORT || 8472);
const QUIET = process.env.QUIET === '1';

// ---- Copied from app/src/lib/contract.ts (an .mjs file cannot import the .ts). Keep in step. ----
const SHANNONS_PER_CKB = 100_000_000;
const PRICE_BY_TYPE = { yes_no: 0.3 * SHANNONS_PER_CKB, choice: 0.4 * SHANNONS_PER_CKB, number: 0.5 * SHANNONS_PER_CKB };
const EST_SECONDS_BY_TYPE = { yes_no: 8, choice: 10, number: 15 };
const TEST_QUESTIONS = 3;
const TEST_PASS_CORRECT = 3;
const TEST_MAX_ATTEMPTS = 2;
const HIDDEN_CHECK_MIN_SEEN = 7;
const HIDDEN_CHECK_MIN_PERCENT = 75;
const MAJORITY_WORKERS = 3;

// ---- Fixed values the real engine reads from its settings ----
const HUB_PUBKEY = '02' + 'ab'.repeat(32); // 66 hex, no 0x
const HUB_WS_ADDR = '/ip4/127.0.0.1/tcp/8428/ws/p2p/QmMockHub';
const WATCH_DOOR_URL = 'ws://127.0.0.1:8439';
const START_COINS_CKB = 163;
const PAY_LINE_CKB = 250;
const WORKER_PUT_IN_CKB = 100; // what the worker's own wallet puts into the pay line
const DEMO_USD_PER_CKB = 0.1;
const MINIMUM_HOURLY_USD = 8;
const AI_FEE_RATE = 0.001; // 0.1% routing fee on AI-paid tasks
const CASH_OUT_MS = 3000;

// ---- Scenario: what the mock should do next. Changed with POST /_mock/scenario. ----
const SCENARIO_DEFAULTS = {
  coinsMs: 8000, // test passed -> starting coins confirmed
  payLineMs: 10000, // coins confirmed -> pay line ready
  payMs: [140, 600], // invoice accepted -> paid (random inside the range)
  majorityMs: 6000, // how long "waiting for other workers" lasts
  majorityOutcome: 'agree', // 'agree' -> paid | 'disagree' -> nothing paid
  deny: null, // null | 'device' | 'daily_cap': no starting coins after the test
  coinsFail: false, // starting coins fail to send
  payLineFail: false, // pay line fails to open
  paused: false, // admin paused the app
  down: false, // every real route answers 503 with a non-JSON body
  noTasks: false, // the task list is empty
  blockNext: false, // the next answer blocks the worker
  cashOutFail: false, // the fake wallet's cash out fails
};

function checkScenarioPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return 'Send an object.';
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in SCENARIO_DEFAULTS)) return `Unknown scenario field "${k}". Known: ${Object.keys(SCENARIO_DEFAULTS).join(', ')}.`;
    if (['coinsMs', 'payLineMs', 'majorityMs'].includes(k) && !(Number.isFinite(v) && v >= 0)) return `${k} must be a number of ms.`;
    if (k === 'payMs' && !(Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) && v[0] >= 0 && v[1] >= v[0])) return 'payMs must be [min, max].';
    if (k === 'majorityOutcome' && v !== 'agree' && v !== 'disagree') return "majorityOutcome must be 'agree' or 'disagree'.";
    if (k === 'deny' && v !== null && v !== 'device' && v !== 'daily_cap') return "deny must be null, 'device' or 'daily_cap'.";
    if (['coinsFail', 'payLineFail', 'paused', 'down', 'noTasks', 'blockNext', 'cashOutFail'].includes(k) && typeof v !== 'boolean') return `${k} must be true or false.`;
  }
  return null;
}

let scenario = { ...SCENARIO_DEFAULTS };
if (process.env.MOCK_SCENARIO) {
  let fromEnv;
  try {
    fromEnv = JSON.parse(process.env.MOCK_SCENARIO);
  } catch {
    console.error('MOCK_SCENARIO is not valid JSON.');
    process.exit(1);
  }
  const problem = checkScenarioPatch(fromEnv);
  if (problem) {
    console.error('MOCK_SCENARIO: ' + problem);
    process.exit(1);
  }
  scenario = { ...scenario, ...fromEnv };
}

// ---- Questions ----
// The test task: two sets of 3 with known answers (attempt 2 gets a different set). Unpaid.
const TEST_SETS = [
  [
    { question: 'Is this sentence written in Hindi?', context: 'मुझे चाय पसंद है।', answerType: 'yes_no', options: null, answer: true },
    { question: 'Which of these is a city in India?', context: null, answerType: 'choice', options: ['Nairobi', 'Jaipur', 'Lima', 'Oslo'], answer: 1 },
    { question: 'How many days are there in one week?', context: null, answerType: 'number', options: null, answer: 7 },
  ],
  [
    { question: 'Is the Taj Mahal in Mumbai?', context: null, answerType: 'yes_no', options: null, answer: false },
    { question: 'Which word means "thank you" in Hindi?', context: null, answerType: 'choice', options: ['Paani', 'Kal', 'Dhanyavaad', 'Roti'], answer: 2 },
    { question: 'You have two ₹50 notes. How many rupees is that?', context: null, answerType: 'number', options: null, answer: 100 },
  ],
];

// The task pool. kind: platform (ours, always passes) | golden (hidden check with a known answer)
// | majority (3 workers must agree) | ai (asked and paid by an AI; may carry the AI's own guess).
// About 1 in 5 is a hidden check, like the real engine.
const TASK_POOL = [
  { kind: 'platform', answerType: 'yes_no', question: 'Does this Hindi sentence sound natural?', context: 'मैं कल बाज़ार गया था और सब्ज़ियाँ खरीदीं।' },
  { kind: 'platform', answerType: 'choice', question: 'Which Hindi line for "Please wait a moment" sounds most natural in a shop?', context: null, options: ['कृपया एक क्षण प्रतीक्षा करें।', 'एक मिनट रुकिए।', 'कृपया क्षण भर ठहरिए।'] },
  { kind: 'ai', answerType: 'yes_no', question: 'Is this Hinglish message polite enough to send to a customer?', context: 'Sir, aapka parcel kal deliver ho jayega.', aiGuess: true },
  { kind: 'golden', answerType: 'yes_no', question: 'Is there a metro station called Rajiv Chowk in Delhi?', context: null, answer: true },
  { kind: 'platform', answerType: 'number', question: 'How many rupees does one cup of chai cost at a stall near you?', context: 'Give the usual price for a small cup.' },
  { kind: 'majority', answerType: 'yes_no', question: 'Is this shop sign spelled correctly in Hindi?', context: 'किराना स्टोर' },
  { kind: 'ai', answerType: 'choice', question: 'Which phrase do people really say when they top up a phone?', context: null, options: ['Mobile recharge', 'Phone refill', 'Balance reload'], aiGuess: 0 },
  { kind: 'platform', answerType: 'yes_no', question: 'Does this Tamil sentence sound natural?', context: 'நான் நாளை சென்னைக்கு போகிறேன்.' },
  { kind: 'golden', answerType: 'choice', question: 'Which city is the Charminar in?', context: null, options: ['Chennai', 'Hyderabad', 'Pune', 'Kolkata'], answer: 1 },
  { kind: 'platform', answerType: 'choice', question: 'An AI wrote this reply to a customer in Hindi. How does it read?', context: 'आपका ऑर्डर कल तक पहुँच जाएगा, धन्यवाद।', options: ['Natural', 'Understandable but stiff', 'Wrong or confusing'] },
  { kind: 'ai', answerType: 'number', question: 'About how many minutes does a 3 km auto ride take in evening city traffic?', context: null, aiGuess: 10 },
  { kind: 'majority', answerType: 'choice', question: 'Which greeting fits a formal Hindi message to an elder?', context: null, options: ['नमस्ते', 'और भाई', 'हाय'] },
  { kind: 'platform', answerType: 'yes_no', question: 'Would a shop in India normally be open at 11 pm on a weekday?', context: 'Think of a small neighbourhood grocery shop.' },
  { kind: 'golden', answerType: 'number', question: 'How many paise are in one rupee?', context: null, answer: 100 },
  { kind: 'ai', answerType: 'yes_no', question: 'Would a Tamil speaker say this to mean "thank you very much"?', context: 'மிக்க நன்றி', aiGuess: false },
  { kind: 'platform', answerType: 'number', question: 'How many people usually share one auto rickshaw in your city?', context: 'Not counting the driver.' },
  { kind: 'golden', answerType: 'yes_no', question: 'Is this sentence written in Tamil?', context: 'मेरा नाम रवि है।', answer: false },
  { kind: 'platform', answerType: 'choice', question: 'Which word would you use for "neighbourhood" in everyday Hindi?', context: null, options: ['मोहल्ला', 'प्रतिवेश', 'परिसर'] },
];

// ---- State ----
const id = (prefix) => `${prefix}_${randomBytes(6).toString('hex')}`;
const hex = (bytes) => randomBytes(bytes).toString('hex');
const now = () => Date.now();

let workers, byPubkey, tokens, nonces, tasks, testTasks, answers, payments, counters, timers;

function makeTask(spec) {
  const kind = spec.kind ?? 'platform';
  return {
    id: id('t'),
    kind,
    question: spec.question,
    context: spec.context ?? null,
    answerType: spec.answerType,
    options: spec.answerType === 'choice' ? spec.options : null,
    price: PRICE_BY_TYPE[spec.answerType],
    workersNeeded: kind === 'majority' ? MAJORITY_WORKERS : 1,
    answer: kind === 'golden' ? spec.answer : null, // the known right answer; never sent to a worker
    aiGuess: kind === 'ai' && spec.aiGuess !== undefined ? spec.aiGuess : null, // never sent to a worker
    createdAt: now(),
  };
}

function resetState() {
  if (timers) for (const t of timers) clearTimeout(t);
  timers = new Set();
  workers = new Map(); // id -> worker
  byPubkey = new Map(); // pubkey -> id
  tokens = new Map(); // token -> worker id
  nonces = new Map(); // pubkey -> Set<nonce>
  answers = new Map(); // id -> answer
  payments = []; // oldest first
  tasks = TASK_POOL.map(makeTask);
  testTasks = TEST_SETS.map((set, i) =>
    set.map((q, j) => ({ ...q, id: `test_${i + 1}_${j + 1}`, kind: 'test', price: 0, workersNeeded: 1 })),
  );
  counters = { requests: 0, registers: 0, syncs: 0, answers: 0, invoicePosts: 0, invoicePostsByPaymentId: {} };
}
resetState();

/** Run something later; forgotten on reset so an old run cannot touch a fresh state. */
function later(ms, fn) {
  const t = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  timers.add(t);
}

// ---- Errors ----
class HttpError extends Error {
  constructor(status, error, message) {
    super(message);
    this.status = status;
    this.body = { error, message };
  }
}
const fail = (status, error, message) => {
  throw new HttpError(status, error, message);
};

// ---- Views (the shapes in contract.ts) ----
function paidPayments(w) {
  return payments.filter((p) => p.workerId === w.id && p.state === 'paid');
}

function earningsView(w) {
  const paid = paidPayments(w);
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const total = paid.reduce((s, p) => s + p.amount, 0);
  const today = paid.filter((p) => p.paidAt >= dayStart.getTime()).reduce((s, p) => s + p.amount, 0);
  const workMs = paid.reduce((s, p) => s + (answers.get(p.answerId)?.tookMs ?? 0), 0);
  const hourlyUsd = paid.length > 0 && workMs > 0 ? ((total / SHANNONS_PER_CKB) * DEMO_USD_PER_CKB) / (workMs / 3_600_000) : null;
  return { today, total, tasksPaid: paid.length, workMs, hourlyUsd, demoUsdPerCkb: DEMO_USD_PER_CKB, minimumHourlyUsd: MINIMUM_HOURLY_USD };
}

function workerView(w) {
  const queued = payments.filter((p) => p.workerId === w.id && p.state === 'awaiting_channel');
  return {
    id: w.id,
    pubkey: w.pubkey,
    address: w.address,
    isJudge: w.isJudge,
    isDemo: false,
    listed: true,
    rating: null,
    skills: [],
    testState: w.testState,
    testAttemptsLeft: Math.max(0, TEST_MAX_ATTEMPTS - w.attemptsUsed),
    coinsState: w.coinsState,
    coinsTx: w.coinsTx,
    coinsDeniedReason: w.coinsDeniedReason,
    payLineState: w.payLineState,
    payLineError: w.payLineError,
    blocked: w.blocked,
    blockedReason: w.blockedReason,
    trust: {
      seen: w.goldenSeen,
      correct: w.goldenCorrect,
      percent: w.goldenSeen > 0 ? Math.round((w.goldenCorrect / w.goldenSeen) * 100) : null,
    },
    earnings: earningsView(w),
    queuedPayments: queued.length,
    queuedAmount: queued.reduce((s, p) => s + p.amount, 0),
  };
}

// A TaskView never carries the kind, the known answer or the AI's guess.
function taskView(t) {
  return {
    id: t.id,
    question: t.question,
    context: t.context,
    answerType: t.answerType,
    options: t.answerType === 'choice' ? t.options : null,
    price: t.price,
    estSeconds: EST_SECONDS_BY_TYPE[t.answerType],
    hourlyUsd: null,
    workersNeeded: t.workersNeeded,
    applyFirst: false,
    applied: false,
  };
}

function paymentView(p) {
  const t = tasks.find((x) => x.id === p.taskId);
  const a = answers.get(p.answerId);
  return {
    id: p.id,
    taskId: p.taskId,
    question: t.question,
    amount: p.amount,
    fee: p.fee,
    payer: p.payer,
    state: p.state,
    paymentHash: p.paymentHash,
    payMs: p.payMs,
    createdAt: p.createdAt,
    paidAt: p.paidAt,
    aiGuess: t.aiGuess,
    answer: a.value,
    answerType: t.answerType,
    options: t.answerType === 'choice' ? t.options : null,
    isDemoWorker: false,
  };
}

function invoiceRequestFor(p) {
  const t = tasks.find((x) => x.id === p.taskId);
  const a = answers.get(p.answerId);
  return { paymentId: p.id, amount: p.amount, payload: { taskId: t.id, answerId: a.id, type: t.answerType, value: a.value } };
}

// ---- Rules ----
/** yes_no -> boolean, choice -> option index, number -> finite number. Nothing else. */
function validValue(task, value) {
  if (task.answerType === 'yes_no') return typeof value === 'boolean';
  if (task.answerType === 'choice') return Number.isInteger(value) && value >= 0 && value < task.options.length;
  return typeof value === 'number' && Number.isFinite(value);
}

/** Pay waits in 'awaiting_channel' until the pay line is ready, then asks the wallet for an invoice. */
function releaseQueued(w) {
  if (w.payLineState !== 'ready') return;
  for (const p of payments) if (p.workerId === w.id && p.state === 'awaiting_channel') p.state = 'awaiting_invoice';
}

function createPayment(w, task, answer) {
  const p = {
    id: id('p'),
    workerId: w.id,
    taskId: task.id,
    answerId: answer.id,
    amount: task.price,
    fee: null,
    payer: task.kind === 'ai' ? 'ai' : 'server',
    state: w.payLineState === 'ready' ? 'awaiting_invoice' : 'awaiting_channel',
    paymentHash: null,
    payMs: null,
    createdAt: now(),
    paidAt: null,
  };
  payments.push(p);
  return p;
}

/** After the test passes: starting coins, then the pay line. The waits are the scenario's. */
function startOnboarding(w) {
  if (scenario.deny) {
    w.coinsState = 'denied';
    w.coinsDeniedReason = scenario.deny;
    return;
  }
  w.coinsState = 'sending';
  const failCoins = scenario.coinsFail;
  later(scenario.coinsMs * 0.3, () => {
    if (failCoins) return;
    w.coinsState = 'sent';
    w.coinsTx = '0x' + hex(32);
  });
  later(scenario.coinsMs, () => {
    if (failCoins) {
      w.coinsState = 'failed';
      return;
    }
    w.coinsState = 'confirmed';
    w.payLineState = 'opening';
    later(scenario.payLineMs, () => {
      if (scenario.payLineFail) {
        w.payLineState = 'failed';
        w.payLineError = 'Could not open the pay line after 3 tries.';
        return;
      }
      w.payLineState = 'ready';
      w.payLineError = null;
      w.channelOutpoint = '0x' + hex(32) + '00000000';
      w.channelId = '0x' + hex(32);
      releaseQueued(w);
    });
  });
}

function blockWorker(w, reason) {
  w.blocked = true;
  w.blockedReason = reason;
}

// ---- HTTP plumbing ----
function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new HttpError(413, 'too_big', 'That request is too big.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const v = JSON.parse(text);
        if (v === null || typeof v !== 'object' || Array.isArray(v)) return reject(new HttpError(400, 'bad_json', 'We could not read that request.'));
        resolve(v);
      } catch {
        reject(new HttpError(400, 'bad_json', 'We could not read that request.'));
      }
    });
    req.on('error', reject);
  });
}

function requireWorker(req) {
  const h = req.headers.authorization ?? '';
  const token = h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '';
  const w = token ? workers.get(tokens.get(token)) : undefined;
  if (!w) fail(401, 'bad_session', 'Please start again.');
  w.lastSeenAt = now();
  return w;
}

// ---- Worker API ----
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

route('GET', /^\/api\/config$/, () => ({
  network: 'testnet',
  hubPubkey: HUB_PUBKEY,
  hubWsAddr: HUB_WS_ADDR,
  watchDoorUrl: WATCH_DOOR_URL,
  startCoinsCkb: START_COINS_CKB,
  payLineCkb: PAY_LINE_CKB,
  demoUsdPerCkb: DEMO_USD_PER_CKB,
  paused: scenario.paused,
  textTasks: false,
}));

const isPubkey = (s) => typeof s === 'string' && /^[0-9a-f]{66}$/i.test(s);

route('POST', /^\/api\/worker\/challenge$/, async ({ req }) => {
  const body = await readJson(req);
  if (!isPubkey(body.pubkey)) fail(422, 'bad_pubkey', 'That wallet id does not look right.');
  const pubkey = body.pubkey.toLowerCase();
  const nonce = hex(16);
  if (!nonces.has(pubkey)) nonces.set(pubkey, new Set());
  nonces.get(pubkey).add(nonce);
  return { nonce };
});

route('POST', /^\/api\/worker\/register$/, async ({ req }) => {
  const body = await readJson(req);
  if (!isPubkey(body.pubkey)) fail(422, 'bad_pubkey', 'That wallet id does not look right.');
  const pubkey = body.pubkey.toLowerCase();
  const ls = body.lockScript;
  if (typeof body.address !== 'string' || !body.address || !ls || typeof ls.code_hash !== 'string' || typeof ls.hash_type !== 'string' || typeof ls.args !== 'string') {
    fail(422, 'bad_wallet', 'The wallet details are missing something.');
  }
  // The signature is NOT checked here (the real engine checks it). Only its presence and the nonce.
  if (typeof body.signature !== 'string' || !body.signature) fail(422, 'bad_signature', 'The wallet did not sign in.');
  if (typeof body.nonce !== 'string' || !nonces.get(pubkey)?.delete(body.nonce)) fail(401, 'bad_nonce', 'Please start again.');
  if (body.judgeCode !== undefined && typeof body.judgeCode !== 'string') fail(422, 'bad_judge_code', 'That judge code does not look right.');

  let w = workers.get(byPubkey.get(pubkey));
  if (!w) {
    w = {
      id: id('w'),
      pubkey,
      address: body.address,
      lockScript: { code_hash: ls.code_hash, hash_type: ls.hash_type, args: ls.args },
      isJudge: false,
      judgeCode: null,
      testState: 'none',
      attemptsUsed: 0,
      coinsState: 'none',
      coinsTx: null,
      coinsDeniedReason: null,
      payLineState: 'none',
      payLineError: null,
      channelOutpoint: null,
      channelId: null,
      blocked: false,
      blockedReason: null,
      goldenSeen: 0,
      goldenCorrect: 0,
      started: new Map(), // task id -> when the worker opened it
      answered: new Set(), // task ids
      settledQueue: [], // payment hashes the fake wallet has not picked up yet
      token: null,
      lastSync: null,
      lastSeenAt: null,
      createdAt: now(),
    };
    workers.set(w.id, w);
    byPubkey.set(pubkey, w.id);
  }
  if (body.judgeCode) {
    w.isJudge = true;
    w.judgeCode = body.judgeCode;
  }
  // One live session per wallet: the old token stops working.
  if (w.token) tokens.delete(w.token);
  w.token = hex(32);
  tokens.set(w.token, w.id);
  counters.registers++;
  return { token: w.token, worker: workerView(w) };
});

route('GET', /^\/api\/worker\/me$/, ({ req }) => ({ worker: workerView(requireWorker(req)) }));

function testDone(w) {
  return w.testState === 'passed' || w.attemptsUsed >= TEST_MAX_ATTEMPTS;
}

route('GET', /^\/api\/worker\/test$/, ({ req }) => {
  const w = requireWorker(req);
  if (testDone(w)) fail(409, 'test_done', w.testState === 'passed' ? 'You already passed the test.' : 'There are no test attempts left.');
  return { attempt: w.attemptsUsed + 1, questions: testTasks[w.attemptsUsed].map(taskView) };
});

route('POST', /^\/api\/worker\/test$/, async ({ req }) => {
  const w = requireWorker(req);
  if (testDone(w)) fail(409, 'test_done', w.testState === 'passed' ? 'You already passed the test.' : 'There are no test attempts left.');
  const body = await readJson(req);
  const set = testTasks[w.attemptsUsed];
  if (!Array.isArray(body.answers)) fail(422, 'bad_answers', 'Please answer all 3 questions.');
  let correct = 0;
  for (const q of set) {
    const given = body.answers.filter((a) => a && a.taskId === q.id);
    if (given.length !== 1) fail(422, 'bad_answers', 'Please answer all 3 questions.');
    if (!validValue(q, given[0].value)) fail(422, 'bad_answer', 'That answer is not in the right form.');
    if (given[0].value === q.answer) correct++;
  }
  if (body.answers.length !== set.length) fail(422, 'bad_answers', 'Please answer all 3 questions.');
  w.attemptsUsed++;
  const passed = correct >= TEST_PASS_CORRECT;
  if (passed) {
    w.testState = 'passed';
    startOnboarding(w);
  } else if (w.attemptsUsed >= TEST_MAX_ATTEMPTS) {
    w.testState = 'failed';
  }
  return { passed, correct, total: TEST_QUESTIONS, attemptsLeft: Math.max(0, TEST_MAX_ATTEMPTS - w.attemptsUsed), worker: workerView(w) };
});

/** Everything a worker must be allowed to do tasks. */
function requireCanWork(w) {
  if (w.testState !== 'passed') fail(403, 'test_required', 'Please pass the test task first.');
  if (w.blocked) fail(403, 'blocked', w.blockedReason ?? 'Your account is paused.');
}

route('GET', /^\/api\/worker\/tasks$/, ({ req }) => {
  const w = requireWorker(req);
  requireCanWork(w);
  if (scenario.paused) fail(503, 'paused', 'Tasks are paused for a moment.');
  // No starting coins means no pay line, so there is nothing this worker could be paid for.
  if (scenario.noTasks || w.coinsState === 'denied') return { tasks: [] };
  return { tasks: tasks.filter((t) => !w.answered.has(t.id)).map(taskView) };
});

function findOpenTask(w, taskId) {
  const t = tasks.find((x) => x.id === taskId);
  if (!t) fail(404, 'no_task', 'That task is no longer here.');
  if (w.answered.has(t.id)) fail(409, 'already_answered', 'You already answered this task.');
  return t;
}

route('POST', /^\/api\/worker\/tasks\/([^/]+)\/start$/, ({ req, params }) => {
  const w = requireWorker(req);
  requireCanWork(w);
  if (scenario.paused) fail(503, 'paused', 'Tasks are paused for a moment.');
  const t = findOpenTask(w, params[0]);
  // Opening the same task twice keeps the first time, so re-opening cannot shorten the measured time.
  if (!w.started.has(t.id)) w.started.set(t.id, now());
  return { startedAt: w.started.get(t.id) };
});

route('POST', /^\/api\/worker\/tasks\/([^/]+)\/answer$/, async ({ req, params }) => {
  const w = requireWorker(req);
  requireCanWork(w);
  const t = findOpenTask(w, params[0]);
  const body = await readJson(req);
  if (!validValue(t, body.value)) fail(422, 'bad_answer', 'That answer is not in the right form.');

  const at = now();
  const answer = { id: id('a'), workerId: w.id, taskId: t.id, value: body.value, check: 'pending', tookMs: at - (w.started.get(t.id) ?? at), createdAt: at };
  answers.set(answer.id, answer);
  w.answered.add(t.id);
  counters.answers++;

  const res = (check, reason, payment) => ({
    answerId: answer.id,
    check,
    reason,
    invoiceRequest: payment && payment.state === 'awaiting_invoice' ? invoiceRequestFor(payment) : null,
    queued: Boolean(payment && payment.state === 'awaiting_channel'),
  });

  if (scenario.blockNext) {
    scenario.blockNext = false;
    answer.check = 'failed';
    blockWorker(w, 'Too many of your answers did not match the known answers, so we stopped giving you tasks.');
    return res('failed', 'This answer did not pass its check. No pay for this task.', null);
  }

  if (t.kind === 'golden') {
    w.goldenSeen++;
    const right = body.value === t.answer;
    if (right) w.goldenCorrect++;
    const percent = Math.round((w.goldenCorrect / w.goldenSeen) * 100);
    if (w.goldenSeen >= HIDDEN_CHECK_MIN_SEEN && percent < HIDDEN_CHECK_MIN_PERCENT) {
      blockWorker(w, `Only ${w.goldenCorrect} of your ${w.goldenSeen} answers to questions with known answers were right. We need at least ${HIDDEN_CHECK_MIN_PERCENT} in 100, so we stopped giving you tasks.`);
    }
    if (!right) {
      answer.check = 'failed';
      return res('failed', 'This one had a known answer and yours did not match it. No pay for this task.', null);
    }
    answer.check = 'passed';
    return res('passed', null, createPayment(w, t, answer));
  }

  if (t.kind === 'majority') {
    // Pay waits until the other workers have answered. The mock decides after majorityMs.
    later(scenario.majorityMs, () => {
      if (scenario.majorityOutcome === 'agree') {
        answer.check = 'passed';
        createPayment(w, t, answer); // the invoice request reaches the page through the next sync
      } else {
        answer.check = 'failed';
      }
    });
    return res('pending', null, null);
  }

  // platform and ai tasks always pass here.
  answer.check = 'passed';
  return res('passed', null, createPayment(w, t, answer));
});

route('POST', /^\/api\/worker\/invoices$/, async ({ req }) => {
  const w = requireWorker(req);
  const body = await readJson(req);
  const hop = body.lastHop;
  const strings = [body.paymentId, body.invoice, body.paymentHash, body.ciphertext, body.iv];
  if (strings.some((s) => typeof s !== 'string' || !s) || !hop || [hop.pubkey, hop.channel_outpoint, hop.fee_rate, hop.tlc_expiry_delta].some((s) => typeof s !== 'string' || !s)) {
    fail(422, 'bad_invoice', 'The wallet sent something we could not read.');
  }
  counters.invoicePosts++;
  counters.invoicePostsByPaymentId[body.paymentId] = (counters.invoicePostsByPaymentId[body.paymentId] ?? 0) + 1;
  const p = payments.find((x) => x.id === body.paymentId && x.workerId === w.id);
  if (!p) fail(404, 'no_payment', 'We could not find that payment.');
  if (p.state !== 'awaiting_invoice') fail(409, 'not_waiting', 'This payment is already on its way.');

  p.paymentHash = body.paymentHash;
  p.state = 'paying'; // 'invoiced' lasts no time for our own payments: the server pays at once
  const [min, max] = scenario.payMs;
  const delay = Math.round(min + Math.random() * (max - min));
  later(delay, () => {
    p.state = 'paid';
    p.payMs = delay;
    p.paidAt = now();
    p.fee = p.payer === 'ai' ? Math.round(p.amount * AI_FEE_RATE) : 0;
    w.settledQueue.push(p.paymentHash);
  });
  return { payment: paymentView(p) };
});

route('POST', /^\/api\/worker\/sync$/, async ({ req }) => {
  const w = requireWorker(req);
  const body = await readJson(req);
  if (typeof body.hubConnected !== 'boolean' || !Array.isArray(body.settled) || body.settled.some((h) => typeof h !== 'string') || (body.payLine !== null && typeof body.payLine !== 'object')) {
    fail(422, 'bad_sync', 'The page sent something we could not read.');
  }
  w.lastSync = { at: now(), body };
  counters.syncs++;
  releaseQueued(w);
  const mine = payments.filter((p) => p.workerId === w.id);
  return {
    worker: workerView(w),
    invoiceRequests: mine.filter((p) => p.state === 'awaiting_invoice').map(invoiceRequestFor),
    recentPayments: mine.slice(-20).reverse().map(paymentView),
    paused: scenario.paused,
  };
});

// Written work is off in the mock: nobody has any.
route('GET', /^\/api\/worker\/work$/, ({ req }) => (requireWorker(req), { work: [] }));

route('GET', /^\/api\/worker\/payments$/, ({ req }) => {
  const w = requireWorker(req);
  return { payments: payments.filter((p) => p.workerId === w.id).reverse().map(paymentView) };
});

route('GET', /^\/api\/receipts\/([^/]+)$/, ({ params }) => {
  const p = payments.find((x) => x.id === params[0]);
  if (!p) fail(404, 'not_found', 'We could not find that receipt.');
  return { payment: paymentView(p), workerPubkey: workers.get(p.workerId).pubkey };
});

// ---- Mock-only control routes (never part of the real engine) ----
route('GET', /^\/_mock\/state$/, () => ({
  scenario,
  workers: [...workers.values()].map((w) => ({ ...workerView(w), attemptsUsed: w.attemptsUsed, judgeCode: w.judgeCode, hasSession: Boolean(w.token), lastSync: w.lastSync, lastSeenAt: w.lastSeenAt })),
  tasks, // includes kind, the known answer and the AI's guess (never sent to a worker by the real routes)
  testTasks,
  answers: [...answers.values()],
  payments,
  counters,
}));

route('POST', /^\/_mock\/scenario$/, async ({ req }) => {
  const patch = await readJson(req);
  const problem = checkScenarioPatch(patch);
  if (problem) fail(422, 'bad_scenario', problem);
  scenario = { ...scenario, ...patch };
  return { scenario };
});

route('POST', /^\/_mock\/reset$/, () => {
  resetState();
  return { ok: true, scenario };
});

route('POST', /^\/_mock\/expire-sessions$/, () => {
  const expired = tokens.size;
  tokens.clear();
  for (const w of workers.values()) w.token = null;
  return { ok: true, expired };
});

route('POST', /^\/_mock\/add-task$/, async ({ req }) => {
  const b = await readJson(req);
  const kind = b.kind ?? 'platform';
  if (typeof b.question !== 'string' || !b.question.trim()) fail(422, 'bad_task', 'A task needs a question.');
  if (!(b.answerType in PRICE_BY_TYPE)) fail(422, 'bad_task', 'answerType must be yes_no, choice or number.');
  if (!['platform', 'golden', 'majority', 'ai'].includes(kind)) fail(422, 'bad_task', 'kind must be platform, golden, majority or ai.');
  if (b.answerType === 'choice' && !(Array.isArray(b.options) && b.options.length >= 2 && b.options.every((o) => typeof o === 'string'))) fail(422, 'bad_task', 'A choice task needs at least 2 options.');
  const shape = { answerType: b.answerType, options: b.options };
  if (kind === 'golden' && !validValue(shape, b.answer)) fail(422, 'bad_task', 'A golden task needs its known `answer`.');
  if (b.aiGuess !== undefined && !validValue(shape, b.aiGuess)) fail(422, 'bad_task', 'aiGuess is not a valid answer for this task.');
  const t = makeTask({ kind, question: b.question.trim(), context: typeof b.context === 'string' ? b.context : null, answerType: b.answerType, options: b.options, answer: b.answer, aiGuess: b.aiGuess });
  tasks.push(t);
  return { task: taskView(t) };
});

// Force a worker into a state without waiting (for screenshots of rare states).
const WORKER_PATCH_FIELDS = ['testState', 'coinsState', 'coinsDeniedReason', 'payLineState', 'payLineError', 'blocked', 'blockedReason', 'attemptsUsed', 'goldenSeen', 'goldenCorrect'];
route('POST', /^\/_mock\/worker\/([0-9a-fA-F]{66})$/, async ({ req, params }) => {
  const w = workers.get(byPubkey.get(params[0].toLowerCase()));
  if (!w) fail(404, 'no_worker', 'No worker with that wallet id.');
  const patch = await readJson(req);
  for (const k of Object.keys(patch)) if (!WORKER_PATCH_FIELDS.includes(k)) fail(422, 'bad_patch', `Unknown field "${k}". Known: ${WORKER_PATCH_FIELDS.join(', ')}.`);
  Object.assign(w, patch);
  if (w.payLineState === 'ready') {
    w.channelOutpoint ??= '0x' + hex(32) + '00000000';
    w.channelId ??= '0x' + hex(32);
    releaseQueued(w);
  }
  return { worker: workerView(w) };
});

// What a fake test wallet in the page shows: the pay line as the worker's own wallet would see it.
route('GET', /^\/_mock\/wallet\/([0-9a-fA-F]{66})$/, ({ params }) => {
  const w = workers.get(byPubkey.get(params[0].toLowerCase()));
  if (!w) return { hubConnected: true, payLine: { state: 'none', local: 0, remote: 0, outpoint: null, channelId: null }, settled: [] };
  const state = w.payLineState === 'failed' ? 'none' : w.payLineState;
  const open = state === 'ready' || state === 'closing';
  const paid = paidPayments(w).reduce((s, p) => s + p.amount, 0);
  const settled = w.settledQueue;
  w.settledQueue = [];
  return {
    hubConnected: true,
    payLine: {
      state,
      local: open ? WORKER_PUT_IN_CKB * SHANNONS_PER_CKB + paid : 0,
      remote: open ? PAY_LINE_CKB * SHANNONS_PER_CKB - paid : 0,
      outpoint: open ? w.channelOutpoint : null,
      channelId: open ? w.channelId : null,
    },
    settled,
  };
});

route('POST', /^\/_mock\/wallet\/([0-9a-fA-F]{66})\/cashout$/, ({ params }) => {
  const w = workers.get(byPubkey.get(params[0].toLowerCase()));
  if (!w) fail(404, 'no_worker', 'No worker with that wallet id.');
  if (scenario.cashOutFail) fail(500, 'cashout_failed', 'The pay line could not be closed.');
  if (w.payLineState !== 'ready') fail(409, 'no_pay_line', 'There is no open pay line to close.');
  w.payLineState = 'closing';
  later(CASH_OUT_MS, () => {
    w.payLineState = 'closed';
  });
  return { txHash: '0x' + hex(32) };
});

// ---- Server ----
const server = http.createServer(async (req, res) => {
  const started = now();
  const url = new URL(req.url ?? '/', 'http://mock');
  // Control routes answer on /_mock/... and on /api/_mock/... (the Next rewrite only forwards /api/*).
  const path = url.pathname.replace(/^\/api\/_mock\//, '/_mock/').replace(/\/$/, '') || '/';
  const isMock = path.startsWith('/_mock/');
  counters.requests++;
  let status = 200;
  try {
    if (scenario.down && !isMock) {
      // What a dead upstream looks like: an error status and a body that is not JSON.
      status = 503;
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Service Unavailable');
      return;
    }
    let pathKnown = false;
    for (const r of routes) {
      const m = r.pattern.exec(path);
      if (!m) continue;
      pathKnown = true;
      if (r.method !== req.method) continue;
      send(res, 200, await r.handler({ req, url, params: m.slice(1).map(decodeURIComponent) }));
      return;
    }
    if (pathKnown) fail(405, 'wrong_method', 'That is not how this address is used.');
    fail(404, 'not_found', 'There is nothing at this address.');
  } catch (e) {
    if (e instanceof HttpError) {
      status = e.status;
      send(res, e.status, e.body);
    } else {
      status = 500;
      console.error(e);
      send(res, 500, { error: 'mock_bug', message: 'The mock server hit a bug. See its log.' });
    }
  } finally {
    if (!QUIET) console.log(`${req.method} ${url.pathname} ${status} ${now() - started}ms`);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock engine (NOT the real server) on http://127.0.0.1:${PORT}  pid ${process.pid}`);
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use.` : e);
  process.exit(1);
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const t of timers) clearTimeout(t);
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  });
}
