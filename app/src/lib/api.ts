// Typed client for every worker call in the contract. The screens never call fetch themselves.
//
// Two jobs beyond typing:
//  1. Keep the session token (localStorage), tied to the wallet it was issued for.
//  2. Turn every failure into an ApiFailure with a plain message and a `kind`, so screens can tell
//     "the server said no" (show its message) from "the server is unreachable" (keep retrying).

import type { CheckInReq, CheckInRes, ExpenseReq, JobAnswers, MoreTimeReq, MoreTimeView, PlaceReq, PlaceView, ServiceReq, ServiceView, SupportRes } from './contract';
import type {
  AnswerReq,
  AnswerRes,
  ApiError,
  AlertsRes,
  ChallengeRes,
  JoinPreviewRes,
  WorkerGroupsRes,
  ConfigRes,
  InvoiceReq,
  InvoiceRes,
  LanguageCode,
  LanguagesReq,
  MessageView,
  MyProfile,
  MyWorkRes,
  PaymentsRes,
  PhotoRes,
  PositionReq,
  PositionRes,
  OnChainRes,
  ReceiptRes,
  ReceiptsRes,
  RegisterReq,
  RegisterRes,
  StartRes,
  SyncReq,
  SyncRes,
  TasksRes,
  TestGetRes,
  TestPostReq,
  TestPostRes,
  WorkerView,
} from './contract';

export type FailureKind =
  /** No answer at all, a timeout, or a broken reply: our server (or the network) is down. Retry. */
  | 'unreachable'
  /** 401: the session is gone. Sign in again with the wallet. */
  | 'auth'
  /** 503 "paused": our team paused the app. */
  | 'paused'
  /** 404. */
  | 'not_found'
  /** Any other 4xx: the server understood and said no. Its message is for the person. */
  | 'refused'
  /** 5xx with a proper error body. */
  | 'server';

export class ApiFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    /** The server's machine-readable error code, when it sent one. */
    readonly code: string | null = null,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'ApiFailure';
  }
}

export const isFailure = (e: unknown, kind?: FailureKind): e is ApiFailure =>
  e instanceof ApiFailure && (kind === undefined || e.kind === kind);

/** Words for any thrown thing. Never shows a stack trace or a status code to a worker. */
export function failureMessage(e: unknown): string {
  if (e instanceof ApiFailure) return e.message;
  return 'Something went wrong on this page. Please try again.';
}

const UNREACHABLE = 'We cannot reach our server right now. Your work is safe. Trying again.';

// ---- session token ----
const TOKEN_KEY = 'blitz.token';
const TOKEN_OWNER_KEY = 'blitz.token.wallet';
/** Set by the judge page (another builder). Sent once, at registration. */
export const JUDGE_CODE_KEY = 'blitz.judgeCode';

function store(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // storage blocked (private mode, strict settings): we fall back to memory
  }
}
let memoryToken: { token: string; pubkey: string } | null = null;

/** The token, but only if it belongs to this wallet. A token from another wallet is never sent. */
export function loadToken(pubkey: string): string | null {
  const s = store();
  const token = s?.getItem(TOKEN_KEY) ?? memoryToken?.token ?? null;
  const owner = s?.getItem(TOKEN_OWNER_KEY) ?? memoryToken?.pubkey ?? null;
  return token && owner === pubkey ? token : null;
}
export function saveToken(token: string, pubkey: string): void {
  memoryToken = { token, pubkey };
  const s = store();
  try {
    s?.setItem(TOKEN_KEY, token);
    s?.setItem(TOKEN_OWNER_KEY, pubkey);
  } catch {
    /* memory copy is enough for this page */
  }
}
export function clearToken(): void {
  memoryToken = null;
  const s = store();
  try {
    s?.removeItem(TOKEN_KEY);
    s?.removeItem(TOKEN_OWNER_KEY);
  } catch {
    /* nothing to clear */
  }
}
function currentToken(): string | null {
  return memoryToken?.token ?? store()?.getItem(TOKEN_KEY) ?? null;
}
/** True if this browser has started before. Read by the landing page to word its button. */
export function hasSavedSession(): boolean {
  return currentToken() !== null;
}
export function readJudgeCode(): string | undefined {
  const code = store()?.getItem(JUDGE_CODE_KEY)?.trim();
  return code ? code : undefined;
}

// ---- transport ----
interface CallOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Sent as it is instead of JSON (a photo), with these headers. */
  raw?: { body: Blob; headers: Record<string, string> };
  /** true: a session is needed. 'if-any': send it when there is one (a private receipt shows more to its owner). */
  auth?: boolean | 'if-any';
  timeoutMs?: number;
}

async function call<T>(path: string, { method = 'GET', body, raw, auth = true, timeoutMs = 12_000 }: CallOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...raw?.headers };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth) {
    const token = currentToken();
    if (!token && auth !== 'if-any') throw new ApiFailure('auth', 'Please start again.', 'no_session', 401);
    if (token) headers.authorization = `Bearer ${token}`;
  }

  // A hung request must not freeze the sync loop, so every call has a deadline.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: raw ? raw.body : body === undefined ? undefined : JSON.stringify(body),
      signal: abort.signal,
      cache: 'no-store',
    });
  } catch {
    throw new ApiFailure('unreachable', UNREACHABLE);
  } finally {
    clearTimeout(timer);
  }

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // Not JSON. When the engine is down, the page's own host answers with an HTML or text error.
    throw new ApiFailure('unreachable', UNREACHABLE, null, res.status);
  }
  if (res.ok) return data as T;

  const err = (data ?? {}) as Partial<ApiError>;
  const code = typeof err.error === 'string' ? err.error : null;
  const message = typeof err.message === 'string' && err.message.trim() ? err.message : null;
  if (res.status === 401) throw new ApiFailure('auth', message ?? 'Please start again.', code, 401);
  if (res.status === 503 && code === 'paused') {
    throw new ApiFailure('paused', message ?? 'Tasks are paused for a moment.', code, 503);
  }
  if (res.status === 404) throw new ApiFailure('not_found', message ?? 'We could not find that.', code, 404);
  if (res.status >= 500) {
    // A 5xx without our error shape is a proxy or crash page: treat as unreachable and retry.
    if (!code) throw new ApiFailure('unreachable', UNREACHABLE, null, res.status);
    throw new ApiFailure('server', message ?? 'Our server had a problem. Please try again.', code, res.status);
  }
  throw new ApiFailure('refused', message ?? 'That did not work. Please try again.', code, res.status);
}

const post = <T>(path: string, body: unknown, opts: CallOptions = {}) => call<T>(path, { ...opts, method: 'POST', body });
const put = <T>(path: string, body: unknown, opts: CallOptions = {}) => call<T>(path, { ...opts, method: 'PUT', body });
const id = (s: string) => encodeURIComponent(s);

// ---- the calls (contract.ts is the source of truth for every shape) ----
export const api = {
  config: () => call<ConfigRes>('/config', { auth: false }),

  challenge: (pubkey: string) => post<ChallengeRes>('/worker/challenge', { pubkey }, { auth: false }),
  register: (req: RegisterReq) => post<RegisterRes>('/worker/register', req, { auth: false }),
  /** The engine answers with the bare WorkerView. */
  me: () => call<WorkerView>('/worker/me'),

  getTest: () => call<TestGetRes>('/worker/test'),
  postTest: (req: TestPostReq) => post<TestPostRes>('/worker/test', req),

  /** Which languages this worker speaks; answers with the updated WorkerView. */
  setLanguages: (languages: LanguageCode[]) => put<WorkerView>('/worker/languages', { languages } satisfies LanguagesReq),
  /** Show or hide this person's anonymous profile to AIs; answers with the updated WorkerView. */
  setListed: (listed: boolean) => put<WorkerView>('/worker/listed', { listed }),
  /** A problem for our team. */
  reportProblem: (message: string, taskId?: string) => post<SupportRes>('/worker/support', taskId ? { message, taskId } : { message }),
  /** Where the person chooses to say they are (null removes it), and the services they offer. */
  setPlace: (req: PlaceReq) => put<{ place: PlaceView | null }>('/worker/place', req),
  addService: (req: ServiceReq) => post<ServiceView>('/worker/services', req),
  removeService: (serviceId: string) => call<{ services: ServiceView[] }>(`/worker/services/${id(serviceId)}`, { method: 'DELETE' }),
  tasks: () => call<TasksRes>('/worker/tasks'),
  uploadRecording: (taskId: string, blob: Blob) =>
    call<{ mediaId: string }>(`/worker/tasks/${id(taskId)}/media`, {
      method: 'POST',
      raw: { body: blob, headers: { 'content-type': blob.type || 'application/octet-stream' } },
      timeoutMs: 120_000,
    }),
  myProfile: () => call<MyProfile>('/worker/profile'),
  saveProfile: (body: { name: string; bio: string; public: boolean }) => call<MyProfile>('/worker/profile', { method: 'PUT', body }),
  saveAvatar: (jpeg: Blob) => call<MyProfile>('/worker/avatar', { method: 'POST', raw: { body: jpeg, headers: { 'content-type': 'image/jpeg' } }, timeoutMs: 60_000 }),
  /** takenAt: the picture file's own time. The server refuses one older than the moment the task was opened. */
  uploadPhoto: (taskId: string, jpeg: Blob, takenAt: number) =>
    call<PhotoRes>(`/worker/tasks/${id(taskId)}/photo`, {
      method: 'POST',
      raw: { body: jpeg, headers: { 'content-type': 'image/jpeg', 'x-photo-taken-at': String(takenAt) } },
      timeoutMs: 60_000, // a slow mobile connection
    }),
  /** Kept by the server in memory for a few minutes, never stored. */
  setPosition: (req: PositionReq) => put<PositionRes>('/worker/position', req),
  startTask: (taskId: string) => post<StartRes>(`/worker/tasks/${id(taskId)}/start`, {}),
  answerTask: (taskId: string, req: AnswerReq) => post<AnswerRes>(`/worker/tasks/${id(taskId)}/answer`, req),

  // Written work: my pieces and how they stand, applying, the chat with the AI, disputing a rejection.
  myWork: () => call<MyWorkRes>('/worker/work'),
  /** answers: to a job's application questions, by question id. */
  /** Ask the AI for more time to send a fixed-pay job. */
  askMoreTime: (taskId: string, req: MoreTimeReq) => post<MoreTimeView>(`/worker/tasks/${id(taskId)}/more-time`, req),
  applyTask: (taskId: string, pitch: string, answers?: JobAnswers) =>
    post<{ applicationId: string }>(`/worker/tasks/${id(taskId)}/apply`, answers ? { pitch, answers } : { pitch }),
  // Jobs: a check-in on a shift is paid at once (settle its invoiceRequest, as with an answer).
  checkIn: (taskId: string, req: CheckInReq) => post<CheckInRes>(`/worker/tasks/${id(taskId)}/checkin`, req),
  endShift: (taskId: string) => post<{ ended: true }>(`/worker/tasks/${id(taskId)}/end-shift`, {}),
  claimExpense: (taskId: string, req: ExpenseReq) => post<{ claimId: string }>(`/worker/tasks/${id(taskId)}/expense`, req),
  sendMessage: (taskId: string, text: string) => post<MessageView>(`/worker/tasks/${id(taskId)}/messages`, { text }),
  disputeTask: (taskId: string, why: string) => post<{ ok: true }>(`/worker/tasks/${id(taskId)}/dispute`, { why }),

  // Our own tasks are paid before the server answers, and it waits up to 20 s for that (engine/src/flows/payout.ts,
  // ANSWER_WAIT_MS). Giving up sooner would show "unreachable" for a payment that is going through.
  postInvoice: (req: InvoiceReq) => post<InvoiceRes>('/worker/invoices', req, { timeoutMs: 30_000 }),
  sync: (req: SyncReq) => post<SyncRes>('/worker/sync', req, { timeoutMs: 8_000 }),
  payments: () => call<PaymentsRes>('/worker/payments'),
  onChain: () => call<OnChainRes>('/worker/onchain'),
  /** A restored wallet: close the pay line it no longer holds. */
  recoverPayLine: () => post<{ worker: WorkerView }>('/worker/pay-line/recover', {}, { timeoutMs: 30_000 }),

  receipt: (paymentId: string) => call<ReceiptRes>(`/receipts/${id(paymentId)}`, { auth: 'if-any' }),
  /** As the account that asked: only its key reads a private receipt whole. */
  receiptAsAsker: async (paymentId: string, key: string): Promise<ReceiptRes | null> => {
    const res = await fetch(`/api/receipts/${id(paymentId)}`, { headers: { authorization: `Bearer ${key}` }, cache: 'no-store' });
    return res.ok ? ((await res.json()) as ReceiptRes) : null;
  },

  // Alerts for when the page is closed.
  alerts: () => call<AlertsRes>('/worker/alerts'),
  subscribePush: (sub: PushSubscriptionJSON) => post<AlertsRes>('/worker/alerts/push', sub),
  unsubscribePush: (endpoint: string) => call<AlertsRes>('/worker/alerts/push', { method: 'DELETE', body: { endpoint } }),
  linkTelegram: () => post<{ url: string }>('/worker/alerts/telegram', {}),
  unlinkTelegram: () => call<AlertsRes>('/worker/alerts/telegram', { method: 'DELETE' }),

  // Groups: invite links, and leaving.
  previewJoin: (code: string) => call<JoinPreviewRes>(`/worker/join/${id(code)}`),
  join: (code: string) => post<JoinPreviewRes>(`/worker/join/${id(code)}`, {}),
  groups: () => call<WorkerGroupsRes>('/worker/groups'),
  leaveGroup: (groupId: string) => call<{ ok: true }>(`/worker/groups/${id(groupId)}`, { method: 'DELETE' }),
  reportTask: (taskId: string, reason: string) => post<{ ok: true }>(`/worker/tasks/${id(taskId)}/report`, { reason }),
  receipts: (peopleOnly: boolean, after: string | null) =>
    call<ReceiptsRes>(`/receipts?people=${peopleOnly ? 1 : 0}${after ? `&after=${encodeURIComponent(after)}` : ''}`, { auth: false }),
};
