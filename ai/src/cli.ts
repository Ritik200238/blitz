// Ask a human from the command line (from ai/):
//
//   node --experimental-strip-types src/cli.ts "Does this Spanish line sound natural?" --type yes_no --max 3 --language es
//   node --experimental-strip-types src/cli.ts "Which reads best?" --type choice --options "First|Second|Third" --max 4 --guess 2
//   node --experimental-strip-types src/cli.ts "Does this Tamil ad sound natural?" --type yes_no --max 3 --language ta --workers 3
//   node --experimental-strip-types src/cli.ts "OK to send this refund note?" --type yes_no --max 3 --signoff --deadline 60 --context "..."
//   node --experimental-strip-types src/cli.ts "What does 1 litre of milk cost near you, in your local money?" --type number --max 5 --workers 3
//   node --experimental-strip-types src/cli.ts "Is the pharmacy open? Photo of the door." --type yes_no --max 5 --photo --near "-23.5558,-46.6620,500"
//   node --experimental-strip-types src/cli.ts "Is this medicine label readable?" --type yes_no --max 3 --sure 0.9 --budget 15
//   node --experimental-strip-types src/cli.ts "Is this medicine label readable?" --type yes_no --max 3 --sure 0.9 --quote
//   (or: npm run ask -- "question" --type yes_no --max 3)
//
//   --max       the most to pay ONE person, in CKB
//   --sure      how sure the answer must be, 0.6 to 0.99: the fewest people who could be enough are asked, then more until it is, or --budget is used up
//   --budget    with --sure: the most the WHOLE question may cost, in coins (default: --max plus our fee, for 7 people)
//   --quote     ask nobody: only say what this question would cost and how long it usually takes
//   --key       a name for this ask (8-80 letters, digits, - or _): asking again with it never asks twice
//   --guess     the AI's own guess: yes / no, an option number starting at 1, or a number
//   --language  only people who speak this language answer (es, pt, ar, hi, id, sw, ... see LANGUAGE_NAMES)
//   --signoff   a human yes before an action: yes/no only, yes = approve; --deadline <seconds> (30-1800, default 120)
//   --photo     the person must attach a photo; it is saved after paying (--photo-dir, default the current folder)
//   --near      only people near a place answer: "lat,lng,radius in metres" (200 to 50000)
//   --service   send the question to the running demo AI program (shares its spending limit)
//               instead of paying from this process (which starts with a fresh limit)
//   --json      print the result as JSON at the end
//
// Settings (API key, wallet address, limits) come from the environment or ai/.env: see src/config.ts.
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, loadConfig } from './config.ts';
import { ckb, createAskHuman, type BlitzApi } from './index.ts';
import type { AskQuestion, AskResult, HumanPhoto, Step } from './client/types.ts';
import { ckbText, describeStep, moneyNote, setMoneyUnit, waitText } from './words.ts';
import { CONFIDENCE, LANGUAGE_NAMES, NEAR_RADIUS, isLanguageCode, type AnswerType, type AnswerValue, type NearPlace } from './wire.ts';
import { isAnswerType, isSafeId } from './answers.ts';

const USAGE = `usage: node --experimental-strip-types src/cli.ts "<question>" --type yes_no|choice|number --max <coins>
       [--options "a|b|c"] [--workers 1|3 | --sure 0.9 [--budget <coins>]] [--quote] [--key <name>] [--guess <value>] [--context "<text>"] [--service] [--json]
       [--language <code>] [--pool crowd|mine|mine_then_crowd] [--public] [--signoff [--deadline <seconds>]] [--photo [--photo-dir <folder>]] [--near "lat,lng,metres"]
       --balance            show this key's prepaid balance
       --speed [--type t]   how many people are online and how fast they usually answer
       --topup <coins>      get an invoice that adds <coins> to the prepaid balance (pay it from any Fiber wallet)`;

function die(message: string): never {
  console.error(message);
  process.exit(2);
}

function parseGuess(type: AnswerType, raw: string): AnswerValue {
  if (type === 'yes_no') {
    if (/^(yes|y|true)$/i.test(raw)) return true;
    if (/^(no|n|false)$/i.test(raw)) return false;
    return die('--guess for a yes/no question must be yes or no');
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return die('--guess must be a number');
  // On the command line options are counted from 1, like a person would.
  return type === 'choice' ? n - 1 : n;
}

/** "lat,lng,metres" from the command line. */
function parseNear(raw: string): NearPlace | null {
  const parts = raw.split(',').map((p) => p.trim());
  if (parts.length !== 3 || parts.some((p) => p === '')) return null;
  const [lat, lng, radiusM] = parts.map(Number) as [number, number, number];
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) return null;
  return Number.isSafeInteger(radiusM) && radiusM >= NEAR_RADIUS.minM && radiusM <= NEAR_RADIUS.maxM ? { lat, lng, radiusM } : null;
}

/**
 * Writes each paid answer's photo to a file. Through the demo AI program only fingerprints come back, so the
 * picture is fetched here and checked against its fingerprint the same way.
 */
async function savePhotos(result: Extract<AskResult, { ok: true }>, api: BlitzApi, dir: string): Promise<void> {
  const listed = (result.photos ?? []) as unknown[];
  for (const [i, entry] of listed.entries()) {
    let id: string | undefined;
    let bytes: Uint8Array | null = null;
    if (typeof entry === 'string') {
      id = result.receipts[i];
      const got = id === undefined ? null : await api.photo(result.taskId, id);
      bytes = got !== null && createHash('sha256').update(got).digest('hex') === entry ? got : null;
    } else if (entry !== null && typeof entry === 'object') {
      ({ paymentId: id, bytes } = entry as HumanPhoto);
    }
    if (id === undefined || !isSafeId(id) || bytes === null) {
      console.log(`Photo ${i + 1}: could not be fetched.`);
      continue;
    }
    const file = path.resolve(dir, `blitz-photo-${id}.jpg`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
    console.log(`Photo ${i + 1}: ${file}`);
  }
}

/** The answer in words a person reads: "yes", "option 2: Second", "42". */
function answerText(type: AnswerType, value: AnswerValue | undefined, options: string[] | undefined): string {
  if (value === undefined) return '(none)';
  if (type === 'yes_no') return value === true ? 'yes' : 'no';
  if (type === 'choice' && typeof value === 'number') return `option ${value + 1}: ${options?.[value] ?? '?'}`;
  return String(value);
}

async function viaService(question: AskQuestion, serviceUrl: string, token: string | undefined, onStep: (s: Step) => void): Promise<AskResult> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-blitz-ai': '1', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  type View = { taskId: string | null; state: 'running' | 'done'; timeline: Step[]; result: AskResult | null };
  let view = (await (await fetch(`${serviceUrl}/ask?wait=0`, { method: 'POST', headers, body: JSON.stringify(question) })).json()) as View;
  let shown = 0;
  for (;;) {
    for (const step of view.timeline.slice(shown)) onStep(step);
    shown = view.timeline.length;
    if (view.state === 'done' && view.result) return view.result;
    if (!view.taskId) throw new Error('the demo AI program gave no task id');
    await new Promise((r) => setTimeout(r, 300));
    view = (await (await fetch(`${serviceUrl}/ask/${view.taskId}`, { headers })).json()) as View;
  }
}

/** --speed: the answer-speed estimate, before asking. */
async function speedCommand(type: string | undefined): Promise<number> {
  if (type !== undefined && !isAnswerType(type)) return die('--type must be yes_no, choice or number');
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) return die(e.message);
    throw e;
  }
  const e = await createAskHuman(config.blitz).api.estimate(type);
  if (e === null) return die('Could not read the estimate from the Blitz server.');
  const who = e.online > 0 ? `${e.online} ${e.online === 1 ? 'person' : 'people'} online now` : e.demoOnline ? 'Nobody online now; our demo worker answers if nobody does' : 'Nobody online now';
  const usual =
    e.usualMs === null
      ? 'not enough answers yet to say how fast'
      : `usually answered in about ${waitText(e.usualMs)} (last day, ${e.sample} questions, ${e.byPerson} answered first by a person)`;
  console.log(`${who}; ${usual}.`);
  return 0;
}

/** --balance and --topup: a prepaid key's money at Blitz. */
async function prepaidCommand(topup: string | undefined): Promise<number> {
  let config;
  try {
    config = loadConfig();
    setMoneyUnit(config.blitz.coin ?? 'ckb');
  } catch (e) {
    if (e instanceof ConfigError) return die(e.message);
    throw e;
  }
  const api = createAskHuman(config.blitz).api;
  if (topup !== undefined) {
    const coins = Number(topup);
    if (!Number.isFinite(coins) || coins <= 0) return die('--topup needs an amount in whole coins, like 5');
    const r = await api.topup(coins);
    if (r.kind === 'refused') {
      const why = {
        not_prepaid: 'This API key pays with its own Fiber node, not from a balance. Ask the Blitz team for a prepaid key.',
        bad_amount: 'The server refused that amount (too small or too large).',
        too_many: 'You have several unpaid top-ups. Pay or let them run out first.',
        unauthorized: 'The server did not accept the API key.',
        server_error: 'The server gave an answer that makes no sense.',
      }[r.reason];
      return die(why);
    }
    console.log(`Pay this invoice from any Fiber wallet to add ${ckbText(r.amount)} (valid until ${new Date(r.expiresAt).toISOString()}):\n`);
    console.log(r.invoice);
    console.log('\nThe balance goes up a few seconds after it is paid. Check with --balance.');
    return 0;
  }
  const b = await api.prepaid();
  if (b === null) return die('Could not read the balance from the Blitz server.');
  if (!b.prepaid) {
    console.log('This API key pays with its own Fiber node, so it has no prepaid balance.');
    return 0;
  }
  console.log(`Prepaid balance: ${ckbText(b.balance)}. Held by running questions: ${ckbText(b.held)}. Free: ${ckbText(b.available)}.`);
  return 0;
}

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        type: { type: 'string' },
        max: { type: 'string' },
        options: { type: 'string' },
        workers: { type: 'string' },
        sure: { type: 'string' },
        budget: { type: 'string' },
        quote: { type: 'boolean', default: false },
        key: { type: 'string' },
        guess: { type: 'string' },
        context: { type: 'string' },
        language: { type: 'string' },
        pool: { type: 'string' },
        public: { type: 'boolean' },
        signoff: { type: 'boolean', default: false },
        deadline: { type: 'string' },
        photo: { type: 'boolean', default: false },
        'photo-dir': { type: 'string' },
        near: { type: 'string' },
        service: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        balance: { type: 'boolean', default: false },
        speed: { type: 'boolean', default: false },
        topup: { type: 'string' },
      },
    });
  } catch (e) {
    return die(`${e instanceof Error ? e.message : String(e)}\n${USAGE}`);
  }
  const { values, positionals } = parsed;
  if (values.balance || values.topup !== undefined) return prepaidCommand(values.topup);
  if (values.speed) return speedCommand(values.type);
  if (values.help || positionals.length !== 1 || !values.type || !values.max) return die(USAGE);
  if (!isAnswerType(values.type)) return die('--type must be yes_no, choice or number');
  const answerType = values.type;

  let maxPrice: number;
  try {
    maxPrice = ckb(values.max);
  } catch {
    return die('--max must be an amount in whole coins of the pay coin (AI_COIN), like 0.05');
  }
  const question: AskQuestion = { question: positionals[0] as string, answerType, maxPrice };
  if (values.options !== undefined) question.options = values.options.split('|').map((o) => o.trim());
  if (values.workers !== undefined) {
    if (values.workers !== '1' && values.workers !== '3') return die('--workers must be 1 or 3');
    question.workers = values.workers === '3' ? 3 : 1;
  }
  if (values.sure !== undefined) {
    const sure = Number(values.sure);
    if (!(sure >= CONFIDENCE.min && sure <= CONFIDENCE.max)) return die(`--sure must be a number from ${CONFIDENCE.min} to ${CONFIDENCE.max} (0.9 = 90% sure)`);
    if (values.workers !== undefined) return die('use --sure or --workers, not both');
    if (values.signoff) return die('--signoff takes no --sure; use --workers 3 for three people');
    question.needConfidence = sure;
    if (values.budget !== undefined) {
      try {
        question.maxBudget = ckb(values.budget);
      } catch {
        return die('--budget must be an amount in whole coins of the pay coin, like 0.5');
      }
    }
  } else if (values.budget !== undefined) return die('--budget only goes with --sure');
  if (values.key !== undefined) {
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(values.key)) return die('--key must be 8 to 80 letters, digits, - or _');
    question.idempotencyKey = values.key;
  }
  if (values.context !== undefined) question.context = values.context;
  if (values.guess !== undefined) question.guess = parseGuess(answerType, values.guess);
  if (values.language !== undefined) {
    if (!isLanguageCode(values.language)) return die(`--language must be one of: ${Object.keys(LANGUAGE_NAMES).join(', ')}`);
    question.language = values.language;
  }
  if (values.pool !== undefined) {
    if (values.pool !== 'crowd' && values.pool !== 'mine' && values.pool !== 'mine_then_crowd') return die('--pool must be crowd, mine or mine_then_crowd');
    question.pool = values.pool;
  }
  if (values.public) question.public = true;
  if (values.signoff) {
    if (answerType !== 'yes_no') return die('--signoff needs --type yes_no (yes = approve)');
    question.purpose = 'signoff';
    if (values.deadline !== undefined) {
      const d = Number(values.deadline);
      if (!Number.isSafeInteger(d) || d < 30 || d > 1800) return die('--deadline must be whole seconds from 30 to 1800');
      question.deadlineSeconds = d;
    }
  } else if (values.deadline !== undefined) return die('--deadline only goes with --signoff');
  if (values.photo) {
    if (values.signoff) return die('--photo does not go with --signoff');
    question.photo = true;
  } else if (values['photo-dir'] !== undefined) return die('--photo-dir only goes with --photo');
  if (values.near !== undefined) {
    const near = parseNear(values.near);
    if (!near) return die('--near must be "latitude,longitude,metres" with metres from 200 to 50000');
    question.near = near;
  }

  let config;
  try {
    config = loadConfig();
    setMoneyUnit(config.blitz.coin ?? 'ckb');
  } catch (e) {
    if (e instanceof ConfigError) return die(e.message);
    throw e;
  }

  const t0 = Date.now();
  const onStep = (step: Step) => console.log(`${String(((step.at - t0) / 1000).toFixed(2)).padStart(7)}s  ${describeStep(step)}`);
  console.log(`Q: ${question.question}`);
  console.log(`   answer type ${answerType}, max price ${ckbText(maxPrice)} per person${question.workers === 3 ? ', 3 people (majority wins)' : ''}${question.needConfidence === undefined ? '' : `, until ${Math.round(question.needConfidence * 100)}% sure`}\n`);

  const blitz = createAskHuman(config.blitz);
  if (values.quote) {
    const quote = await blitz.quote(question);
    if (quote === null) return die('The Blitz server gave no price. Is it running?');
    if ('refused' in quote) return die(`No price: ${quote.refused}${quote.requiredPrice === null ? '' : ` (one person costs ${ckbText(quote.requiredPrice)})`}`);
    const people = quote.minWorkers === quote.maxWorkers ? `${quote.minWorkers}` : `${quote.minWorkers} to ${quote.maxWorkers}`;
    console.log(`Would ask ${people} ${quote.maxWorkers === 1 ? 'person' : 'people'}: ${ckbText(quote.price)} each${quote.fee > 0 ? ` + ${ckbText(quote.fee)} fee` : ''}.`);
    console.log(`Cost: ${quote.minCost === quote.maxCost ? ckbText(quote.minCost) : `${ckbText(quote.minCost)} to ${ckbText(quote.maxCost)}`}. ${moneyNote()}`);
    if (quote.estimate) {
      const e = quote.estimate;
      console.log(`${e.online} ${e.online === 1 ? 'person' : 'people'} online now${e.usualMs === null ? '' : `, usually answered in about ${waitText(e.usualMs)}`}.`);
    }
    console.log('Nothing was asked and nothing was paid.');
    return 0;
  }
  const result = values.service
    ? await viaService(question, `http://127.0.0.1:${config.port}`, config.serviceToken, onStep)
    : await blitz.askHuman(question, { onStep, onDebug: (line) => console.error(`           (debug) ${line}`) });

  console.log('');
  if (result.ok) {
    console.log(`HUMAN ANSWER: ${answerText(answerType, result.answer, question.options)}${result.workers > 1 ? `  (${result.votes} of ${result.workers} agreed)` : ''}`);
    if (result.confidence !== undefined) {
      console.log(`HOW SURE:     ${Math.round(result.confidence * 100)}%${result.confidenceReached ? '' : '  (NOT as sure as asked: the budget or the time ran out first)'}`);
    }
    if (question.guess !== undefined) console.log(`AI'S GUESS:   ${answerText(answerType, question.guess, question.options)}${question.guess === result.answer ? '  (same)' : '  (different)'}`);
  } else {
    console.log(`NO ANSWER: ${result.message}`);
    if (result.requiredPrice !== undefined) console.log(`           This kind of question costs ${ckbText(result.requiredPrice)} per person.`);
  }
  console.log(`Paid ${ckbText(result.paid)} + ${ckbText(result.fee)} fee${result.payMs === null ? '' : `, payment took ${result.payMs} ms`}. ${moneyNote()}`);
  if (result.receipts.length > 0) console.log(`Receipts: ${result.receipts.join(', ')}`);
  if (result.ok && question.photo) await savePhotos(result, blitz.api, values['photo-dir'] ?? '.');
  if (result.ok && result.distancesM?.length) console.log(`Distance from the place: ${result.distancesM.map((d) => `about ${d} m`).join(', ')}`);
  // Picture bytes are saved to files above; printing them would bury everything else.
  if (values.json) console.log(JSON.stringify(result, (key, v: unknown) => (key === 'bytes' ? undefined : v), 2));
  return result.ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
