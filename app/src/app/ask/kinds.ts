// The kinds of question the ask page offers, ready-made ones to start from, and the simple rules that fill the
// form from a description when the writing assistant is off.

import type { AnswerFormat, AnswerType, DraftRes, LanguageCode } from '@/lib/contract';

export type Kind = 'yes_no' | 'choice' | 'panel' | 'number' | 'rating' | 'multi' | 'rank' | 'tap' | 'glance';

export interface KindInfo {
  id: Kind;
  label: string;
  hint: string;
  answerType: AnswerType;
  format: AnswerFormat | null;
  /** People's taste: no right answer, every honest answer is paid. */
  opinion: boolean;
  options: boolean;
  /** none: no picture. may: a picture can be added. must: the question is about a picture. */
  picture: 'may' | 'must';
}

const k = (id: Kind, label: string, hint: string, answerType: AnswerType, extra: Partial<KindInfo> = {}): KindInfo => ({
  id, label, hint, answerType, format: null, opinion: false, options: false, picture: 'may', ...extra,
});

export const KINDS: KindInfo[] = [
  k('yes_no', 'Yes or no', 'A check with a right answer', 'yes_no'),
  k('choice', 'Pick one', 'One option is right', 'choice', { options: true }),
  k('panel', 'Which do you like', 'People vote and say why', 'choice', { opinion: true, options: true }),
  k('rating', 'Star rating', '1 to 5 stars', 'number', { format: 'rating', opinion: true }),
  k('multi', 'Pick several', 'All that apply', 'number', { format: 'multi', opinion: true, options: true }),
  k('rank', 'Put in order', 'Favourite first', 'number', { format: 'rank', opinion: true, options: true }),
  k('tap', 'Tap the picture', 'Where would you press or look', 'number', { format: 'tap', opinion: true, picture: 'must' }),
  k('glance', '5-second test', 'Shown briefly, then asked from memory', 'choice', { opinion: true, options: true, picture: 'must' }),
  k('number', 'A number', 'A price, a count, a time', 'number'),
];
export const kindInfo = (id: Kind): KindInfo => KINDS.find((x) => x.id === id)!;

export interface Template {
  id: string;
  title: string;
  about: string;
  kind: Kind;
  question: string;
  context?: string;
  options?: string[];
  language?: LanguageCode;
}

export const TEMPLATES: Template[] = [
  { id: 'name', title: 'Name test', about: 'Which product name people like', kind: 'rank', question: 'Put these names in order, the one you like best first.', options: ['Name one', 'Name two', 'Name three'] },
  { id: 'translation', title: 'Translation check', about: 'Ask native speakers', kind: 'yes_no', question: 'Does this sentence sound natural to a native speaker?', context: 'Paste the translated sentence here', language: 'hi' },
  { id: 'screen', title: 'App screen feedback', about: 'Stars and a reason', kind: 'rating', question: 'How easy is this screen to understand?' },
  { id: 'five', title: '5-second test', about: 'What a first look tells', kind: 'glance', question: 'What is this page for?', options: ['Sending money', 'Shopping', 'Chatting', 'I could not tell'] },
  { id: 'logo', title: 'Pick a logo', about: 'Two or more pictures', kind: 'panel', question: 'Which logo do you trust more?', options: ['Logo A', 'Logo B'] },
  { id: 'tap', title: 'Where would you tap?', about: 'Find the confusing spot', kind: 'tap', question: 'You want to pay. Where do you tap first?' },
  { id: 'price', title: 'Price check', about: 'What people would pay', kind: 'number', question: 'What is a fair monthly price for this, in US dollars?', context: 'Describe the product in two lines' },
  { id: 'reply', title: 'Is this reply OK?', about: 'Check an AI answer before sending', kind: 'yes_no', question: 'Is this reply polite and does it answer the question?', context: 'Question: …\nReply: …' },
];

const LANGUAGE_WORDS: [RegExp, LanguageCode][] = [
  [/\bhindi\b/i, 'hi'], [/\bspanish\b/i, 'es'], [/\bfrench\b/i, 'fr'], [/\bportuguese\b/i, 'pt'],
];

/** The form filled from a description, with no model: it picks the kind from the words and keeps the sentence. */
export function simpleDraft(text: string): DraftRes {
  const t = text.trim();
  const quoted = [...t.matchAll(/["“']([^"”']{1,80})["”']/g)].map((m) => m[1]!.trim()).filter(Boolean);
  const many = quoted.length >= 2 ? quoted.slice(0, 6) : null;
  const kind = /\b(rank|order|sort)\b/i.test(t) ? 'rank'
    : /\b(rate|rating|stars|how good|how easy|how clear)\b/i.test(t) ? 'rating'
    : /\b(which (ones|of these apply)|all that apply|select all)\b/i.test(t) ? 'multi'
    : /\b(how much|how many|price|cost)\b/i.test(t) ? 'number'
    : many || /\b(which|prefer|better|favou?rite)\b/i.test(t) ? 'panel'
    : 'yes_no';
  const language = LANGUAGE_WORDS.find(([re]) => re.test(t))?.[1] ?? null;
  return { kind, question: t.slice(0, 500), context: null, options: kind === 'panel' || kind === 'rank' || kind === 'multi' ? (many ?? ['', '']) : null, language, approval: false };
}
