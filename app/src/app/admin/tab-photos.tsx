'use client';
// Admin: the latest photos people sent with photo tasks, and a button to delete one (a face, a number plate,
// the inside of a home). Deleting removes the picture only: the answer and its pay stay.
import { useCallback, useEffect, useState } from 'react';
import { BTN_DANGER, CARD, api, dayAndClock } from '../inside/client';

interface PhotoRow {
  id: string;
  question: string;
  worker_id: string;
  bytes: number;
  created_at: number;
  deleted_at: number | null;
  delete_reason: string | null;
}

export function PhotosTab({ password, onProblem }: { password: string; onProblem: (e: unknown) => void }) {
  const [photos, setPhotos] = useState<PhotoRow[] | null>(null);
  const load = useCallback(async () => {
    try { setPhotos((await api<{ photos: PhotoRow[] }>('/admin/photos', { adminPassword: password })).photos); } catch (e) { onProblem(e); }
  }, [password, onProblem]);
  useEffect(() => { void load(); }, [load]);

  const remove = async (p: PhotoRow) => {
    if (!window.confirm('Delete this picture for good? The answer and its pay stay.')) return;
    try { await api(`/admin/photos/${encodeURIComponent(p.id)}/delete`, { adminPassword: password }, { method: 'POST' }); await load(); } catch (e) { onProblem(e); }
  };

  return (
    <section className={CARD}>
      <h2 className="font-display text-xl font-semibold">Photos</h2>
      <p className="mb-3 text-sm text-ink-2">The latest 100 photos sent with photo tasks. Delete any with a face, a number plate or the inside of a home.</p>
      {!photos ? <p className="text-sm text-ink-3">Loading…</p> : photos.length === 0 ? <p className="text-sm text-ink-2">No photos yet.</p> : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {photos.map((p) => (
            <li key={p.id} className="flex flex-col gap-2 border border-line p-3">
              {p.deleted_at === null ? <AdminPhoto id={p.id} password={password} /> : <p className="grid aspect-[4/3] place-items-center bg-sunk text-sm text-ink-3">Deleted ({p.delete_reason})</p>}
              <p className="text-sm text-ink">{p.question}</p>
              <p className="font-mono text-xs text-ink-3">{dayAndClock(p.created_at)} · {Math.round(p.bytes / 1000)} KB</p>
              {p.deleted_at === null && <button type="button" className={BTN_DANGER} onClick={() => void remove(p)}>Delete picture</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The picture needs the admin password in a header, so it is fetched and shown from memory. */
function AdminPhoto({ id, password }: { id: string; password: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let gone = false;
    void fetch(`/api/admin/photos/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${password}` }, cache: 'no-store' })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || gone) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id, password]);
  return url
    // eslint-disable-next-line @next/next/no-img-element -- a local blob
    ? <img src={url} alt="A photo sent with a task" className="aspect-[4/3] w-full bg-sunk object-contain" />
    : <div className="aspect-[4/3] bg-sunk" />;
}
