'use client';
// One key per app (GET/POST /api/keys, DELETE /api/keys/:id): extra keys on the same account and balance, each
// switched off on its own. Only the main key can make or switch off keys; an extra key sees the list.

import { useCallback, useEffect, useId, useState } from 'react';
import type { KeysRes, NewKeyRes } from '@/lib/contract';
import { KEY_RULES } from '@/lib/contract';
import { LocalTime } from '@/components/local-time';
import { Button } from '@/components/ui/button';
import { call, problemText } from './http';

const INPUT = 'block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2 text-base text-ink focus-visible:border-ink focus-visible:outline-none';

export function AppKeys({ apiKey }: { apiKey: string }) {
  const [keys, setKeys] = useState<KeysRes | null>(null);
  const [name, setName] = useState('');
  const [made, setMade] = useState<NewKeyRes | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const id = useId();
  const load = useCallback(() => call<KeysRes>(apiKey, 'GET', '/keys').then(setKeys, () => setKeys(null)), [apiKey]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!keys) return null;
  const isMain = keys.thisKey === 'main';
  const live = keys.keys.filter((k) => k.revokedAt === null);
  const act = async (what: string, run: () => Promise<unknown>, done?: string) => {
    setBusy(what);
    setNote(null);
    try {
      await run();
      await load();
      if (done) setNote(done);
    } catch (e) {
      setNote(problemText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <details className="mt-4 text-sm">
      <summary className="hit cursor-pointer font-semibold underline underline-offset-2">
        One key per app: {live.length === 0 ? 'none yet' : `${live.length} in use`}
      </summary>
      <p className="mt-2 text-ink-2">
        Give each app its own key on this account: same balance and limits. If one leaks, switch off that one and
        nothing else changes. {isMain ? '' : 'You opened this page with an extra key, so only the main key can make or switch off keys.'}
      </p>
      {live.length > 0 && (
        <ul className="mt-2 space-y-2">
          {live.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 rounded-control border-2 border-line p-2">
              <span>
                <span className="font-semibold">{k.name}</span>
                {k.id === keys.thisKey && ' (the key you are using)'}
                <span className="block text-ink-3">
                  {k.lastUsedAt === null ? 'not used yet' : <>last used <LocalTime ms={k.lastUsedAt} style="short" /></>}
                </span>
              </span>
              {isMain && (
                <Button size="md" variant="secondary" busy={busy === k.id} disabled={busy !== null} onClick={() => void act(k.id, () => call(apiKey, 'DELETE', `/keys/${k.id}`), `"${k.name}" is switched off.`)}>
                  Switch off
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {made && (
        <div className="mt-3 rounded-control border-2 border-ink p-3" role="status">
          <p className="font-semibold">The key for &quot;{made.name}&quot;. Copy it now: it is shown only this once.</p>
          <code className="mt-1 block break-all">{made.apiKey}</code>
        </div>
      )}
      {isMain && live.length < KEY_RULES.maxLive && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label htmlFor={id} className="grow font-semibold">
            Name of the app
            <input id={id} className={INPUT} maxLength={KEY_RULES.nameMaxChars} value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Desktop, my research agent..." />
          </label>
          <Button
            size="md"
            busy={busy === 'new'}
            disabled={busy !== null || !name.trim()}
            onClick={() =>
              void act('new', async () => {
                setMade(await call<NewKeyRes>(apiKey, 'POST', '/keys', { name: name.trim() }));
                setName('');
              })
            }
          >
            Make a key
          </Button>
        </div>
      )}
      {note && (
        <p role="status" className="mt-2">
          {note}
        </p>
      )}
    </details>
  );
}
