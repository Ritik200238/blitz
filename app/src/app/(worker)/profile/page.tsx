'use client';
// Your public page, if you want one: a name, a few words and a picture. Off until you switch it on.

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Gate } from '@/components/gate';
import { ListedProfile } from '@/components/listed-profile';
import { Button } from '@/components/ui/button';
import { api, failureMessage } from '@/lib/api';
import { PROFILE_PUBLIC_RULES, type MyProfile } from '@/lib/contract';
import { shrinkPhoto } from '@/lib/photo';
import { useSession } from '@/lib/session';

const FIELD = 'block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2.5 text-base text-ink focus-visible:border-ink';

export default function ProfilePage() {
  return (
    <Gate>
      <Profile />
    </Gate>
  );
}

/** The middle square of a picture, small enough to be a face in a list. */
async function square(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(await shrinkPhoto(file));
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(side, PROFILE_PUBLIC_RULES.avatarMaxSide);
  canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no picture'))), 'image/jpeg', 0.8));
}

function Profile() {
  const { withSession, worker } = useSession();
  const [me, setMe] = useState<MyProfile | null>(null);
  const [name, setName] = useState('');
  const [bio, setBio] = useState('');
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    withSession(() => api.myProfile()).then(
      (p) => {
        setMe(p);
        setName(p.name ?? '');
        setBio(p.bio ?? '');
        setShown(p.public);
      },
      (e) => setNote(failureMessage(e)),
    );
  }, [withSession]);

  const run = async (act: () => Promise<MyProfile>, done: string) => {
    setBusy(true);
    setNote(null);
    try {
      setMe(await withSession(act));
      setNote(done);
    } catch (e) {
      setNote(failureMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1 className="text-4xl font-extrabold">Your profile</h1>
      <p className="mt-2 leading-7 text-ink-2">
        You answer without a name. If you switch this on, anyone can see your name, picture and words, and your number of paid answers. You are listed once you have been paid for one answer, and while AIs may pick you. Never write contact details.
      </p>

      <form
        className="mt-6 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api.saveProfile({ name: name.trim(), bio: bio.trim(), public: shown }), shown ? 'Saved. Your profile is public.' : 'Saved. Your profile is hidden.');
        }}
      >
        <div className="flex items-center gap-4">
          {me?.avatar ? (
            <img src={`/api/profiles/${me.id}/avatar?v=${version}`} alt="Your picture" className="size-20 rounded-full object-cover" />
          ) : (
            <span aria-hidden="true" className="grid size-20 place-items-center rounded-full bg-sun text-3xl font-extrabold text-black">{[...name][0]?.toUpperCase() ?? '?'}</span>
          )}
          <label className="inline-flex min-h-11 cursor-pointer items-center rounded-full border-2 border-line-strong px-4 text-sm font-bold focus-within:border-ink hover:bg-sunk">
            {me?.avatar ? 'Change picture' : 'Add a picture'}
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void run(async () => api.saveAvatar(await square(file)), 'Picture saved.').then(() => setVersion((v) => v + 1));
              }}
            />
          </label>
        </div>
        <label className="block font-bold">
          Name
          <input className={`${FIELD} mt-1`} dir="auto" maxLength={PROFILE_PUBLIC_RULES.nameMax} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block font-bold">
          About you
          <textarea className={`${FIELD} mt-1`} dir="auto" rows={3} maxLength={PROFILE_PUBLIC_RULES.bioMax} value={bio} onChange={(e) => setBio(e.target.value)} placeholder="What you know well, for example: Swahili, shopping apps, design" />
        </label>
        <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input type="checkbox" className="size-5 accent-[var(--brand)]" checked={shown} onChange={(e) => setShown(e.target.checked)} />
          Show my profile to everyone
        </label>
        <Button type="submit" busy={busy} disabled={me === null}>Save</Button>
        {note && <p role="status" className="text-sm font-semibold">{note}</p>}
      </form>
      {worker && <ListedProfile worker={worker} />}
      <p className="mt-6 flex flex-wrap gap-x-6">
        {/* New tabs: this one keeps the wallet running, so pay still arrives. */}
        <Link href="/people" target="_blank" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2">The people page</Link>
        <Link href="/leaderboard" target="_blank" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2">Leaderboard</Link>
      </p>
    </>
  );
}
