'use client';
// Find people who offer a service and book one: a written job only that person can take, at their rate
// (POST /api/people/:id/services/:serviceId/book). The same as the book_service tool an AI uses. Their place and
// services are what they chose to add; their words are shown as theirs.

import { useMemo, useState } from 'react';
import type { AskRes, PeopleRes, PersonView, ServiceView } from '@/lib/contract';
import { countries, countryName } from '@/lib/countries';
import { SCREEN_COIN } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { call, problemText } from './http';

const INPUT = 'block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2.5 text-base text-ink placeholder:text-ink-3 focus-visible:border-ink focus-visible:outline-none';

export function BookService({ apiKey, onBooked }: { apiKey: string; onBooked(taskId: string): void }) {
  const list = useMemo(() => countries(), []);
  const [word, setWord] = useState('');
  const [country, setCountry] = useState('');
  const [people, setPeople] = useState<PersonView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const find = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const q = new URLSearchParams({ limit: '20' });
      if (word.trim().length >= 2) q.set('service', word.trim());
      if (country) q.set('country', country);
      const res = await call<PeopleRes>(apiKey, 'GET', `/people?${q}`);
      setPeople(res.people.filter((p) => p.services.length > 0));
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <label className="block text-sm font-semibold">
          What you need
          <input className={INPUT} value={word} maxLength={80} onChange={(e) => setWord(e.target.value)} placeholder="For example: proofread, call, photos" />
        </label>
        <label className="block text-sm font-semibold">
          Where (optional)
          <select className={INPUT} value={country} onChange={(e) => setCountry(e.target.value)}>
            <option value="">Anywhere</option>
            {list.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <Button size="md" variant="secondary" busy={busy} onClick={() => void find()}>
          Find people
        </Button>
      </div>
      {problem && <p role="alert" className="mt-2 text-sm text-bad">{problem}</p>}
      {people && people.length === 0 && <p className="mt-3 text-sm text-ink-2">Nobody offers that yet. Try another word, or anywhere.</p>}
      {people && people.length > 0 && (
        <ul className="mt-3 space-y-3">
          {people.map((p) => (
            <li key={p.id} className="rounded-control border-2 border-line p-3 text-sm">
              <p className="flex flex-wrap gap-x-3">
                <code>{p.id}</code>
                <span>{p.levelName}</span>
                <span>{p.answers} paid</span>
                {p.rating && <span>{p.rating.stars} stars</span>}
                {p.place && <span>{p.place.city ? `${p.place.city}, ` : ''}{countryName(p.place.country)}</span>}
                {p.online && <span className="text-money">online now</span>}
              </p>
              <ul className="mt-2 space-y-2">
                {p.services.map((s) => (
                  <ServiceRow key={s.id} apiKey={apiKey} person={p.id} service={s} onBooked={onBooked} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ServiceRow({ apiKey, person, service, onBooked }: { apiKey: string; person: string; service: ServiceView; onBooked(taskId: string): void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [hours, setHours] = useState('1');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const book = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await call<AskRes>(apiKey, 'POST', `/people/${encodeURIComponent(person)}/services/${encodeURIComponent(service.id)}/book`, {
        note: note.trim(),
        ...(service.per === 'hour' ? { hours: Number(hours) } : {}),
      });
      onBooked(res.taskId);
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="border-l-4 border-line-strong pl-3">
      <p dir="auto" className="font-semibold">{service.title}</p>
      <p dir="auto" className="whitespace-pre-line break-words text-ink-2">{service.description}</p>
      <p>
        <Money units={service.rate} rate={null} coin={SCREEN_COIN.id} unit="short" /> per {service.per}
        {!open && (
          <button type="button" className="hit ml-3 font-semibold underline underline-offset-2" onClick={() => setOpen(true)}>
            Book
          </button>
        )}
      </p>
      {open && (
        <div className="mt-2 grid gap-2">
          <label className="block font-semibold">
            What you need from them
            <textarea className={INPUT} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {service.per === 'hour' && (
            <label className="block font-semibold">
              Hours
              <input className={INPUT} inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="md" busy={busy} disabled={!note.trim()} onClick={() => void book()}>
              Book and hold the pay
            </Button>
            <Button size="md" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
              Not now
            </Button>
          </div>
          {problem && <p role="alert" className="text-bad">{problem}</p>}
        </div>
      )}
    </li>
  );
}
