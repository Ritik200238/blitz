'use client';
// Dev page for the worker's wallet. Not linked from the app; used by the tests in app/tests/wallet.
//
//   /dev/wallet                      config comes from GET /api/config (our server)
//   /dev/wallet?hub=<id>&ws=<addr>   config from the address bar; add &wt=<ws://...> for the safety watcher
//   /dev/wallet?nohub=1              start the wallet alone, with no server to connect to
//   add &manual=1 to not start by itself (tests then call window.__blitzWallet.start(...))
//
// Tests reach the wallet through window.__blitzWallet and read facts from window.__blitzWalletDebug().

import { useEffect, useState } from 'react';
import type { ConfigRes } from '@/lib/contract';
import { SHANNONS_PER_CKB } from '@/lib/contract';
import { useWallet, WalletProvider } from '@/wallet/react';
import type { BlitzWallet, WalletConfig } from '@/wallet/types';
import { getWalletDebug, type WalletDebug } from '@/wallet/wallet';

declare global {
  interface Window {
    __blitzWallet?: BlitzWallet;
    __blitzWalletDebug?: () => WalletDebug | null;
    __blitzWalletConfig?: WalletConfig | null;
    __blitzWalletConfigError?: string;
  }
}

async function readConfig(): Promise<{ config: WalletConfig; from: string }> {
  const q = new URLSearchParams(window.location.search);
  if (q.get('nohub') === '1') return { config: { hubPubkey: '', hubWsAddr: '', watchDoorUrl: q.get('wt') }, from: 'address bar (no server)' };
  const hub = q.get('hub');
  const ws = q.get('ws');
  if (hub && ws) return { config: { hubPubkey: hub, hubWsAddr: ws, watchDoorUrl: q.get('wt') }, from: 'address bar' };
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`/api/config answered ${res.status}`);
  const body = (await res.json()) as ConfigRes;
  return { config: { hubPubkey: body.hubPubkey, hubWsAddr: body.hubWsAddr, watchDoorUrl: body.watchDoorUrl }, from: '/api/config' };
}

const ckb = (shannons: number) => (shannons / SHANNONS_PER_CKB).toFixed(4);

function DevWallet() {
  const { wallet, state } = useWallet();
  const [config, setConfig] = useState<WalletConfig | null>(null);
  const [configFrom, setConfigFrom] = useState('');
  const [configError, setConfigError] = useState('');
  const [isolated, setIsolated] = useState<boolean | null>(null);
  const [debug, setDebug] = useState<WalletDebug | null>(null);

  useEffect(() => {
    window.__blitzWallet = wallet;
    window.__blitzWalletDebug = () => getWalletDebug(wallet);
    setIsolated(window.crossOriginIsolated);
    let cancelled = false;
    const manual = new URLSearchParams(window.location.search).get('manual') === '1';
    readConfig()
      .then(({ config: found, from }) => {
        if (cancelled) return;
        window.__blitzWalletConfig = found;
        setConfig(found);
        setConfigFrom(from);
        // The wallet reports its own problems through its state, so nothing to do with a failure here.
        if (!manual) wallet.start(found).catch(() => undefined);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const text = error instanceof Error ? error.message : String(error);
        window.__blitzWalletConfigError = text;
        setConfigError(text);
      });
    const timer = setInterval(() => setDebug(getWalletDebug(wallet)), 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [wallet]);

  const row = (label: string, value: string, id: string) => (
    <tr>
      <th style={{ textAlign: 'left', padding: '4px 16px 4px 0', verticalAlign: 'top', whiteSpace: 'nowrap' }}>{label}</th>
      <td id={id} style={{ padding: '4px 0', wordBreak: 'break-all', fontFamily: 'monospace' }}>
        {value}
      </td>
    </tr>
  );

  return (
    <main style={{ maxWidth: 820, margin: '32px auto', padding: '0 16px', fontFamily: 'system-ui, sans-serif', lineHeight: 1.5 }}>
      <h1 style={{ fontSize: 22 }}>Wallet (dev page)</h1>
      <p>Practice money only. This page is for testing the wallet.</p>

      <h2 style={{ fontSize: 16, marginTop: 24 }}>Wallet</h2>
      <table>
        <tbody>
          {row('Page is isolated', isolated === null ? '...' : String(isolated), 'w-isolated')}
          {row('Status', state.status, 'w-status')}
          {row('Problem', state.error ?? '-', 'w-error')}
          {row('Start time', state.startMs === null ? '-' : `${state.startMs} ms`, 'w-start-ms')}
          {row('Wallet id', state.info?.pubkey ?? '-', 'w-pubkey')}
          {row('Address', state.info?.address ?? '-', 'w-address')}
          {row('New wallet', state.info ? String(state.info.fresh) : '-', 'w-fresh')}
        </tbody>
      </table>

      <h2 style={{ fontSize: 16, marginTop: 24 }}>Our server</h2>
      <table>
        <tbody>
          {row('Settings from', configError ? `not found (${configError})` : configFrom || '...', 'w-config-from')}
          {row('Server wallet id', config?.hubPubkey || '-', 'w-hub')}
          {row('Server address', config?.hubWsAddr || '-', 'w-hub-addr')}
          {row('Safety watcher', config?.watchDoorUrl ?? 'not set', 'w-watcher')}
          {row('Connected', String(state.hubConnected), 'w-connected')}
        </tbody>
      </table>

      <h2 style={{ fontSize: 16, marginTop: 24 }}>Pay line</h2>
      <table>
        <tbody>
          {row('State', state.payLine.state, 'w-line-state')}
          {row('Mine', `${ckb(state.payLine.local)} CKB`, 'w-line-local')}
          {row("Server's", `${ckb(state.payLine.remote)} CKB`, 'w-line-remote')}
          {row('On-chain id', state.payLine.outpoint ?? '-', 'w-line-outpoint')}
        </tbody>
      </table>

      <p style={{ marginTop: 24, display: 'flex', gap: 8 }}>
        <button id="w-start" type="button" disabled={!config} onClick={() => config && wallet.start(config).catch(() => undefined)}>
          Start
        </button>
        <button id="w-stop" type="button" onClick={() => void wallet.stop()}>
          Stop
        </button>
        <button id="w-cash-out" type="button" disabled={state.payLine.state !== 'ready'} onClick={() => wallet.cashOut().catch(() => undefined)}>
          Cash out
        </button>
      </p>

      <h2 style={{ fontSize: 16, marginTop: 24 }}>Facts for tests</h2>
      <pre id="w-debug" style={{ fontSize: 12, background: '#f4f4f4', color: '#111', padding: 12, overflowX: 'auto' }}>
        {debug ? JSON.stringify(debug, null, 2) : '-'}
      </pre>
    </main>
  );
}

export default function Page() {
  return (
    <WalletProvider>
      <DevWallet />
    </WalletProvider>
  );
}
