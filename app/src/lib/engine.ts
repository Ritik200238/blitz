// Reading from our engine while a page is rendered on the server. null when it cannot be reached.
const ENGINE = (process.env.ENGINE_URL || 'http://127.0.0.1:8460').replace(/\/$/, '');

export async function engineGet<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${ENGINE}/api${path}`, { cache: 'no-store', signal: AbortSignal.timeout(4_000) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}
