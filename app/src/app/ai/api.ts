// Calls and shapes for the "Be the AI" page. Self-contained: this page uses no worker session and no wallet.
// The shapes mirror engine/src/routes/be-the-ai.ts (they are not in the shared contract file).
import type { AnswerType, AnswerValue, LanguageCode, NearPlace, SureView } from '@/lib/contract';

export interface Step {
  step: string;
  at: number;
  price?: number; workers?: number; answers?: number; needed?: number; count?: number; total?: number;
  index?: number; amount?: number; fee?: number; payMs?: number; left?: number; reason?: string; ok?: boolean;
}
export interface Result {
  ok: boolean;
  answer?: AnswerValue;
  reason?: string;
  requiredPrice?: number;
  paid: number;
  fee: number;
  payMs: number | null;
  receipts: string[];
  votes?: number;
  workers?: number;
  /** Photo questions: each paid answer's photo fingerprint, in the order of `receipts`. */
  photos?: (string | null)[];
  /** Our demo robot gave some of the answers: how many, and whether they were written in advance. */
  robot?: { answers: number; scripted: boolean };
}
/** A ready-made question (engine judge/examples.ts): no code needed to ask it. */
export interface Example {
  id: string;
  who: string;
  question: string;
  context: string | null;
  answerType: AnswerType;
  options: string[] | null;
  guess: AnswerValue;
}
export interface AskView {
  taskId: string | null;
  state: 'running' | 'done';
  timeline: Step[];
  result: Result | null;
  /** A "buy until sure" question: how sure it is after each answer, from our server's records. */
  sure: SureView | null;
  answerType: AnswerType | null;
  options: string[] | null;
  guess: AnswerValue | null;
}
export interface StatusView {
  aiOnline: boolean;
  limit: { maxPerPayment: number; maxPerWindow: number; used: number; left: number } | null;
  payLine: { ready: boolean; balance: number } | null;
  budget: { total: number; used: number; held: number; left: number } | null;
}
export interface AskBody {
  question: string;
  answerType: AnswerType;
  options?: string[];
  maxPrice: number;
  /** 1 or 3 people; left out for "until sure". */
  workers?: 1 | 3;
  /** "Until sure": how sure (0.6-0.99), the most the whole question may cost, and how long people are asked. */
  needConfidence?: number;
  maxBudget?: number;
  guess?: AnswerValue;
  /** Only speakers of this language answer. */
  language?: LanguageCode;
  /** A sign-off: approve or not, with a deadline. */
  purpose?: 'signoff';
  deadlineSeconds?: number;
  /** The person must attach a photo. */
  photo?: boolean;
  /** Only people near this point answer. */
  near?: NearPlace;
}

/** Who is asking. Sent as headers only, never in the address bar. */
export interface Access { judgeCode: string | null; adminPassword: string | null }

// The same storage keys the judge and admin pages use, so a judge who opened their link is already known here.
const JUDGE_KEY = 'blitz.judgeCode';
const ADMIN_KEY = 'blitz.adminPassword'; // sessionStorage: gone when the tab closes

export function readAccess(): Access {
  let judgeCode: string | null = null;
  let adminPassword: string | null = null;
  try { judgeCode = window.localStorage.getItem(JUDGE_KEY); } catch { /* storage switched off */ }
  try { adminPassword = window.sessionStorage.getItem(ADMIN_KEY); } catch { /* storage switched off */ }
  return { judgeCode, adminPassword };
}
export function saveJudgeCode(code: string): void {
  try { window.localStorage.setItem(JUDGE_KEY, code); } catch { /* kept for this visit only */ }
}
export function forgetJudgeCode(): void {
  try { window.localStorage.removeItem(JUDGE_KEY); } catch { /* nothing to forget */ }
}

export class ApiProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly price: number | null;
  constructor(status: number, code: string, message: string, price: number | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.price = price;
  }
}

async function call<T>(path: string, access: Access, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (access.judgeCode) headers['X-Judge-Code'] = access.judgeCode;
  else if (access.adminPassword) headers.authorization = `Bearer ${access.adminPassword}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`/api/be-the-ai${path}`, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), cache: 'no-store' });
  } catch {
    throw new ApiProblem(0, 'offline', 'Could not reach our server. Check your connection and try again.');
  }
  let json: unknown = null;
  try { json = await res.json(); } catch { json = null; }
  if (!res.ok) {
    const e = (json ?? {}) as { error?: string; message?: string; price?: number };
    throw new ApiProblem(res.status, e.error ?? 'error', e.message ?? 'Something went wrong on our side. Please try again.', typeof e.price === 'number' ? e.price : null);
  }
  return json as T;
}

/** A paid answer's photo, checked against the fingerprint the AI got out of the locked answer. */
export async function getPhoto(access: Access, taskId: string, receiptId: string, sha256: string): Promise<Blob> {
  const headers: Record<string, string> = {};
  if (access.judgeCode) headers['X-Judge-Code'] = access.judgeCode;
  else if (access.adminPassword) headers.authorization = `Bearer ${access.adminPassword}`;
  const res = await fetch(`/api/be-the-ai/ask/${encodeURIComponent(taskId)}/photo/${encodeURIComponent(receiptId)}`, { headers, cache: 'no-store' });
  if (!res.ok) throw new Error('not available');
  const bytes = await res.arrayBuffer();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
  if (digest !== sha256) throw new Error('not the locked photo');
  return new Blob([bytes], { type: 'image/jpeg' });
}

const NOBODY: Access = { judgeCode: null, adminPassword: null };
export const getExamples = () => call<{ examples: Example[] }>('/examples', NOBODY).then((r) => r.examples);
export const startExample = (id: string) => call<AskView>('/example', NOBODY, { method: 'POST', body: { id } });

export const getStatus = (access: Access) => call<StatusView>('/status', access);
export const startAsk = (access: Access, body: AskBody) => call<AskView>('/ask', access, { method: 'POST', body });
export const getAsk = (access: Access, taskId: string) => call<AskView>(`/ask/${encodeURIComponent(taskId)}`, access);
