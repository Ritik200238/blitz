// Runs before every /api call is passed through to the engine (next.config.mjs rewrites).
// Its one job: tell the engine who is calling, in a way the caller cannot fake, so the engine's limits on
// wrong passwords and wrong judge codes count per person. X-Forwarded-For is no good for that: Next passes
// on whatever the caller wrote there. So any copy of our own headers the caller sent is thrown away, the
// address is set here, and the shared ENGINE_PROXY_SECRET proves to the engine that it came from us
// (engine/src/session.ts, clientIp).
import { NextResponse, type NextRequest } from 'next/server';

const CLIENT_IP_HEADER = 'x-blitz-client-ip';
const PROXY_SECRET_HEADER = 'x-blitz-proxy-secret';

/**
 * On Vercel the platform sets x-real-ip itself from the connection, overwriting anything the caller sent. On our
 * own server (ops/deploy/one-box.sh) Nginx does the same (proxy_set_header X-Real-IP $remote_addr), and the
 * firewall lets nobody reach this site except through Nginx: BLITZ_TRUST_REAL_IP=1 says so.
 * Locally there is no trustworthy address in a proxy, and the only caller is the person at this machine.
 */
function callerAddress(request: NextRequest): string {
  if (process.env.VERCEL || process.env.BLITZ_TRUST_REAL_IP === '1') return request.headers.get('x-real-ip')?.trim() || 'unknown';
  return 'local';
}

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER);
  headers.delete(PROXY_SECRET_HEADER);
  const secret = process.env.ENGINE_PROXY_SECRET;
  if (secret) {
    headers.set(CLIENT_IP_HEADER, callerAddress(request));
    headers.set(PROXY_SECRET_HEADER, secret);
  }
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: '/api/:path*' };
