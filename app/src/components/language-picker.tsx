'use client';
// "Which languages do you speak?" Tasks that need a native speaker go only to people who picked that language.
// Open by itself until the worker has picked at least one; after that it folds into one line.

import { useEffect, useState } from 'react';

/** Set once the worker has answered the question, even with "only English", so it stops asking. */
const ASKED_KEY = 'blitz.languagesAsked';
import { api, failureMessage } from '@/lib/api';
import { LANGUAGE_CODES, LANGUAGES, MAX_WORKER_LANGUAGES, type LanguageCode } from '@/lib/contract';
import { useSession } from '@/lib/session';
import { Button } from './ui/button';

export function LanguagePicker() {
  const { worker, withSession, refresh } = useSession();
  const saved = worker?.languages ?? [];
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<LanguageCode[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answered, setAnswered] = useState(true); // true until read, so the box does not flash open
  useEffect(() => {
    try {
      setAnswered(localStorage.getItem(ASKED_KEY) === '1');
    } catch {
      setAnswered(false);
    }
  }, []);
  // The languages this browser is set to come first, so most people find theirs without looking.
  const [own, setOwn] = useState<string[]>([]);
  useEffect(() => {
    setOwn(navigator.languages.map((l) => l.slice(0, 2).toLowerCase()));
  }, []);
  if (!worker) return null;

  const showing = open || (saved.length === 0 && !answered);
  const rank = (code: LanguageCode) => (own.indexOf(code) === -1 ? own.length : own.indexOf(code));
  const ordered = [...LANGUAGE_CODES].sort((a, b) => rank(a) - rank(b));
  const chosen = picked ?? saved;
  const toggle = (code: LanguageCode) => {
    setError(null);
    setPicked(chosen.includes(code) ? chosen.filter((c) => c !== code) : chosen.length >= MAX_WORKER_LANGUAGES ? chosen : [...chosen, code]);
  };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await withSession(() => api.setLanguages(chosen));
      await refresh();
      try {
        localStorage.setItem(ASKED_KEY, '1');
      } catch {
        // Private mode: the box may ask again next time; nothing else depends on it.
      }
      setAnswered(true);
      setPicked(null);
      setOpen(false);
    } catch (e) {
      setError(failureMessage(e));
    } finally {
      setSaving(false);
    }
  };

  if (!showing) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 text-sm text-ink-2">
        <span>{saved.length === 0 ? 'Tasks in other languages are hidden.' : `You speak: ${saved.map((c) => LANGUAGES[c].name).join(', ')}`}</span>
        <button type="button" className="font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink" onClick={() => setOpen(true)}>
          {saved.length === 0 ? 'Add a language' : 'Change'}
        </button>
      </p>
    );
  }

  return (
    <section aria-labelledby="langs-title" className="rounded-card bg-sunk p-5 sm:p-6">
      <h2 id="langs-title" className="text-3xl font-extrabold">
        Which languages do you speak well?
      </h2>
      <p className="mt-1 text-sm leading-6 text-ink-2">
        Some tasks need a native speaker: does a sentence sound natural, is a reply polite. They go only to people who
        speak the language. Pick up to {MAX_WORKER_LANGUAGES}. Be honest: we mix in checks, and people who fail them are
        stopped.
      </p>
      <div role="group" aria-labelledby="langs-title" className="mt-4 flex max-h-56 flex-wrap gap-2 overflow-y-auto">
        {ordered.map((code) => {
          const on = chosen.includes(code);
          const lang = LANGUAGES[code];
          return (
            <button
              key={code}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(code)}
              disabled={saving || (!on && chosen.length >= MAX_WORKER_LANGUAGES)}
              className={`rounded-full border px-3 py-1.5 text-sm transition-colors disabled:opacity-40 max-sm:min-h-11 ${
                on ? 'border-brand bg-brand text-on-brand' : 'border-line-strong bg-card hover:bg-line'
              }`}
            >
              {lang.name}
              {lang.native !== lang.name && (
                <span className={`ml-1.5 ${on ? 'text-white/80' : 'text-ink-3'}`} lang={code}>
                  {lang.native}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button size="md" onClick={() => void save()} busy={saving} disabled={picked === null && saved.length > 0 && answered}>
          {chosen.length === 0 ? 'Only English for now' : 'Save my languages'}
        </Button>
        {(saved.length > 0 || answered) && (
          <Button size="md" variant="quiet" onClick={() => { setPicked(null); setOpen(false); }} disabled={saving}>
            Cancel
          </Button>
        )}
      </div>
    </section>
  );
}
