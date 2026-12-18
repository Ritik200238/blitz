'use client';
// The people who chose to show themselves: search and filter here, then ask one of them.

import Link from 'next/link';
import { useState } from 'react';
import { LANGUAGE_CODES, LANGUAGES, type LanguageCode, type PublicProfile } from '@/lib/contract';
import { countryName } from '@/lib/countries';

const FIELD = 'min-h-11 rounded-control border-2 border-line-strong bg-card px-3 text-base text-ink focus-visible:border-ink';

export function People({ profiles }: { profiles: PublicProfile[] }) {
  const [text, setText] = useState('');
  const [language, setLanguage] = useState<LanguageCode | ''>('');
  const [online, setOnline] = useState(false);
  const want = text.trim().toLowerCase();
  const shown = profiles.filter(
    (p) =>
      (!language || p.languages.includes(language)) &&
      (!online || p.online) &&
      (!want || [p.name, p.bio, p.city, p.country && countryName(p.country), ...p.services.map((s) => s.title)].some((v) => v?.toLowerCase().includes(want))),
  );
  return (
    <>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <input aria-label="Search people" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by name, skill or place" className={`${FIELD} min-w-0 flex-1`} />
        <select aria-label="Language" value={language} onChange={(e) => setLanguage(e.target.value as LanguageCode | '')} className={FIELD}>
          <option value="">Any language</option>
          {LANGUAGE_CODES.map((c) => (
            <option key={c} value={c}>{LANGUAGES[c].name}</option>
          ))}
        </select>
        <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} className="size-5 accent-[var(--brand)]" />
          Online now
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="mt-6 text-ink-2">Nobody matches. Change the search.</p>
      ) : (
        <ul className="mt-6 grid gap-4 sm:grid-cols-2">
          {shown.map((p) => (
            <li key={p.id} className="flex flex-col rounded-card border-2 border-ink bg-card p-5">
              <div className="flex items-center gap-3">
                {p.avatar ? (
                  <img src={`/api/profiles/${p.id}/avatar`} alt="" className="size-14 rounded-full object-cover" />
                ) : (
                  <span aria-hidden="true" className="grid size-14 place-items-center rounded-full bg-sun text-2xl font-extrabold text-black">{[...p.name][0]?.toUpperCase()}</span>
                )}
                <div className="min-w-0">
                  <h2 dir="auto" className="break-words text-xl font-extrabold">{p.name}</h2>
                  <p className="text-sm text-ink-3">
                    {p.online && <span className="font-bold text-money">Online · </span>}
                    {p.levelName} · {p.answers} paid {p.answers === 1 ? 'answer' : 'answers'}
                    {p.rating && ` · ${p.rating.stars} ★ (${p.rating.count})`}
                  </p>
                </div>
              </div>
              {p.bio && <p dir="auto" className="mt-3 break-words leading-7">{p.bio}</p>}
              <p className="mt-2 text-sm text-ink-2">
                {[p.languages.map((c) => LANGUAGES[c].name).join(', '), [p.city, p.country && countryName(p.country)].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
              </p>
              {p.services.length > 0 && <p className="mt-1 text-sm text-ink-2">Offers: {p.services.map((s) => s.title).join(', ')}</p>}
              <p className="mt-auto pt-3">
                <Link href={`/ask?only=${p.id}`} className="inline-flex min-h-11 items-center rounded-full border-2 border-ink px-4 text-sm font-bold hover:bg-sunk">
                  Ask {p.name}
                </Link>
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
