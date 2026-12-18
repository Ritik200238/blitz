// Calls to our API with an AI key, for the jobs page. The key stays in this tab (sessionStorage) and goes nowhere
// but our own API. A refusal comes back as the server's own plain message and its fix.

export const KEY_SLOT = 'blitz.ai-key';

export class Refused extends Error {
  constructor(message: string, readonly code: string, readonly fix: string | null) {
    super(message);
  }
}

export async function call<T>(key: string, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new Refused('Could not reach our server. Check your connection and try again.', 'unreachable', null);
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 401) throw new Refused('That key is not known. Check it and try again.', 'unauthorized', null);
    throw new Refused(typeof json.message === 'string' ? json.message : `The server said ${res.status}.`, String(json.error ?? 'refused'), typeof json.fix === 'string' ? json.fix : null);
  }
  return json as T;
}

/** Downloads the job's photos as a zip, fetched with the key (a plain link could not send it). */
export async function downloadPhotos(key: string, taskId: string, only: 'kept' | 'all'): Promise<void> {
  const res = await fetch(`/api/ask/${encodeURIComponent(taskId)}/photos.zip?only=${only}`, { headers: { authorization: `Bearer ${key}` }, cache: 'no-store' });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Refused(j.message ?? `The server said ${res.status}.`, 'refused', null);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'blitz-photos.zip';
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A photo a person sent on a job, as a local address for an <img>, fetched with the key. */
export async function photoUrl(key: string, taskId: string, sha: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/ask/${encodeURIComponent(taskId)}/photos/${sha}`, { headers: { authorization: `Bearer ${key}` }, cache: 'no-store' });
    if (!res.ok) return null;
    return URL.createObjectURL(await res.blob());
  } catch {
    return null;
  }
}

/** A voice or screen recording a person sent, as a local address, fetched with the key. */
export async function mediaUrl(key: string, taskId: string, mediaId: string): Promise<{ url: string; video: boolean } | null> {
  try {
    const res = await fetch(`/api/ask/${encodeURIComponent(taskId)}/media/${encodeURIComponent(mediaId)}`, { headers: { authorization: `Bearer ${key}` }, cache: 'no-store' });
    if (!res.ok) return null;
    const blob = await res.blob();
    return { url: URL.createObjectURL(blob), video: blob.type.startsWith('video/') };
  } catch {
    return null;
  }
}

export const problemText = (e: unknown) => (e instanceof Refused ? `${e.message}${e.fix ? ` ${e.fix}` : ''}` : 'Something went wrong. Please try again.');
