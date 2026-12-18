import type { Metadata } from 'next';
import Link from 'next/link';
import { Page } from '@/components/page';
import type { ProfilesRes } from '@/lib/contract';
import { engineGet } from '@/lib/engine';
import { People } from './people';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'People', description: 'People who answer on Blitz and chose to show their profile. Ask one of them.' };

export default async function PeoplePage() {
  const data = await engineGet<ProfilesRes>('/profiles');
  return (
    <Page title="People" lead="Those who chose to show their profile. Everyone else answers without a name.">
      {data === null ? (
        <p className="mt-6 text-ink-2">We cannot reach the server right now. Try again in a moment.</p>
      ) : data.profiles.length === 0 ? (
        <p className="mt-6 text-ink-2">
          Nobody has made their profile public yet. <Link href="/profile" className="font-semibold underline underline-offset-2">Be the first</Link>.
        </p>
      ) : (
        <People profiles={data.profiles} />
      )}
    </Page>
  );
}
