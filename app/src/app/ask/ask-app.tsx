'use client';
// Ask people from the website, with no code, one step at a time: what you want to know, the question, who
// answers, then check and send. It is the same public API an AI uses, with a free test key kept in this browser.

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { imageUrl } from '@/components/charts';
import { FormatPad } from '@/components/format-pad';
import { Button } from '@/components/ui/button';
import { LANGUAGE_CODES, LANGUAGES, PANEL_RULES, type AskPool, type AskPreviewRes, type AskReq, type DraftRes, type LanguageCode, type MyPersonView, type MyQuestionView } from '@/lib/contract';
import { countries } from '@/lib/countries';
import { answerText, priceWords, SCREEN_COIN } from '@/lib/format';
import { askApi, AskError, keepKey, savedKey } from './api';
import { KINDS, kindInfo, simpleDraft, TEMPLATES, type Kind, type Template } from './kinds';
import { Picture } from './picture';
import { Result, type Asked } from './result';

type Sure = '1' | '3' | 'sure';
const STEPS = ['Start', 'Question', 'People', 'Send'] as const;

const FIELD = 'block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2.5 text-base text-ink focus-visible:border-ink';
const CARD = 'rounded-card border-2 border-ink bg-card p-5 sm:p-6';

function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`min-h-11 rounded-full border-2 px-4 text-sm font-bold ${on ? 'border-brand bg-brand text-on-brand' : 'border-line-strong bg-card hover:bg-sunk'}`}>
      {children}
    </button>
  );
}

export function AskApp() {
  const params = useSearchParams();
  const asKind = (v: string | null): Kind | null => (KINDS.some((k) => k.id === v) ? (v as Kind) : null);
  const only = params.get('only');

  // Arriving with a question or a kind already chosen (a link from the front page) starts on the question.
  const [step, setStep] = useState(() => (params.get('q') || params.get('kind') || only ? 1 : 0));
  const [description, setDescription] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [draftNote, setDraftNote] = useState<string | null>(null);

  const [kind, setKind] = useState<Kind>(() => asKind(params.get('kind')) ?? 'yes_no');
  const [question, setQuestion] = useState(() => params.get('q') ?? '');
  const [context, setContext] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [image, setImage] = useState<string | null>(null);
  const [optionImages, setOptionImages] = useState<(string | null)[]>([]);
  const [language, setLanguage] = useState<LanguageCode | ''>('');
  const [country, setCountry] = useState('');
  const [sure, setSure] = useState<Sure>('1');
  const [sizeText, setSizeText] = useState(String(PANEL_RULES.people.default));
  const panelSize = Math.min(PANEL_RULES.people.max, Math.max(PANEL_RULES.people.min, Math.round(Number(sizeText)) || PANEL_RULES.people.default));
  const [pool, setPool] = useState<AskPool>(() => (params.get('team') === '1' ? 'mine' : 'crowd'));
  const [hidden, setHidden] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [approval, setApproval] = useState(false);
  const [person, setPerson] = useState<string | null>(null);
  const [writer, setWriter] = useState(false);

  const [key, setKey] = useState<string | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [preview, setPreview] = useState<AskPreviewRes | null>(null);
  const [team, setTeam] = useState<MyPersonView[]>([]);
  const [invite, setInvite] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [history, setHistory] = useState<MyQuestionView[]>([]);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [typedKey, setTypedKey] = useState('');
  const [needKey, setNeedKey] = useState(false);

  const info = kindInfo(kind);
  const panel = info.opinion;
  const pictures = options.map((_, i) => optionImages[i] ?? null);
  // An option counts when it has words; its picture goes with it.
  const kept = options.map((o, i) => ({ label: o.trim(), image: pictures[i]! })).filter((o) => o.label);
  const missing = question.trim().length < 3 ? 'Write the question first.'
    : info.options && kept.length < 2 ? 'Write at least two options.'
    : info.picture === 'must' && !image ? 'Add the picture this question is about.'
    : null;
  const ready = missing === null;
  const price = SCREEN_COIN.prices[info.answerType] + (photo ? SCREEN_COIN.photoFee : 0);

  const request = useCallback((): AskReq => {
    const req: AskReq = { question: question.trim(), answerType: info.answerType, maxPrice: price, coin: SCREEN_COIN.id, pool: only ? 'crowd' : pool };
    if (context.trim()) req.context = context.trim();
    if (info.options) {
      req.options = kept.map((o) => o.label);
      if (kept.some((o) => o.image)) req.optionImages = kept.map((o) => o.image);
    }
    if (image) req.image = image;
    if (info.format) req.format = info.format;
    if (kind === 'glance') req.glance = true;
    if (language) req.language = language;
    if (country) req.country = country;
    if (only) req.only = [only];
    // A vote of your team asks no more people than have joined it.
    const votes = only ? 1 : pool === 'mine' && team.length > 0 ? Math.min(panelSize, team.length) : panelSize;
    if (panel) Object.assign(req, { panel: true, workers: votes, askReason: true });
    else if (!only && sure === '3') req.workers = 3;
    else if (!only && sure === 'sure') req.needConfidence = 0.9;
    if (approval && kind === 'yes_no') req.purpose = 'signoff';
    if (hidden) req.public = false;
    if (photo) req.photo = true;
    return req;
    // kept is rebuilt each render from options and optionImages, which are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question, context, kind, price, pool, options, optionImages, image, language, country, panelSize, sure, hidden, photo, approval, only, team.length]);

  const refresh = useCallback(async (k: string) => {
    try {
      const [b, h, t] = await Promise.all([askApi.balance(k), askApi.history(k), askApi.team(k)]);
      setBalance(b.available);
      setHistory(h.questions);
      setTeam(t.people);
    } catch (e) {
      if (e instanceof AskError && e.status === 401) {
        keepKey(null);
        setKey(null);
        setProblem('The saved key is no longer known. Send a question to get a new one.');
      }
    }
  }, []);

  // Whether a model writes the form from a description; without one, simple rules do.
  useEffect(() => {
    askApi.config().then((c) => setWriter(c.draft), () => undefined);
  }, []);

  useEffect(() => {
    const k = savedKey();
    if (!k) return;
    setKey(k);
    void refresh(k);
  }, [refresh]);

  useEffect(() => {
    if (!only) return;
    askApi.profiles().then((p) => setPerson(p.profiles.find((x) => x.id === only)?.name ?? null), () => undefined);
  }, [only]);

  // What it can cost and who is there, once there is a key to ask with and a question to price.
  useEffect(() => {
    if (!key || !ready) return setPreview(null);
    let on = true;
    const t = setTimeout(() => {
      askApi.preview(key, request()).then((p) => on && setPreview(p), () => on && setPreview(null));
    }, 500);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [key, ready, request]);

  /** The saved key, or a new free one. */
  const making = useRef<Promise<string> | null>(null);
  const ensureKey = async (): Promise<string> => {
    if (key) return key;
    making.current ??= askApi
      .newKey()
      .then((made) => {
        keepKey(made.apiKey);
        setKey(made.apiKey);
        return made.apiKey;
      })
      .finally(() => {
        making.current = null;
      });
    return making.current;
  };

  const fail = (e: unknown) => {
    if (e instanceof AskError && (e.code === 'self_serve_limit' || e.code === 'self_serve_full' || e.code === 'self_serve_off')) setNeedKey(true);
    setProblem((e as Error).message);
  };
  const upload = async (picture: Blob): Promise<string> => {
    try {
      return await askApi.upload(await ensureKey(), picture);
    } catch (e) {
      fail(e);
      throw e;
    }
  };

  const fill = (d: DraftRes) => {
    setKind(d.kind);
    setQuestion(d.question);
    setContext(d.context ?? '');
    setOptions(d.options ?? ['', '']);
    setOptionImages([]);
    setImage(null);
    setLanguage(d.language ?? '');
    setApproval(d.approval);
    setStep(1);
  };
  const describe = async () => {
    setDrafting(true);
    setDraftNote(null);
    const fromWords = () => {
      fill(simpleDraft(description));
      setDraftNote('We filled the form from your words. Check the kind and tidy the question.');
    };
    try {
      if (!writer) return fromWords();
      fill(await askApi.draft(description.trim()));
      setDraftNote('Written from your description. Read it and change what you like.');
    } catch (e) {
      if (e instanceof AskError && e.code === 'not_allowed') setDraftNote(e.message);
      else fromWords();
    } finally {
      setDrafting(false);
    }
  };
  const useTemplate = (t: Template) => {
    fill({ kind: 'yes_no', question: t.question, context: t.context ?? null, options: t.options ?? null, language: t.language ?? null, approval: false });
    setKind(t.kind);
    setDraftNote(`${t.title}: change the words to yours.`);
  };

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const k = await ensureKey();
      const req = request();
      const res = await askApi.ask(k, { ...req, idempotencyKey: crypto.randomUUID() });
      setAsked({
        taskId: res.taskId, question: req.question, answerType: info.answerType, format: info.format, options: req.options ?? null,
        image: req.image ?? null, optionImages: req.optionImages ?? null, panel, photo,
      });
      void refresh(k);
      requestAnimationFrame(() => document.getElementById('result')?.scrollIntoView({ block: 'start' }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const makeInvite = async () => {
    setProblem(null);
    try {
      const k = await ensureKey();
      setInvite((await askApi.invite(k)).url);
      setCopied(false);
      void refresh(k);
    } catch (e) {
      fail(e);
    }
  };

  const open = (q: MyQuestionView) =>
    setAsked({
      taskId: q.taskId, question: q.question, answerType: q.answerType, format: q.format, options: q.options,
      image: q.image, optionImages: q.optionImages, panel: q.panel, photo: q.photo,
    });

  const next = step === 1 ? missing : null;

  return (
    <div className="mt-8 grid items-start gap-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
      <form
        className={`${CARD} hard space-y-5`}
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 3 && ready) void submit();
          else if (step > 0 && !next) setStep(step + 1);
        }}
      >
        <ol aria-label="Steps" className="flex gap-1">
          {STEPS.map((name, i) => (
            <li key={name} className="flex-1">
              <button type="button" disabled={i > 1 && !ready} aria-current={i === step ? 'step' : undefined} onClick={() => setStep(i)} className="min-h-11 w-full whitespace-nowrap text-left text-sm font-bold disabled:opacity-40 max-sm:text-xs">
                <span aria-hidden="true" className={`mb-1 block h-1.5 rounded-full ${i <= step ? 'bg-brand' : 'bg-sunk'}`} />
                {i + 1}. {name}
              </button>
            </li>
          ))}
        </ol>

        {only && <p className="rounded-control bg-sunk p-3 text-sm font-semibold">Only {person ?? 'the person you chose'} will see this question.</p>}
        {draftNote && <p role="status" className="rounded-control bg-wait-soft p-3 text-sm font-semibold text-wait">{draftNote}</p>}

        {step === 0 && (
          <>
            <div>
              <label htmlFor="describe" className="mb-1 block text-2xl font-extrabold">Describe what you need</label>
              <p className="text-sm text-ink-3">In your own words. We fill in the form.</p>
              <textarea id="describe" rows={3} maxLength={1000} dir="auto" value={description} onChange={(e) => setDescription(e.target.value)} className={`${FIELD} mt-2`} placeholder="I want to know if Korean speakers find our slogan natural" />
              <Button type="button" size="md" className="mt-2" busy={drafting} disabled={description.trim().length < 5} onClick={() => void describe()}>
                Fill in the form
              </Button>
            </div>
            <div>
              <h2 className="text-2xl font-extrabold">Or start from a template</h2>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {TEMPLATES.map((t) => (
                  <li key={t.id}>
                    <button type="button" onClick={() => useTemplate(t)} className="h-full w-full rounded-control border-2 border-line-strong p-3 text-left hover:border-ink hover:bg-sunk">
                      <span className="block font-bold">{t.title}</span>
                      <span className="block text-sm text-ink-3">{t.about}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <Button type="button" variant="quiet" size="md" className="mt-2 -ml-3" onClick={() => setStep(1)}>
                Start with an empty form
              </Button>
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <fieldset>
              <legend className="mb-2 font-bold">What kind of answer?</legend>
              <div className="flex flex-wrap gap-2">
                {KINDS.map((k) => (
                  <Choice key={k.id} on={kind === k.id} onClick={() => setKind(k.id)}>
                    {k.label}
                  </Choice>
                ))}
              </div>
              <p className="mt-2 text-sm text-ink-3">{info.hint}</p>
            </fieldset>

            <div>
              <label htmlFor="q" className="mb-1 block font-bold">Your question</label>
              <textarea id="q" rows={2} maxLength={500} dir="auto" value={question} onChange={(e) => setQuestion(e.target.value)} className={FIELD} placeholder="Short and complete: the person sees only this" />
            </div>

            <div>
              <p className="mb-1 font-bold">
                Picture {info.picture === 'may' && <span className="font-normal text-ink-3">(if any)</span>}
              </p>
              <Picture value={image} onChange={setImage} upload={upload} label="Add a picture" />
              <p className="mt-1 text-xs text-ink-3">Kept for 30 days. Anyone who is shown the question can see it: nothing private.</p>
            </div>

            {info.options && (
              <fieldset>
                <legend className="mb-1 font-bold">Options</legend>
                <div className="space-y-3">
                  {options.map((o, i) => (
                    <div key={i} className="space-y-1">
                      <input aria-label={`Option ${i + 1}`} dir="auto" maxLength={80} value={o} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} className={FIELD} placeholder={`Option ${i + 1}`} />
                      <Picture value={pictures[i]!} onChange={(id) => setOptionImages((now) => Object.assign(Array.from({ length: Math.max(now.length, i + 1) }, (_, j) => now[j] ?? null), { [i]: id }))} upload={upload} label={`Picture for option ${i + 1}`} />
                    </div>
                  ))}
                </div>
                {options.length < 6 && (
                  <button type="button" onClick={() => setOptions([...options, ''])} className="mt-2 min-h-11 text-sm font-bold text-brand underline underline-offset-2">
                    Add an option
                  </button>
                )}
              </fieldset>
            )}

            <div>
              <label htmlFor="ctx" className="mb-1 block font-bold">
                Text to judge <span className="font-normal text-ink-3">(if any)</span>
              </label>
              <textarea id="ctx" rows={2} maxLength={2000} dir="auto" value={context} onChange={(e) => setContext(e.target.value)} className={FIELD} placeholder="The sentence, reply or advert they should read" />
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="lang" className="mb-1 block font-bold">Language</label>
                <select id="lang" value={language} onChange={(e) => setLanguage(e.target.value as LanguageCode | '')} className={FIELD}>
                  <option value="">Anyone</option>
                  {LANGUAGE_CODES.map((c) => (
                    <option key={c} value={c}>{LANGUAGES[c].name} speakers</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="country" className="mb-1 block font-bold">Country</label>
                <select id="country" value={country} onChange={(e) => setCountry(e.target.value)} className={FIELD}>
                  <option value="">Anywhere</option>
                  {countries().map((c) => (
                    <option key={c.code} value={c.code}>{c.name}</option>
                  ))}
                </select>
              </div>
            </div>
            {country && <p className="text-sm text-ink-3">Only people who have said they are there can answer, so it may take longer.</p>}

            {!only && (
              <>
                <div>
                  <label htmlFor="pool" className="mb-1 block font-bold">Who may answer</label>
                  <select id="pool" value={pool} onChange={(e) => setPool(e.target.value as AskPool)} className={FIELD}>
                    <option value="crowd">Anyone on Blitz</option>
                    <option value="mine">Only my team</option>
                    <option value="mine_then_crowd">My team first</option>
                  </select>
                  <p className="mt-1 text-sm">
                    <Link href="/people" className="font-semibold underline underline-offset-2">Or choose one person</Link>
                  </p>
                </div>
                {panel ? (
                  <div>
                    <label htmlFor="n" className="mb-1 block font-bold">How many people</label>
                    <input id="n" type="number" min={PANEL_RULES.people.min} max={PANEL_RULES.people.max} value={sizeText} onChange={(e) => setSizeText(e.target.value)} onBlur={() => setSizeText(String(panelSize))} className={`${FIELD} max-w-32`} />
                  </div>
                ) : (
                  <fieldset>
                    <legend className="mb-2 font-bold">How sure</legend>
                    <div className="flex flex-wrap gap-2">
                      <Choice on={sure === '1'} onClick={() => setSure('1')}>One person</Choice>
                      <Choice on={sure === '3'} onClick={() => setSure('3')}>Best of 3</Choice>
                      <Choice on={sure === 'sure'} onClick={() => setSure('sure')}>Until 90% sure</Choice>
                    </div>
                  </fieldset>
                )}
              </>
            )}

            <div className="flex flex-wrap gap-x-6">
              <label className="flex min-h-11 items-center gap-2 font-semibold">
                <input type="checkbox" checked={photo} onChange={(e) => setPhoto(e.target.checked)} className="size-5 accent-[var(--brand)]" />
                Ask for a photo back
              </label>
              <label className="flex min-h-11 items-center gap-2 font-semibold">
                <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} className="size-5 accent-[var(--brand)]" />
                Keep it off public pages
              </label>
            </div>
          </>
        )}

        {step === 3 && (
          <section aria-label="What people will see" className="space-y-3 rounded-control border-2 border-line p-4">
            <p className="text-sm font-bold text-ink-3">What people will see</p>
            {context.trim() && <p dir="auto" className="whitespace-pre-line break-words rounded-control bg-sunk p-3">{context}</p>}
            {image && info.format !== 'tap' && (
              <figure>
                <img src={imageUrl(image)} alt="" className="max-h-64 rounded-control border border-line" />
                {kind === 'glance' && <figcaption className="mt-1 text-sm text-ink-3">Shown for 5 seconds only.</figcaption>}
              </figure>
            )}
            <p id="preview-q" dir="auto" className="break-words text-2xl font-extrabold leading-tight">{question}</p>
            {info.format ? (
              <FormatPad format={info.format} options={kept.map((o) => o.label)} optionImages={kept.map((o) => o.image)} image={image} value={null} onChange={() => undefined} disabled labelledBy="preview-q" />
            ) : info.answerType === 'number' ? (
              <p className="rounded-control bg-sunk p-3 text-ink-3">They type a number.</p>
            ) : (
              <ul className="grid gap-2">
                {(info.answerType === 'yes_no' ? (approval ? ['Approve', 'Don’t approve'] : ['Yes', 'No']) : kept.map((o) => o.label)).map((label, i) => (
                  <li key={i} className="flex min-h-12 items-center gap-3 rounded-control bg-sunk px-4 py-2 font-semibold">
                    {info.options && kept[i]?.image && <img src={imageUrl(kept[i]!.image!)} alt="" className="size-12 rounded-control object-cover" />}
                    {label}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <div className="border-t-2 border-sunk pt-4">
          {step > 0 && (
            <p className="min-h-6 text-sm leading-6 text-ink-2">
              {preview ? (
                <>
                  Costs <b className="text-ink">{priceWords(preview.minCost)}</b>
                  {preview.maxCost > preview.minCost && <> to <b className="text-ink">{priceWords(preview.maxCost)}</b></>} in test money.{' '}
                  {preview.estimate.peopleOnline > 0 ? `${preview.estimate.peopleOnline} can answer now.` : 'Nobody who fits is online right now.'}
                </>
              ) : (
                <>About {priceWords(price)} of test money per person.{!key && ' A free test key is made for you.'}</>
              )}
              {balance !== null && <> Left on your key: {priceWords(balance)}.</>}
            </p>
          )}
          {step > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button type="button" variant="secondary" size="md" onClick={() => setStep(step - 1)}>Back</Button>
              <Button type="submit" busy={busy} disabled={step === 3 ? !ready : next !== null} size={step === 3 ? undefined : 'md'}>
                {step === 3 ? 'Send to people' : 'Next'}
              </Button>
            </div>
          )}
          {step > 0 && missing && <p className="mt-2 text-sm text-ink-3">{missing}</p>}
          {problem && <p role="alert" className="mt-3 text-sm font-semibold text-bad">{problem}</p>}
          {needKey && (
            <div className="mt-3 flex flex-wrap gap-2">
              <input aria-label="Your API key" type="password" autoComplete="off" value={typedKey} onChange={(e) => setTypedKey(e.target.value)} className={`${FIELD} max-w-72`} placeholder="Paste a key you already have" />
              <Button
                type="button"
                size="md"
                variant="secondary"
                disabled={!typedKey.trim()}
                onClick={() => {
                  const k = typedKey.trim();
                  keepKey(k);
                  setKey(k);
                  setNeedKey(false);
                  setProblem(null);
                  void refresh(k);
                }}
              >
                Use this key
              </Button>
            </div>
          )}
        </div>
      </form>

      <div className="space-y-6">
        <div id="result" className="scroll-mt-4">
          {asked && key ? (
            <Result key={asked.taskId} apiKey={key} asked={asked} onDone={() => void refresh(key)} />
          ) : (
            <div className="rounded-card border-2 border-dashed border-line-strong p-6 text-ink-2">
              <p className="font-bold text-ink">Your result shows here</p>
              <p className="mt-1 leading-7">Charts of the answers, what people wrote, the cost, a receipt for each payment, and a link you can share.</p>
              <p className="mt-2">
                <Link href="/examples" className="inline-flex min-h-11 items-center font-semibold text-ink underline underline-offset-2">See example results</Link>
              </p>
            </div>
          )}
        </div>

        <section aria-labelledby="team-title" className={CARD}>
          <h2 id="team-title" className="text-3xl font-extrabold">Your team</h2>
          <p className="mt-1 text-sm leading-6 text-ink-2">
            {team.length === 0 ? 'Send a link to the people you trust. Ask them alone for approvals and private questions.' : `${team.length} joined, ${team.filter((p) => p.online).length} online now.`}
          </p>
          {invite ? (
            <div className="mt-3">
              <p className="break-all rounded-control bg-sunk p-3 font-mono text-sm">{invite}</p>
              <Button size="md" variant="secondary" className="mt-2" onClick={() => void navigator.clipboard.writeText(invite).then(() => setCopied(true), () => undefined)}>
                {copied ? 'Copied' : 'Copy the link'}
              </Button>
            </div>
          ) : (
            <Button size="md" variant="secondary" className="mt-3" onClick={() => void makeInvite()}>
              Make an invite link
            </Button>
          )}
        </section>

        {history.length > 0 && <History questions={history} onOpen={open} />}
        {key && (
          <p className="text-sm leading-6 text-ink-2">
            Your key is kept in this browser only.{' '}
            <Link href="/ai/questions" className="font-semibold underline underline-offset-2">Balance and every payment</Link>
            {' · '}
            <button
              type="button"
              className="hit font-semibold underline underline-offset-2"
              onClick={() => {
                keepKey(null);
                setKey(null);
                setBalance(null);
                setHistory([]);
                setTeam([]);
                setAsked(null);
                setInvite(null);
                setNeedKey(true);
              }}
            >
              Use another key
            </button>
          </p>
        )}
      </div>
    </div>
  );
}

const STATE: Record<string, string> = { open: 'Waiting', answered: 'Paying', settled: 'Done', expired: 'No answer', cancelled: 'Taken back', no_agreement: 'No agreement' };

/** A cell a spreadsheet cannot run as a formula. */
const cell = (v: unknown) => {
  const s = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`;
};

function download(questions: MyQuestionView[]): void {
  const rows = [['asked', 'question', 'type', 'state', 'answers', 'reasons', 'confidence', 'paid']];
  for (const q of questions) {
    rows.push([
      new Date(q.createdAt).toISOString(),
      q.question,
      q.format ?? (q.panel ? 'panel' : q.answerType),
      STATE[q.state] ?? q.state,
      q.answers.map((a) => answerText(a, q.answerType, q.options, q.format)).join('; '),
      (q.reasons ?? []).filter(Boolean).join('; '),
      q.confidence === null ? '' : `${Math.round(q.confidence * 100)}%`,
      priceWords(q.paid),
    ]);
  }
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'blitz-questions.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function History({ questions, onOpen }: { questions: MyQuestionView[]; onOpen: (q: MyQuestionView) => void }) {
  return (
    <section aria-labelledby="history-title" className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="history-title" className="text-3xl font-extrabold">Your questions</h2>
        <Button size="md" variant="quiet" onClick={() => download(questions)}>Download as CSV</Button>
      </div>
      <ul className="mt-2 divide-y divide-line">
        {questions.slice(0, 10).map((q) => (
          <li key={q.taskId}>
            <button type="button" onClick={() => onOpen(q)} className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left hover:bg-sunk">
              <span dir="auto" className="min-w-0 break-words font-semibold">{q.question}</span>
              <span className="shrink-0 text-sm text-ink-3">{STATE[q.state] ?? q.state}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
