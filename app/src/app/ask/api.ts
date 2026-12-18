// The ask page's calls. It uses the same public API an AI does, with a prepaid key kept in this browser only.

import type { AiKeyRes, AskEstimate, AskPreviewRes, AskReq, AskRes, AskStatusRes, ConfigRes, DraftRes, InviteRes, MyPeopleRes, ProfilesRes, MyQuestionsRes, PrepaidRes } from '@/lib/contract';

const KEY_SLOT = 'blitz.ask-key';
/** The "My questions" page reads this one, so a key made here opens there too. */
const TAB_SLOT = 'blitz.ai-key';

export function savedKey(): string | null {
  try {
    return localStorage.getItem(KEY_SLOT) ?? sessionStorage.getItem(TAB_SLOT);
  } catch {
    return null;
  }
}
export function keepKey(key: string | null): void {
  try {
    if (key === null) {
      localStorage.removeItem(KEY_SLOT);
      sessionStorage.removeItem(TAB_SLOT);
    } else {
      localStorage.setItem(KEY_SLOT, key);
      sessionStorage.setItem(TAB_SLOT, key);
    }
  } catch {
    /* storage blocked: the key lasts as long as this page */
  }
}

export class AskError extends Error {
  constructor(message: string, readonly status: number | null, readonly code: string | null) {
    super(message);
  }
}

async function send(path: string, key: string | null, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      cache: 'no-store',
      headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(key ? { authorization: `Bearer ${key}` } : {}) },
    });
  } catch {
    throw new AskError('We cannot reach the server right now. Try again in a moment.', null, null);
  }
  return res;
}

async function json<T>(path: string, key: string | null, init: RequestInit = {}, also: number[] = []): Promise<T> {
  const res = await send(path, key, init);
  const body = (await res.json().catch(() => null)) as (T & { error?: string; message?: string }) | null;
  if (body !== null && (res.ok || also.includes(res.status))) return body;
  throw new AskError(body?.message ?? 'The server did not answer properly. Try again.', res.status, body?.error ?? null);
}

const post = <T>(path: string, key: string | null, body: unknown) => json<T>(path, key, { method: 'POST', body: JSON.stringify(body) });

export const askApi = {
  newKey: () => post<AiKeyRes>('/ai-keys', null, { name: 'Website' }),
  balance: (key: string) => json<PrepaidRes>('/prepaid', key),
  preview: (key: string, req: AskReq) => post<AskPreviewRes>('/ask', key, { ...req, dryRun: true }),
  ask: (key: string, req: AskReq) => post<AskRes>('/ask', key, req),
  /** 410 (nobody answered) and 422 (people disagreed) are results, not failures. */
  status: (key: string, taskId: string) => json<AskStatusRes>(`/ask/${encodeURIComponent(taskId)}`, key, {}, [410, 422]),
  cancel: (key: string, taskId: string) => json<{ status: string }>(`/ask/${encodeURIComponent(taskId)}`, key, { method: 'DELETE' }),
  history: (key: string) => json<MyQuestionsRes>('/ask', key),
  team: (key: string) => json<MyPeopleRes>('/my-people', key),
  invite: (key: string) => post<InviteRes>('/my-people/invites', key, {}),
  estimate: () => json<AskEstimate>('/ask/estimate', null),
  config: () => json<ConfigRes>('/config', null),
  draft: (text: string) => post<DraftRes>('/draft', null, { text }),
  profiles: () => json<ProfilesRes>('/profiles', null),
  share: (key: string, taskId: string) => post<{ token: string }>(`/ask/${encodeURIComponent(taskId)}/share`, key, {}),
  unshare: (key: string, taskId: string) => json<{ ok: true }>(`/ask/${encodeURIComponent(taskId)}/share`, key, { method: 'DELETE' }),
  async upload(key: string, picture: Blob): Promise<string> {
    let res: Response;
    try {
      res = await fetch('/api/images', { method: 'POST', body: picture, headers: { 'content-type': 'image/jpeg', authorization: `Bearer ${key}` } });
    } catch {
      throw new AskError('We cannot reach the server right now. Try again in a moment.', null, null);
    }
    const body = (await res.json().catch(() => null)) as { imageId?: string; error?: string; message?: string } | null;
    if (res.ok && body?.imageId) return body.imageId;
    throw new AskError(body?.message ?? 'The picture did not upload. Try again.', res.status, body?.error ?? null);
  },
  async photo(key: string, taskId: string, receiptId: string): Promise<string | null> {
    const res = await send(`/ask/${encodeURIComponent(taskId)}/photo/${encodeURIComponent(receiptId)}`, key);
    return res.ok ? URL.createObjectURL(await res.blob()) : null;
  },
};
