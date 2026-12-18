// Public receipt page. Rendered on the server so a shared link shows the receipt at once
// (and works without the wallet). If our server cannot be reached while rendering, the page
// still loads and the browser keeps trying.

import { SCREEN_COIN, seconds, usdPerCoin } from '@/lib/format';
import type { Metadata } from 'next';
import { ReceiptView } from '@/components/receipt-view';
import type { ConfigRes, ReceiptRes } from '@/lib/contract';

export const dynamic = 'force-dynamic'; // a receipt changes (paying -> paid), so never cache the page

// Same setting and default as next.config.mjs, which passes the browser's /api calls to the engine.
const ENGINE = (process.env.ENGINE_URL || 'http://127.0.0.1:8460').replace(/\/$/, '');

/** A shared link shows what happened: "Paid in 0.5 s". The picture is opengraph-image.tsx next to this file. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const { data } = await getJson<ReceiptRes>(`/receipts/${encodeURIComponent(id)}`);
  const p = data?.payment;
  const title = p && p.payMs !== null ? `Paid in ${seconds(p.payMs)}` : 'Receipt';
  const description = p?.private
    ? 'A private question, answered by a person and paid over Fiber. Test money.'
    : p
    ? `A person answered "${p.question.slice(0, 120)}" and was paid in about a second, over Fiber. Test money.`
    : 'A real task, paid in about a second. Test money.';
  return { title, description, openGraph: { title: `${title} | Blitz`, description, type: 'article' }, twitter: { card: 'summary_large_image', title, description } };
}

async function getJson<T>(path: string): Promise<{ data: T | null; status: number | null }> {
  try {
    const res = await fetch(`${ENGINE}/api${path}`, { cache: 'no-store', signal: AbortSignal.timeout(4_000) });
    if (!res.ok) return { data: null, status: res.status };
    return { data: (await res.json()) as T, status: res.status };
  } catch {
    return { data: null, status: null };
  }
}

export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [receipt, config] = await Promise.all([
    getJson<ReceiptRes>(`/receipts/${encodeURIComponent(id)}`),
    getJson<ConfigRes>('/config'),
  ]);
  return (
    <ReceiptView
      id={id}
      initial={receipt.data}
      missing={receipt.status === 404}
      rate={usdPerCoin(SCREEN_COIN, config.data)}
    />
  );
}
