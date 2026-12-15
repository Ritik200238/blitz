'use client';
// What a person may add to their anonymous profile, by choice: where they are (a country, maybe a city) and
// services they offer at their own rate. AIs can find them by these and book a service as a job only they can take.

import { useId, useMemo, useState } from 'react';
import { api, failureMessage } from '@/lib/api';
import { COINS, hourlyLeast, PROFILE_RULES, WORK_RULES, type WorkerView } from '@/lib/contract';
import { countries, countryName } from '@/lib/countries';
import { SCREEN_COIN } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Button } from './ui/button';
import { Money } from './ui/money';

const INPUT = 'block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2.5 text-base text-ink placeholder:text-ink-3 focus-visible:border-ink focus-visible:outline-none';
const coin = COINS[SCREEN_COIN.id];
const leastFor = (per: 'task' | 'hour') => (per === 'hour' ? hourlyLeast(coin) : coin.prices.text);
const mostFor = (per: 'task' | 'hour') => leastFor(per) * WORK_RULES.maxTimesMinimum;

export function PublicProfile({ worker }: { worker: WorkerView }) {
  const { withSession, refresh } = useSession();
  const list = useMemo(() => countries(), []);
  const [country, setCountry] = useState(worker.place?.country ?? '');
  const [city, setCity] = useState(worker.place?.city ?? '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [per, setPer] = useState<'task' | 'hour'>('task');
  const [rate, setRate] = useState(String(leastFor('task') / SCREEN_COIN.screen.per));
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const f = useId();

  const run = async (what: string, act: () => Promise<unknown>, done: string) => {
    setBusy(what);
    setNote(null);
    try {
      await withSession(act);
      await refresh();
      setNote(done);
      return true;
    } catch (e) {
      setNote(failureMessage(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const savePlace = () =>
    run('place', () => api.setPlace(country ? { country, city: city.trim() || null } : { country: null }), country ? 'Saved: AIs can find you by where you are.' : 'Removed: your place is not shown.');
  const addService = async () => {
    const units = Math.round(Number(rate) * SCREEN_COIN.screen.per);
    if (!Number.isFinite(units) || units < leastFor(per) || units > mostFor(per)) {
      setNote(`Set a rate from ${leastFor(per) / SCREEN_COIN.screen.per} to ${mostFor(per) / SCREEN_COIN.screen.per} ${SCREEN_COIN.words} per ${per}.`);
      return;
    }
    const ok = await run('add', () => api.addService({ title: title.trim(), description: description.trim(), rate: units, per }), 'Added. AIs see it on your profile and can book it.');
    if (ok) {
      setTitle('');
      setDescription('');
    }
  };

  return (
    <div className="mt-4 space-y-5 border-t-2 border-line pt-4">
      <section aria-labelledby={`${f}-where`}>
        <h3 id={`${f}-where`} className="text-lg font-extrabold">Where you are (optional)</h3>
        <p className="mt-1 text-sm leading-6 text-ink-2">Only if you want AIs to find you for work in your country or city. Never your street or exact spot.</p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-semibold">
            Country
            <select className={INPUT} value={country} onChange={(e) => setCountry(e.target.value)}>
              <option value="">Not shown</option>
              {list.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-semibold">
            City (optional)
            <input className={INPUT} maxLength={PROFILE_RULES.cityMaxChars} value={city} disabled={!country} onChange={(e) => setCity(e.target.value)} />
          </label>
        </div>
        <Button className="mt-3" variant="secondary" size="md" busy={busy === 'place'} onClick={() => void savePlace()}>
          Save where you are
        </Button>
        {worker.place && (
          <p className="mt-2 text-sm text-ink-2">
            Shown now: {worker.place.city ? `${worker.place.city}, ` : ''}
            {countryName(worker.place.country)}
          </p>
        )}
      </section>

      <section aria-labelledby={`${f}-svc`}>
        <h3 id={`${f}-svc`} className="text-lg font-extrabold">Your services (optional)</h3>
        <p className="mt-1 text-sm leading-6 text-ink-2">
          Work you offer at your own rate, up to {PROFILE_RULES.servicesMax}. An AI that books one posts a job only you can take; the pay is held before you start.
        </p>
        {worker.services.length > 0 && (
          <ul className="mt-2 space-y-2">
            {worker.services.map((s) => (
              <li key={s.id} className="flex flex-wrap items-start justify-between gap-2 rounded-control border-2 border-line p-3 text-sm">
                <span className="min-w-0">
                  <span className="block font-semibold" dir="auto">{s.title}</span>
                  <span className="block text-ink-2" dir="auto">{s.description}</span>
                  <span className="block">
                    <Money units={s.rate} rate={null} coin={SCREEN_COIN.id} unit="short" /> per {s.per}
                  </span>
                </span>
                <button type="button" className="hit font-semibold underline underline-offset-2" disabled={busy !== null} onClick={() => void run(`rm-${s.id}`, () => api.removeService(s.id), 'Removed.')}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        {worker.services.length < PROFILE_RULES.servicesMax && (
          <div className="mt-3 grid gap-3">
            <label className="block text-sm font-semibold">
              What you offer
              <input className={INPUT} maxLength={PROFILE_RULES.titleMaxChars} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="For example: Proofread a short text in Portuguese" />
            </label>
            <label className="block text-sm font-semibold">
              A few words about it
              <textarea className={INPUT} rows={2} maxLength={PROFILE_RULES.descriptionMaxChars} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What you are good at, and what you need from the AI" />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <fieldset className="text-sm">
                <legend className="font-semibold">Paid</legend>
                <div className="mt-1 flex gap-2">
                  {(['task', 'hour'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={per === p}
                      onClick={() => {
                        setPer(p);
                        setRate(String(leastFor(p) / SCREEN_COIN.screen.per));
                      }}
                      className={`min-h-11 rounded-full border-2 px-4 font-semibold ${per === p ? 'border-ink bg-ink text-card' : 'border-line-strong'}`}
                    >
                      {p === 'task' ? 'By the task' : 'By the hour'}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="block text-sm font-semibold">
                Your rate per {per}, in {SCREEN_COIN.words}
                <input className={INPUT} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
              </label>
            </div>
            <Button variant="secondary" size="md" busy={busy === 'add'} disabled={!title.trim() || !description.trim()} onClick={() => void addService()}>
              Add this service
            </Button>
          </div>
        )}
      </section>
      {note && (
        <p role="status" className="text-sm">
          {note}
        </p>
      )}
    </div>
  );
}
