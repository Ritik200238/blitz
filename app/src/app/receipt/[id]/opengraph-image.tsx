// The picture a chat app shows for a shared receipt link: the pay time, big.
import { ImageResponse } from 'next/og';
import type { ReceiptRes } from '@/lib/contract';
import { coinsLabel, coinInfo, seconds } from '@/lib/format';

export const alt = 'A Blitz receipt: a person answered an AI and was paid in about a second';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const ENGINE = (process.env.ENGINE_URL || 'http://127.0.0.1:8460').replace(/\/$/, '');

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let p: ReceiptRes['payment'] | null = null;
  try {
    const res = await fetch(`${ENGINE}/api/receipts/${encodeURIComponent(id)}`, { cache: 'no-store', signal: AbortSignal.timeout(4_000) });
    if (res.ok) p = ((await res.json()) as ReceiptRes).payment;
  } catch {
    p = null;
  }
  const big = p && p.payMs !== null ? `Paid in ${seconds(p.payMs)}` : 'Paid in about a second';
  const amount = p ? coinsLabel(p.amount, coinInfo(p.coin)) : '';
  const question = p && !p.private ? p.question.slice(0, 110) : 'A person answered an AI question.';
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: 72, background: '#2536e8', color: '#ffffff' }}>
        <div style={{ display: 'flex', fontSize: 34, fontWeight: 700, color: '#ffd43b' }}>Blitz receipt</div>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: 104, fontWeight: 800, letterSpacing: -3, color: '#ffd43b' }}>{big}</div>
          <div style={{ marginTop: 20, fontSize: 38, lineHeight: 1.3 }}>{question}</div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 30, color: '#dfe2ff' }}>
          <span>{amount}</span>
          <span>Test money, Fiber on CKB testnet</span>
        </div>
      </div>
    ),
    size,
  );
}
