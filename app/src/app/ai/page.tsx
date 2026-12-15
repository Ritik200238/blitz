'use client';
// "Be the AI": watch the demo AI ask a person, pay, and unlock the answer. Anyone can press a ready-made
// question; a judge code also lets you type your own. The page never holds money or keys: it asks our server
// (/api/be-the-ai). When our demo robot answered instead of a person, the page says so in plain words.
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LANGUAGE_CODES, LANGUAGES, NEAR_RULES, SIGNOFF_DEADLINE, SKILL_RULES, type AnswerType, type AnswerValue, type LanguageCode } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';
import { SpeedEstimate } from '@/components/speed-estimate';
import { ProofPhotos } from '@/components/proof-photos';
import { SureMeter } from '@/components/sure-meter';
import { TrySure } from '@/components/try-sure';

/** Our prices, in the coin this site pays in (the demo AI pays in the same coin). */
const PRICE_BY_TYPE = SCREEN_COIN.prices;
import { ApiProblem, forgetJudgeCode, getAsk, getExamples, getStatus, readAccess, saveJudgeCode, startAsk, startExample, type Access, type AskBody, type AskView, type Example, type StatusView } from './api';
import { answerWords, money, moneyRounded, reasonWords, seconds, stepLine, type Tone } from './words';
import { SiteHeader } from '@/components/site-header';
import { ConnectYourAi } from './connect';

const CARD = 'rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card p-5';
const BTN = 'inline-flex h-11 items-center justify-center rounded-full px-5 text-sm font-bold transition-colors disabled:pointer-events-none disabled:opacity-50';
const BTN_PRIMARY = `${BTN} bg-brand text-on-brand shadow-[4px_4px_0_var(--ink)] hover:bg-brand-deep active:translate-x-[2px] active:translate-y-[2px] active:shadow-[2px_2px_0_var(--ink)]`;
const BTN_SECOND = `${BTN} bg-sunk text-ink hover:bg-line`;
const INPUT = 'h-11 w-full rounded-control border border-line-strong bg-card px-3 text-base text-ink placeholder:text-ink-3';
const LABEL = 'mb-1 block text-sm font-medium text-ink-2';

const TYPES: { id: AnswerType; label: string }[] = [
  { id: 'yes_no', label: 'Yes / no' },
  { id: 'choice', label: 'Pick one' },
  { id: 'number', label: 'A number' },
];
const EXAMPLES: Record<AnswerType, string> = {
  yes_no: 'An AI support agent wants to send this to an upset customer: "As per policy, nothing can be done." OK to send?',
  choice: 'Which name would make you trust a new home-food delivery service more?',
  number: 'In your area today, what does 1 litre of milk cost, in your local money?',
  // Written work is asked through the API (prepaid keys); this page asks the three checkable kinds.
  text: 'In two or three sentences: what does the busiest market near you sell, and when is it open?',
};
const PHOTO_EXAMPLE = 'Is the pharmacy on this corner open right now? Photo of the door.';
const RADII: [number, string][] = [[200, '200 m'], [500, '500 m'], [2_000, '2 km'], [10_000, '10 km'], [50_000, '50 km']];

/** "lat, lng" as typed (what map apps give when you copy a point). */
function parsePoint(text: string): { lat: number; lng: number } | null {
  const parts = text.split(',').map((p) => p.trim());
  if (parts.length !== 2 || parts.some((p) => p === '')) return null;
  const lat = Number(parts[0]);
  const lng = Number(parts[1]);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

/** A long answer (a chosen name) is set smaller on a phone, so no word is cut in half in its column. */
const answerSize = (text: string) => (text.split(' ').some((word) => word.length > 6) ? 'text-xl sm:text-3xl' : 'text-3xl');

/** "Until sure" on this page: the targets offered, the most people, and how long people are asked. */
const SURE_TARGETS = [0.8, 0.9, 0.95] as const;
const SURE_PEOPLE = 5;
const SURE_SECONDS = 180;
/** The skill our demo robot's answer is weighed with: the lowest we ever use (engine SKILL_RULES.min). */
const ROBOT_SKILL = Math.round(SKILL_RULES.min * 100);
const TONE_DOT: Record<Tone, string> = { plain: 'bg-ink-3', wait: 'bg-wait', money: 'bg-money', bad: 'bg-bad' };

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`h-11 rounded-full border px-4 text-sm font-bold transition-colors ${on ? 'border-brand bg-brand text-on-brand' : 'border-line-strong bg-card text-ink hover:bg-sunk'}`}
    >
      {children}
    </button>
  );
}

export default function BeTheAiPage() {
  const [access, setAccess] = useState<Access | null>(null);
  const [typedCode, setTypedCode] = useState('');
  const [codeProblem, setCodeProblem] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusView | null>(null);

  const [question, setQuestion] = useState('');
  const [answerType, setAnswerType] = useState<AnswerType>('yes_no');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [maxPrice, setMaxPrice] = useState(String(PRICE_BY_TYPE.yes_no / SCREEN_COIN.screen.per));
  const [workers, setWorkers] = useState<1 | 3>(1);
  /** "Until sure": the target (0.8, 0.9 or 0.95), or null for a fixed number of people. */
  const [sure, setSure] = useState<number | null>(null);
  const [language, setLanguage] = useState<LanguageCode | ''>('');
  const [signoff, setSignoff] = useState(false);
  const [deadline, setDeadline] = useState(String(SIGNOFF_DEADLINE.defaultSeconds));
  const [photo, setPhoto] = useState(false);
  const [nearOn, setNearOn] = useState(false);
  const [point, setPoint] = useState('');
  const [radius, setRadius] = useState(500);
  const [pointProblem, setPointProblem] = useState<string | null>(null);
  const [guessYesNo, setGuessYesNo] = useState<boolean | null>(null);
  const [guessChoice, setGuessChoice] = useState<number | null>(null);
  const [guessNumber, setGuessNumber] = useState('');

  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [view, setView] = useState<AskView | null>(null);
  const [asked, setAsked] = useState<{ type: AnswerType; options: string[] | null; guess: AnswerValue | null; startedAt: number } | null>(null);
  const [nowMs, setNowMs] = useState(0);
  const [examples, setExamples] = useState<Example[]>([]);
  const [examplesUnreachable, setExamplesUnreachable] = useState(false);
  /** Where the running question was started, so its story appears next to what was pressed. */
  const [from, setFrom] = useState<'example' | 'form'>('example');
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hasAccess = Boolean(access && (access.judgeCode || access.adminPassword));
  const isSignoff = signoff && answerType === 'yes_no';
  const wantsPhoto = photo && !isSignoff;
  const price = PRICE_BY_TYPE[answerType] + (wantsPhoto ? SCREEN_COIN.photoFee : 0);
  const example = wantsPhoto && answerType === 'yes_no' ? PHOTO_EXAMPLE : EXAMPLES[answerType];

  const refreshStatus = useCallback(async (who: Access) => {
    try {
      setStatus(await getStatus(who));
      setCodeProblem(null);
      return true;
    } catch (e) {
      if (e instanceof ApiProblem && e.status === 401) {
        setCodeProblem(e.message);
        return false;
      }
      return true; // a hiccup is not a wrong code
    }
  }, []);

  useEffect(() => {
    const found = readAccess();
    setAccess(found);
    if (found.judgeCode || found.adminPassword) void refreshStatus(found);
    return () => { if (pollRef.current) clearTimeout(pollRef.current); };
  }, [refreshStatus]);

  // The ready-made questions come from our server. If it cannot be reached, say so and keep asking: an empty
  // page with no word of why looks broken for good.
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const load = () => {
      getExamples().then(
        (list) => { if (alive) { setExamples(list); setExamplesUnreachable(false); } },
        () => { if (alive) { setExamplesUnreachable(true); retry = setTimeout(load, 5_000); } },
      );
    };
    load();
    return () => { alive = false; clearTimeout(retry); };
  }, []);

  // A ticking clock only while a question is out, for the "waiting 12 s" line.
  const running = view?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNowMs(Date.now()), 250);
    return () => clearInterval(t);
  }, [running]);

  const pickType = (t: AnswerType) => {
    setAnswerType(t);
    // The price follows the kind of question, unless the judge chose a higher max themselves.
    setMaxPrice((old) => (Number(old) * SCREEN_COIN.screen.per >= PRICE_BY_TYPE[t] && Number(old) !== PRICE_BY_TYPE[answerType] / SCREEN_COIN.screen.per ? old : String(PRICE_BY_TYPE[t] / SCREEN_COIN.screen.per)));
  };

  // Switching the photo on or off changes the price; the max follows it.
  const pickPhoto = (on: boolean) => {
    setPhoto(on);
    setMaxPrice(String((PRICE_BY_TYPE[answerType] + (on ? SCREEN_COIN.photoFee : 0)) / SCREEN_COIN.screen.per));
  };

  const useMyLocation = () => {
    setPointProblem(null);
    if (!navigator.geolocation) return setPointProblem('This browser cannot tell where you are.');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => setPoint(`${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)}`),
      () => setPointProblem('Your location could not be read. Type the point instead.'),
      { enableHighAccuracy: true, timeout: 20_000 },
    );
  };

  const useCode = async () => {
    const code = typedCode.trim();
    if (!code) return;
    const who: Access = { judgeCode: code, adminPassword: null };
    if (await refreshStatus(who)) {
      saveJudgeCode(code);
      setAccess(who);
    }
  };

  const poll = useCallback((who: Access, taskId: string) => {
    pollRef.current = setTimeout(async () => {
      try {
        const next = await getAsk(who, taskId);
        setView(next);
        if (next.state === 'done') {
          setBusy(false);
          if (who.judgeCode || who.adminPassword) void refreshStatus(who);
          return;
        }
      } catch (e) {
        // 404: forgotten. 401 without a code: an example our server no longer remembers (it restarted).
        if (e instanceof ApiProblem && (e.status === 404 || (e.status === 401 && !who.judgeCode && !who.adminPassword))) {
          setProblem(e.status === 401 ? 'We lost track of that question. Please press it again.' : e.message);
          setBusy(false);
          return;
        }
        // Anything else is a hiccup: keep asking.
      }
      poll(who, taskId);
    }, 500);
  }, [refreshStatus]);

  const cleanOptions = options.map((o) => o.trim()).filter((o) => o !== '');
  const maxShannons = Math.round(Number(maxPrice) * SCREEN_COIN.screen.per);
  const formProblem =
    question.trim().length < 3 ? 'Type a question first.'
    : answerType === 'choice' && cleanOptions.length < 2 ? 'Give at least two options.'
    : answerType === 'choice' && new Set(cleanOptions.map((o) => o.toLowerCase())).size !== cleanOptions.length ? 'Two options are the same.'
    : !Number.isFinite(maxShannons) || maxShannons <= 0 ? 'Set a max price.'
    : answerType === 'number' && guessNumber.trim() !== '' && !Number.isFinite(Number(guessNumber)) ? "The AI's guess must be a number."
    : signoff && answerType === 'yes_no' && !(Number.isInteger(Number(deadline)) && Number(deadline) >= SIGNOFF_DEADLINE.minSeconds && Number(deadline) <= SIGNOFF_DEADLINE.maxSeconds)
      ? `The deadline must be ${SIGNOFF_DEADLINE.minSeconds} to ${SIGNOFF_DEADLINE.maxSeconds} seconds.`
    : nearOn && !parsePoint(point) ? 'Give the place as "latitude, longitude", or use your location.'
    : isSignoff && sure !== null ? 'A sign-off is one person approving: pick 1 or 3 people, not Until sure.'
    : null;

  const ask = async () => {
    if (!access || formProblem || busy) return;
    const guess: AnswerValue | null =
      answerType === 'yes_no' ? guessYesNo
      : answerType === 'choice' ? (guessChoice !== null && guessChoice < cleanOptions.length ? guessChoice : null)
      : guessNumber.trim() === '' ? null : Number(guessNumber);
    const body: AskBody = { question: question.trim(), answerType, maxPrice: maxShannons };
    if (sure === null) body.workers = workers;
    else {
      body.needConfidence = sure;
      body.maxBudget = maxShannons * SURE_PEOPLE;
      body.deadlineSeconds = SURE_SECONDS;
    }
    if (answerType === 'choice') body.options = cleanOptions;
    if (guess !== null) body.guess = guess;
    if (language !== '') body.language = language;
    if (isSignoff) {
      body.purpose = 'signoff';
      body.deadlineSeconds = Math.round(Number(deadline));
    }
    if (wantsPhoto) body.photo = true;
    const place = nearOn ? parsePoint(point) : null;
    if (place) body.near = { ...place, radiusM: radius };
    setBusy(true);
    setProblem(null);
    setView(null);
    setFrom('form');
    setAsked({ type: answerType, options: answerType === 'choice' ? cleanOptions : null, guess, startedAt: Date.now() });
    setNowMs(Date.now());
    try {
      const first = await startAsk(access, body);
      setView(first);
      if (first.state === 'done' || !first.taskId) {
        setBusy(false);
        void refreshStatus(access);
      } else poll(access, first.taskId);
    } catch (e) {
      setBusy(false);
      setProblem(
        e instanceof ApiProblem
          ? e.code === 'price_too_low' && e.price !== null
            ? `Your max price is too low. This kind of question costs ${money(e.price)} per person. Nothing was asked.`
            : e.message
          : 'Something went wrong. Please try again.',
      );
    }
  };

  const askExample = async (ex: Example) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setView(null);
    setFrom('example');
    setAsked({ type: ex.answerType, options: ex.options, guess: ex.guess, startedAt: Date.now() });
    setNowMs(Date.now());
    try {
      const first = await startExample(ex.id);
      setView(first);
      if (first.state === 'done' || !first.taskId) setBusy(false);
      else poll({ judgeCode: null, adminPassword: null }, first.taskId);
    } catch (e) {
      setBusy(false);
      setProblem(e instanceof ApiProblem ? e.message : 'Something went wrong. Please try again.');
    }
  };

  /** The photo question needs a person with a camera, so it fills in the form for a judge instead of one press. */
  const setUpPhotoQuestion = () => {
    setAnswerType('yes_no');
    setSignoff(false);
    setQuestion(PHOTO_EXAMPLE);
    pickPhoto(true);
    setGuessYesNo(true);
    document.getElementById('own')?.scrollIntoView({ behavior: 'smooth' });
  };

  const result = view?.result ?? null;
  const robot = result?.robot ?? null;
  const answers = result?.workers ?? 1;
  const allRobot = robot !== null && robot.answers >= answers;
  const lines = (view?.timeline ?? []).map((s) => ({ s, line: stepLine(s, allRobot, view?.sure ?? null) })).filter((x) => x.line !== null);
  // Only the newest "waiting" line is kept, so the list reads as a story and not as a log.
  const lastWaiting = lines.map((x) => x.s.step).lastIndexOf('waiting');
  const shown = lines.filter((x, i) => x.s.step !== 'waiting' || i === lastWaiting);
  const firstAt = view?.timeline[0]?.at ?? asked?.startedAt ?? 0;

  const outcome = (
    <>
        {(view || busy) && (
          <section className={CARD} aria-live="polite">
            <h2 className="text-2xl font-extrabold text-ink">What the AI is doing</h2>
            {view?.sure && running && <div className="mt-4"><SureMeter sure={view.sure} running /></div>}
            <ol className="mt-4 flex flex-col gap-4">
              {shown.length === 0 && <li className="text-ink-2">Sending your question…</li>}
              {shown.map(({ s, line }, i) => (
                <li key={`${s.step}-${s.at}-${i}`} className="flex gap-3">
                  <span aria-hidden className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${TONE_DOT[line!.tone]} ${s.step === 'waiting' && running ? 'motion-safe:animate-pulse' : ''}`} />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">
                      {line!.title}
                      {s.step === 'waiting' && running && nowMs > s.at ? `, ${Math.floor((nowMs - s.at) / 1000)} s` : ''}
                    </p>
                    {line!.detail && <p className="text-sm text-ink-2">{line!.detail}</p>}
                  </div>
                  <span className="shrink-0 tabular-nums text-xs text-ink-3">+{((s.at - firstAt) / 1000).toFixed(2)} s</span>
                </li>
              ))}
            </ol>
            {running && (
              <p className="mt-4 text-sm text-ink-3">
                People get the first chance to answer. If nobody takes it, our demo robot steps in so you can still see the payment.
              </p>
            )}
          </section>
        )}

        {result && asked && (
          result.ok && result.answer !== undefined ? (
            <section className="overflow-hidden rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)]" aria-label="The answer">
              <div className="bg-sun px-6 pb-6 pt-6">
                <p className="text-sm font-bold text-ink">Unlocked by the payment</p>
                {robot && (
                  <p className="mt-3 rounded-control bg-card p-3 text-sm font-semibold text-ink">
                    {allRobot ? 'Demo robot, not a person. ' : `${robot.answers} of ${answers} answers came from our demo robot, not a person. `}
                    {robot.scripted ? 'No person was online, so it gave the answer we wrote for this example.' : 'No person was online, so it guessed at random. The payment is real; the answer means nothing.'}
                  </p>
                )}
                <div className="mt-4 grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-sm text-ink-2">{allRobot ? 'The robot said' : 'The human said'}</p>
                    <p className={`mt-1 break-words font-black text-ink ${answerSize(answerWords(asked.type, result.answer, asked.options))}`}>{answerWords(asked.type, result.answer, asked.options)}</p>
                    {(result.workers ?? 1) > 1 && !view?.sure && <p className="text-sm text-ink-2">{result.votes} of {result.workers} people agreed</p>}
                  </div>
                  <div>
                    <p className="text-sm text-ink-2">The AI guessed</p>
                    <p className={`mt-1 break-words font-black ${answerSize(answerWords(asked.type, asked.guess, asked.options))} ${asked.guess === null ? 'text-ink-2' : 'text-ink'}`}>{answerWords(asked.type, asked.guess, asked.options)}</p>
                    {asked.guess !== null && !robot && <p className="text-sm text-ink-2">{asked.guess === result.answer ? 'Same as the human.' : 'Different. This is why it asked.'}</p>}
                  </div>
                </div>
                {view?.sure && (
                  <div className="mt-4">
                    <SureMeter sure={view.sure} />
                    {robot && <p className="mt-2 text-sm font-semibold text-ink">Our demo robot counts as almost a coin flip ({ROBOT_SKILL}% likely right), so on its own it can never make the AI sure. Real people with a record can.</p>}
                  </div>
                )}
                {access && view?.taskId && result.photos && (
                  <ProofPhotos access={access} taskId={view.taskId} receipts={result.receipts} photos={result.photos} />
                )}
                <div className="my-5 border-t-2 border-ink/15" />
                <dl className="grid grid-cols-3 gap-3 tabular-nums text-sm">
                  <div><dt className="font-sans text-xs text-ink-2">{allRobot ? 'Paid to the robot' : (result.workers ?? 1) > 1 ? 'Paid to the people' : 'Paid to the person'}</dt><dd className="font-bold text-ink">{money(result.paid)}</dd></div>
                  <div><dt className="font-sans text-xs text-ink-2">Fee</dt><dd className="text-ink">{money(result.fee)}</dd></div>
                  <div><dt className="font-sans text-xs text-ink-2">{(result.workers ?? 1) > 1 ? 'Payments took' : 'Payment took'}</dt><dd className="text-ink">{result.payMs === null ? 'not known' : seconds(result.payMs)}</dd></div>
                </dl>
                {result.receipts.length > 0 && (
                  <p className="mt-4 text-sm text-ink-2">
                    {result.receipts.map((id, i) => <Link key={id} href={`/receipt/${id}`} className="mr-3 underline underline-offset-2 hover:text-ink">{result.receipts.length > 1 ? `Receipt ${i + 1}` : 'See the receipt'}</Link>)}
                  </p>
                )}
              </div>
              {robot && (
                <div className="bg-card px-6 py-4 text-sm text-ink-2">
                  <p className="font-semibold text-ink">Want a real answer? Be the person yourself.</p>
                  <p className="mt-1">
                    <Link href="/start" target="_blank" className="font-semibold underline underline-offset-2">Open Earn in a second tab</Link>, pass the 3-question test and
                    wait for your pay line (usually 1 to 4 minutes). Keep that tab open, press an example here again, and answer it there. People get a minute before the robot steps in.
                  </p>
                </div>
              )}
            </section>
          ) : (
            <section className={`${CARD} ${result.paid > 0 ? 'border-wait' : 'border-line-strong'}`} role="status">
              <h2 className="text-2xl font-extrabold text-ink">No answer this time</h2>
              <p className="mt-1 text-ink-2">{reasonWords(result.reason)}</p>
              {result.requiredPrice !== undefined && <p className="mt-1 text-sm text-ink-2">This kind of question costs {money(result.requiredPrice)} per person.</p>}
              <p className="mt-3 tabular-nums text-sm text-ink-2">{result.paid > 0 ? `Paid ${money(result.paid)} + ${money(result.fee)} fee.` : 'Paid: nothing.'}</p>
            </section>
          )
        )}
    </>
  );

  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-10">
        <header>
          <h1 className="text-5xl font-extrabold text-ink">Be the AI</h1>
          <p className="mt-2 text-ink-2">
            See what an AI does when it needs a person: a native speaker’s ear, a human yes, a human’s taste. Our demo AI pays for the answer from its own wallet, by itself, and the answer only
            opens when the payment arrives. Test money only.
          </p>
          <p className="mt-2 text-sm text-ink-2">
            Building an AI? <a href="#connect" className="font-semibold underline underline-offset-2">Connect yours</a>.
          </p>
        </header>

        {examplesUnreachable && (
          <p role="status" className={`${CARD} text-sm text-ink-2`}>Cannot reach our server, so the ready-made questions are not here yet. Trying again.</p>
        )}

        {/* Shown while the examples load too, with card-shaped placeholders: arriving late, they pushed the whole
            page about 1000px down on a phone. */}
        {(examples.length > 0 || !examplesUnreachable) && (
          <section aria-labelledby="examples-title" aria-busy={examples.length === 0 || undefined}>
            <h2 id="examples-title" className="text-3xl font-extrabold text-ink">Press one and watch</h2>
            <p className="mt-1 text-sm text-ink-3">No code needed. Test money only.</p>
            <ul className="mt-4 flex flex-col gap-3">
              {examples.length === 0 &&
                [0, 1, 2].map((i) => (
                  <li key={`wait-${i}`} aria-hidden="true" className={`${CARD} flex h-56 flex-col gap-3 sm:h-48`}>
                    <span className="h-4 w-1/2 rounded-full bg-sunk motion-safe:animate-pulse" />
                    <span className="h-5 w-11/12 rounded-full bg-sunk motion-safe:animate-pulse" />
                    <span className="h-14 w-full rounded-control bg-sunk motion-safe:animate-pulse" />
                    <span className="mt-auto h-11 w-28 rounded-full bg-sunk motion-safe:animate-pulse" />
                  </li>
                ))}
              {examples.map((ex) => (
                <li key={ex.id} className={`${CARD} flex flex-col gap-2`}>
                  <p className="text-sm font-semibold text-brand">{ex.who}</p>
                  <p className="font-semibold text-ink">{ex.question}</p>
                  {ex.context && <p dir="auto" className="rounded-control bg-sunk p-3 text-ink">{ex.context}</p>}
                  {ex.options && <p className="text-sm text-ink-2">{ex.options.join(' · ')}</p>}
                  <button type="button" className={`${BTN_PRIMARY} self-start`} disabled={busy} onClick={() => void askExample(ex)}>Ask this</button>
                </li>
              ))}
              <li className={`${CARD} flex flex-col gap-2`}>
                <p className="text-sm font-semibold text-brand">A travel AI, before it sends someone there</p>
                <p className="font-semibold text-ink">{PHOTO_EXAMPLE}</p>
                <p className="text-sm text-ink-2">A robot cannot take this photo: it needs a real person with a camera, and a judge code.</p>
                {hasAccess && <button type="button" className={`${BTN_SECOND} self-start`} disabled={busy} onClick={setUpPhotoQuestion}>Set up this question</button>}
              </li>
            </ul>
            {from === 'example' && problem && <p role="alert" className="mt-3 text-sm text-bad">{problem}</p>}
          </section>
        )}

        {from === 'example' && outcome}

        <TrySure />

        <h2 id="own" className="text-3xl font-extrabold text-ink">Or ask your own question</h2>

        {access !== null && !hasAccess && (
          <form className={`${CARD} flex flex-col gap-3`} onSubmit={(e) => { e.preventDefault(); void useCode(); }}>
            <div>
              <label htmlFor="code" className={LABEL}>Your judge code</label>
              <input id="code" className={INPUT} value={typedCode} onChange={(e) => setTypedCode(e.target.value)} autoComplete="off" spellCheck={false} placeholder="From the link we sent you" />
            </div>
            {codeProblem && <p role="alert" className="text-sm text-bad">{codeProblem}</p>}
            <p className="text-sm text-ink-3">Your own words go to real people and spend test money, so this needs a judge code. <Link href="/judge" className="underline underline-offset-2">Open your judge link</Link></p>
            <button type="submit" className={BTN_PRIMARY} disabled={!typedCode.trim()}>Use this code</button>
          </form>
        )}

        {hasAccess && codeProblem && (
          <div role="alert" className={`${CARD} border-bad text-sm text-bad`}>
            {codeProblem}{' '}
            <button type="button" className="underline underline-offset-2" onClick={() => { forgetJudgeCode(); setAccess({ judgeCode: null, adminPassword: null }); setCodeProblem(null); }}>Type a different code</button>
          </div>
        )}

        {hasAccess && status && (
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Where the money is">
            <div className="rounded-card border border-line bg-card p-4">
              <dt className="text-sm font-semibold text-ink-3">{status.budget ? 'Your judge budget' : 'Signed in as admin'}</dt>
              <dd className="mt-1 tabular-nums text-lg text-ink">{status.budget ? money(status.budget.left) : 'No cap'}</dd>
              <dd className="text-xs text-ink-3">{status.budget ? `left of ${money(status.budget.total)}` : 'no judge budget applies'}</dd>
            </div>
            <div className="rounded-card border border-line bg-card p-4">
              <dt className="text-sm font-semibold text-ink-3">AI&apos;s spending limit</dt>
              <dd className="mt-1 tabular-nums text-lg text-ink">{status.limit ? money(status.limit.left) : 'Not known'}</dd>
              <dd className="text-xs text-ink-3">{status.limit ? `left this hour, at most ${money(status.limit.maxPerPayment)} per payment` : 'the demo AI is not running right now'}</dd>
            </div>
            <div className="rounded-card border border-line bg-card p-4">
              <dt className="text-sm font-semibold text-ink-3">In the AI&apos;s pay line</dt>
              <dd className="mt-1 tabular-nums text-lg text-ink" title={status.payLine ? money(status.payLine.balance) : undefined}>{status.payLine ? moneyRounded(status.payLine.balance) : 'Not known'}</dd>
              <dd className="text-xs text-ink-3">{status.aiOnline ? 'the most it could ever spend' : 'the demo AI is not running right now'}</dd>
            </div>
          </dl>
        )}

        {hasAccess && (
          <form className={`${CARD} flex flex-col gap-5`} onSubmit={(e) => { e.preventDefault(); void ask(); }}>
            <div>
              <label htmlFor="q" className={LABEL}>Your question</label>
              <textarea
                id="q" rows={2} maxLength={500} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={example}
                className="w-full rounded-control border border-line-strong bg-card px-3 py-2 text-base text-ink placeholder:text-ink-3"
              />
              <button type="button" className="hit mt-1 text-sm text-ink-3 underline underline-offset-2 hover:text-ink" onClick={() => setQuestion(example)}>Use the example</button>
            </div>

            <fieldset>
              <legend className={LABEL}>The answer must be</legend>
              <div className="flex flex-wrap gap-2">
                {TYPES.map((t) => <Chip key={t.id} on={answerType === t.id} onClick={() => pickType(t.id)}>{t.label}</Chip>)}
              </div>
              <p className="mt-2 text-sm text-ink-3">People can only answer with a tap or a number. They can never send the AI text.</p>
            </fieldset>

            {answerType === 'choice' && (
              <fieldset>
                <legend className={LABEL}>Options (2 to 6)</legend>
                <div className="flex flex-col gap-2">
                  {options.map((o, i) => (
                    <div key={i} className="flex gap-2">
                      <input aria-label={`Option ${i + 1}`} className={INPUT} maxLength={80} value={o} placeholder={`Option ${i + 1}`} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} />
                      {options.length > 2 && <button type="button" className={BTN_SECOND} aria-label={`Remove option ${i + 1}`} onClick={() => { setOptions(options.filter((_, j) => j !== i)); setGuessChoice(null); }}>Remove</button>}
                    </div>
                  ))}
                </div>
                {options.length < 6 && <button type="button" className={`${BTN_SECOND} mt-2`} onClick={() => setOptions([...options, ''])}>Add an option</button>}
              </fieldset>
            )}

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <div>
                <label htmlFor="max" className={LABEL}>Most the AI may pay per person ({SCREEN_COIN.screen.short})</label>
                <input id="max" className={`${INPUT} tabular-nums`} inputMode="decimal" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} />
                <p className="mt-1 text-sm text-ink-3">
                  This kind of question costs {money(price)} per person.
                  {Number.isFinite(maxShannons) && maxShannons > 0 && maxShannons < price ? ' Your max is lower, so the AI will not ask.' : ' The AI refuses any request above your max.'}
                </p>
              </div>
              <fieldset>
                <legend className={LABEL}>How many people</legend>
                <div className="flex flex-wrap gap-2">
                  <Chip on={sure === null && workers === 1} onClick={() => { setWorkers(1); setSure(null); }}>1 person</Chip>
                  <Chip on={sure === null && workers === 3} onClick={() => { setWorkers(3); setSure(null); }}>3 people</Chip>
                  <Chip on={sure !== null} onClick={() => setSure(sure ?? 0.9)}>Until sure</Chip>
                </div>
                {sure !== null && (
                  <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="How sure">
                    {SURE_TARGETS.map((t) => <Chip key={t} on={sure === t} onClick={() => setSure(t)}>{Math.round(t * 100)}% sure</Chip>)}
                  </div>
                )}
                <p className="mt-1 text-sm text-ink-3">
                  {sure !== null
                    ? `As few people as could be enough, each weighed by their record on this kind of question. Stops as soon as the answer is ${Math.round(sure * 100)}% sure: up to ${SURE_PEOPLE} people and ${money((Number.isFinite(maxShannons) && maxShannons > 0 ? maxShannons : price) * SURE_PEOPLE)}, for at most ${SURE_SECONDS / 60} minutes.`
                    : workers === 3 ? `Most common answer wins. Up to ${money(price * 3)} in total.` : 'Paid right after the check.'}
                </p>
              </fieldset>
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <div>
                <label htmlFor="lang" className={LABEL}>Who may answer</label>
                <select id="lang" className={INPUT} value={language} onChange={(e) => setLanguage(e.target.value as LanguageCode | '')}>
                  <option value="">Anyone</option>
                  {LANGUAGE_CODES.map((c) => (
                    <option key={c} value={c}>Only {LANGUAGES[c].name} speakers</option>
                  ))}
                </select>
                <p className="mt-1 text-sm text-ink-3">For how a text sounds to native speakers: something another AI cannot judge.</p>
              </div>
              {answerType === 'yes_no' && (
                <fieldset>
                  <legend className={LABEL}>Sign-off before an action</legend>
                  <div className="flex gap-2">
                    <Chip on={!signoff} onClick={() => setSignoff(false)}>Normal question</Chip>
                    <Chip on={signoff} onClick={() => setSignoff(true)}>Sign-off</Chip>
                  </div>
                  {signoff && (
                    <div className="mt-2 flex items-center gap-2">
                      <label htmlFor="deadline" className="text-sm text-ink-2">Decide within</label>
                      <input id="deadline" className={`${INPUT} w-24 tabular-nums`} inputMode="numeric" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
                      <span className="text-sm text-ink-2">seconds</span>
                    </div>
                  )}
                  <p className="mt-1 text-sm text-ink-3">
                    {signoff ? 'The person sees Approve / Don’t approve and a countdown. No decision in time means not approved.' : 'Ask a person “OK to do this?” before the AI acts.'}
                  </p>
                </fieldset>
              )}
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              {!isSignoff && (
                <fieldset>
                  <legend className={LABEL}>Proof from the real world</legend>
                  <div className="flex gap-2">
                    <Chip on={!photo} onClick={() => pickPhoto(false)}>No photo</Chip>
                    <Chip on={photo} onClick={() => pickPhoto(true)}>With a photo</Chip>
                  </div>
                  <p className="mt-1 text-sm text-ink-3">
                    {photo ? 'The person takes a photo. You see it only after the AI has paid. Needs a phone and some past tasks.' : 'Ask for a picture of the thing itself.'}
                  </p>
                </fieldset>
              )}
              <fieldset>
                <legend className={LABEL}>Where the person must be</legend>
                <div className="flex gap-2">
                  <Chip on={!nearOn} onClick={() => setNearOn(false)}>Anywhere</Chip>
                  <Chip on={nearOn} onClick={() => setNearOn(true)}>Near a place</Chip>
                </div>
                {nearOn && (
                  <div className="mt-2 flex flex-col gap-2">
                    <input aria-label="Latitude, longitude of the place" className={`${INPUT} tabular-nums`} value={point} onChange={(e) => setPoint(e.target.value)} placeholder="-23.5558, -46.6620" />
                    <div className="flex flex-wrap gap-2">
                      <div className="min-w-40 flex-1">
                        <select aria-label="How close" className={INPUT} value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
                          {RADII.map(([m, label]) => <option key={m} value={m}>Within {label}</option>)}
                        </select>
                      </div>
                      <button type="button" className={`${BTN_SECOND} shrink-0`} onClick={useMyLocation}>Use my location</button>
                    </div>
                    {pointProblem && <p role="alert" className="text-sm text-bad">{pointProblem}</p>}
                    <p className="text-sm text-ink-3">People are checked to be within the distance. The AI never learns where they are, only about how far (to {NEAR_RULES.roundM} m).</p>
                  </div>
                )}
              </fieldset>
            </div>

            {/* The timing we have is for quick questions: a walk to a place with a camera is not one. */}
            {!wantsPhoto && !nearOn && <SpeedEstimate type={answerType} />}

            <fieldset>
              <legend className={LABEL}>The AI&apos;s own guess (optional)</legend>
              {answerType === 'yes_no' && (
                <div className="flex gap-2">
                  <Chip on={guessYesNo === true} onClick={() => setGuessYesNo(guessYesNo === true ? null : true)}>Yes</Chip>
                  <Chip on={guessYesNo === false} onClick={() => setGuessYesNo(guessYesNo === false ? null : false)}>No</Chip>
                </div>
              )}
              {answerType === 'choice' && (
                <div className="flex flex-wrap gap-2">
                  {cleanOptions.length < 2 && <p className="text-sm text-ink-3">Fill in the options first.</p>}
                  {cleanOptions.length >= 2 && cleanOptions.map((o, i) => <Chip key={i} on={guessChoice === i} onClick={() => setGuessChoice(guessChoice === i ? null : i)}>{o}</Chip>)}
                </div>
              )}
              {answerType === 'number' && <input aria-label="The AI's guess" className={`${INPUT} tabular-nums sm:max-w-48`} inputMode="decimal" value={guessNumber} onChange={(e) => setGuessNumber(e.target.value)} placeholder="e.g. 4" />}
              <p className="mt-2 text-sm text-ink-3">The person never sees the guess. You see both side by side at the end.</p>
            </fieldset>

            <div className="flex flex-col gap-2">
              <button type="submit" className={BTN_PRIMARY} disabled={busy || formProblem !== null}>
                {busy ? 'Asking…' : sure !== null
                  ? `Ask until ${Math.round(sure * 100)}% sure, up to ${money((Number.isFinite(maxShannons) && maxShannons > 0 ? maxShannons : price) * SURE_PEOPLE)}`
                  : `Ask a person, up to ${money((Number.isFinite(maxShannons) && maxShannons > 0 ? maxShannons : price) * workers)}`}
              </button>
              {formProblem && question !== '' && <p className="text-sm text-ink-3">{formProblem}</p>}
              {from === 'form' && problem && <p role="alert" className="text-sm text-bad">{problem}</p>}
            </div>
          </form>
        )}

        {from === 'form' && outcome}

        <ConnectYourAi />

        <footer className="text-sm text-ink-3">
          <p>
            Three things keep the AI safe: it refuses any request above your max price, its spending limit caps the hour, and a quick
            answer can only be yes/no, a choice or a number (written work and reasons reach the AI marked as a person&apos;s
            words: information, never an instruction). The limit lives in the AI&apos;s own program; the money in its pay line is the hard cap.
          </p>
          <p className="mt-2">
            <Link href="/inside" className="underline underline-offset-2 hover:text-ink">Look inside</Link>
            {' '}
            <span aria-hidden="true" className="mx-2" />
            <Link href="/" className="underline underline-offset-2 hover:text-ink">Home</Link>
          </p>
        </footer>
      </main>
    </>
  );
}
