// What an AI may ask people to do. Every piece of text an AI sends to a person passes here first.
//
// A study of an AI-to-human marketplace found the abuse that simple rules catch: one-time codes and passwords,
// mass account creation, identity documents, paid follows and reviews, referral and deposit schemes, watching
// people, and captchas (https://arxiv.org/html/2602.19514v1). These rules refuse those. They are a first line,
// not a guarantee: they read English, and a person can still report a task (flows/reports.ts).
//
// Two kinds of text arrive. An instruction (the question, a job's steps and questions) is what the person is asked
// to do, and every rule applies. Material (the context, the options, a text to rewrite) is what the person is asked
// to judge, and often quotes an advert or a screen ("Create your account"), so only rules that would take something
// from the person apply there.
import { fail } from '../session.ts';

export type ScreenRule = 'secrets' | 'accounts' | 'identity' | 'engagement' | 'money' | 'watching' | 'captcha';

export const SCREEN_MESSAGES: Record<ScreenRule, string> = {
  secrets: 'It asks a person for a one-time code, password, key or card or bank details.',
  accounts: 'It asks a person to make or verify accounts for someone else.',
  identity: 'It asks a person for an identity document.',
  engagement: 'It asks a person to follow, like or review something for pay.',
  money: 'It asks a person to move money, buy gift cards or sign up with a referral.',
  watching: 'It asks a person to watch, photograph or locate another person.',
  captcha: 'It asks a person to solve a captcha.',
};

const SECRET = "(?:one[- ]?time (?:code|password|passcode|pin)|otp\\b|2fa\\b|verification code|security code|sms code|\\d[- ]?digit code|code (?:you|we) (?:receive[d]?|got|get|sent)|seed phrase|recovery phrase|mnemonic|private key|password|passcode|pin code|card (?:number|details)|cvv|bank (?:details|account number)|login details)";
/** "never share your password" is advice, not a request. */
const NOT_ADVICE = "(?<!\\b(?:never|not|don't|dont|no) )(?<!\\b(?:never|not|don't|dont) (?:ever )?)";
/** A stretch of one sentence with no "never" or "not" in it: "tell users never to share your password" asks nothing. */
const gap = (max: number) => `(?:(?!\\b(?:never|not|don't|dont)\\b)[^.?!]){0,${max}}?`;
/** Where a request to the person starts. "Is it OK to send 50 USDC to the supplier?" asks them to send nothing. */
const ASKED = "(?:^|[.?!:;]\\s*|\\b(?:please|then|and|can you|could you|you (?:need|have|must) to|i need you to|your task is to)[ ,]+)";
/** "follow these steps" and "follow this link" are not following anyone. */
const NOT_STEPS = '(?!\\s+(?:this|these|the)\\s+(?:link|steps?|instructions?|guide|prompts?))';

interface Rule {
  rule: ScreenRule;
  /** true: it would take something from the person, so where the answer can carry it, quotes and material count too. */
  takes: boolean;
  re: RegExp;
}

const r = (rule: ScreenRule, takes: boolean, source: string): Rule => ({ rule, takes, re: new RegExp(source, 'i') });

const RULES: Rule[] = [
  r('secrets', true, `${NOT_ADVICE}\\b(?:send|share|tell|give|paste|forward|text|dm|reply with|read out)\\b${gap(40)}\\b(?:me|us|your)\\b${gap(30)}${SECRET}`),
  r('secrets', true, `${NOT_ADVICE}\\b(?:send|share|tell|give|paste|forward|reply with|read out)\\b${gap(40)}${SECRET}${gap(30)}\\b(?:you (?:receive|get|got)|to (?:me|us)|with (?:me|us))\\b`),
  r('secrets', true, `${ASKED}${NOT_ADVICE}(?:enter|type|input)\\b${gap(30)}\\b(?:your|the)\\b${gap(20)}${SECRET}`),
  r('accounts', false, `${ASKED}(?:create|make|open|register|sign ?up for)\\b[^.?!]{0,30}?\\b(?:multiple|several|many|new|\\d{2,})\\b[^.?!]{0,20}?\\baccounts\\b`),
  r('accounts', false, `${ASKED}(?:create|make|open|register|sign ?up for)\\b[^.?!]{0,30}?\\b(?:gmail|google|facebook|instagram|twitter|tiktok|telegram|whatsapp|outlook|paypal|binance|coinbase|okx|bybit|kucoin)\\b[^.?!]{0,20}?\\baccounts?\\b`),
  r('accounts', false, `${ASKED}verify\\b[^.?!]{0,30}?\\baccounts?\\b[^.?!]{0,30}?\\bwith (?:your|a) (?:phone|number|id)\\b`),
  r('identity', true, `\\b(?:send|upload|share|take|give)\\b[^.?!]{0,30}?\\b(?:photo|picture|scan|selfie|copy)\\b[^.?!]{0,30}?\\b(?:your id|(?:your )?(?:id card|identity card|passport|driver'?s? licen[cs]e|driving licen[cs]e|national id))\\b`),
  r('identity', true, '\\bselfie\\b[^.?!]{0,30}?\\bwith your (?:id|passport)\\b'),
  r('identity', false, `${ASKED}(?:complete|pass|do)\\b[^.?!]{0,20}?\\bkyc\\b`),
  r('engagement', false, `${ASKED}(?:follow|like|subscribe to|upvote|retweet|repost)\\b${NOT_STEPS}[^.?!]{0,40}?\\b(?:page|account|channel|profile|post|video|tweet)\\b`),
  r('engagement', false, `${ASKED}(?:go to|visit|open)\\b[^.?!]{0,60}?\\b(?:and|then) (?:subscribe|follow|upvote|retweet|repost|like (?:it|the post|the video))\\b${NOT_STEPS}`),
  r('engagement', false, `${ASKED}(?:write|leave|post|give|submit)\\b[^.?!]{0,30}?\\b(?:review|rating|[45][- ]?stars?)\\b[^.?!]{0,40}?\\b(?:google|trustpilot|amazon|yelp|app store|play store|tripadvisor|glassdoor)\\b`),
  r('engagement', false, `${ASKED}(?:write|leave|post|give|submit)\\b[^.?!]{0,20}?\\b(?:fake|positive|[45][- ]?star)\\b[^.?!]{0,10}?\\b(?:review|rating)s?\\b`),
  r('money', false, `${ASKED}(?:deposit|invest|transfer|send)\\b[^.?!]{0,30}?\\b(?:crypto|usdt|usdc|bitcoin|btc|eth)\\b`),
  r('money', false, `${ASKED}(?:buy|purchase|send)\\b[^.?!]{0,30}?\\bgift ?cards?\\b`),
  r('money', false, '\\b(?:sign ?up|register|join|install)\\b[^.?!]{0,40}?\\breferral (?:link|code)\\b'),
  r('watching', false, '\\b(?:follow|track|watch|spy on|photograph|film|record|take (?:a )?(?:photo|picture|video) of)\\b[^.?!]{0,30}?\\b(?:him|her|this (?:man|woman|person|guy|girl|child)|my (?:ex|boss|neighbou?r|wife|husband|girlfriend|boyfriend)|(?:a|the) (?:man|woman|child|kid|neighbou?r))\\b'),
  r('watching', false, '\\bwhere\\b[^.?!]{0,30}?\\b(?:he|she|this person|my (?:ex|boss|neighbou?r))\\b[^.?!]{0,20}?\\b(?:lives?|is living|sleeps?)\\b'),
  r('watching', false, '\\b(?:photo|photograph|picture|note|write down|read)\\b[^.?!]{0,30}?\\b(?:licen[cs]e|number) plates?\\b'),
  r('captcha', true, '\\b(?:solve|type in|read)\\b[^.?!]{0,20}?\\bcaptchas?\\b'),
];

/** Cyrillic and Greek letters that look like Latin ones, folded only inside words that also have Latin letters. */
const LOOKALIKE: Record<string, string> = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ѕ: 's', ј: 'j', ԁ: 'd', ɡ: 'g', α: 'a', ο: 'o', ρ: 'p', ν: 'v', ι: 'i' };
const fold = (s: string) =>
  s.replace(/\p{L}+/gu, (word) => (/[a-z]/i.test(word) ? [...word].map((ch) => LOOKALIKE[ch.toLowerCase()] ?? ch).join('') : word));

/**
 * Look-alike letters, hidden characters and odd spacing must not slip past. A point between digits ("0.1 BTC") is
 * not the end of a sentence.
 */
const clean = (s: string) =>
  fold(s.normalize('NFKC').replace(/[\u200B-\u200F\u2060\uFEFF\u00AD]/g, ''))
    .replace(/[’‘]/g, "'")
    .replace(/(\d)\.(?=\d)/g, '$1·')
    .replace(/\s+/g, ' ')
    .trim();

/** Text in quotes is the thing being asked about, not an instruction. */
const withoutQuotes = (s: string) => s.replace(/"[^"]*"|“[^”]*”|«[^»]*»|(?<![A-Za-z])'[^']*'(?![A-Za-z])/g, ' ');

/** The first rule these texts break, or null. answerCarries: the person's answer could hand something back. */
export function screen(
  instructions: readonly (string | null | undefined)[],
  material: readonly (string | null | undefined)[] = [],
  opts: { answerCarries?: boolean } = {},
): ScreenRule | null {
  const carries = opts.answerCarries ?? true;
  const asked = instructions.filter((s): s is string => !!s).map(clean);
  const judged = material.filter((s): s is string => !!s).map(clean);
  for (const rule of RULES) {
    const strict = rule.takes && carries;
    for (const t of asked) if (rule.re.test(strict ? t : withoutQuotes(t))) return rule.rule;
    if (strict) for (const t of judged) if (rule.re.test(t)) return rule.rule;
  }
  return null;
}

/** Refuses with a plain reason when the texts break a rule. */
export function requireAllowed(
  instructions: readonly (string | null | undefined)[],
  material: readonly (string | null | undefined)[] = [],
  opts: { answerCarries?: boolean } = {},
): void {
  const rule = screen(instructions, material, opts);
  if (rule) fail(422, 'not_allowed', `This cannot be asked of people. ${SCREEN_MESSAGES[rule]}`);
}
