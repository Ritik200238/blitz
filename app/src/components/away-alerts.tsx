'use client';
// "Tell me about new tasks", one switch: a notification while this page is in another tab (useNewTaskAlerts) and,
// where the browser can, one when it is closed (our server, engine flows/alerts.ts). Telegram is a second way.
// Pay still arrives only while the page is open, so an alert is an invitation to come back.

import { useCallback, useEffect, useState } from 'react';
import { api, failureMessage } from '@/lib/api';
import type { AlertsRes } from '@/lib/contract';
import { useSession } from '@/lib/session';
import type { useNewTaskAlerts } from './task-filters';
import { Button } from './ui/button';

const canPush = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export function AwayAlerts({ tab }: { tab: ReturnType<typeof useNewTaskAlerts> }) {
  const { withSession } = useSession();
  const [alerts, setAlerts] = useState<AlertsRes | null>(null);
  /** This browser's own subscription address, when it has one. */
  const [mine, setMine] = useState<string | null>(null);
  const [telegramUrl, setTelegramUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(() => {
    withSession(() => api.alerts()).then(setAlerts, () => undefined);
  }, [withSession]);
  useEffect(() => {
    load();
    if (!canPush()) return;
    navigator.serviceWorker
      .getRegistration('/')
      .then((r) => r?.pushManager.getSubscription())
      .then((s) => setMine(s?.endpoint ?? null), () => undefined);
  }, [load]);
  // Coming back from Telegram: the chat may be linked now.
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [load]);

  const act = async (job: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await job();
    } catch (e) {
      setProblem(failureMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const turnOn = () =>
    act(async () => {
      if (!alerts) return;
      if ((await Notification.requestPermission()) !== 'granted') {
        setProblem('Notifications are blocked for this site. Allow them in the browser settings, then try again.');
        return;
      }
      if (!tab.on) await tab.toggle();
      if (!canPush()) return;
      await navigator.serviceWorker.register('/sw.js');
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: alerts.pushKey });
      const json = sub.toJSON();
      setAlerts(await withSession(() => api.subscribePush(json)));
      setMine(sub.endpoint);
    });

  const turnOff = () =>
    act(async () => {
      if (tab.on) await tab.toggle();
      if (!canPush()) return;
      const registration = await navigator.serviceWorker.getRegistration('/');
      const sub = await registration?.pushManager.getSubscription();
      if (sub) {
        setAlerts(await withSession(() => api.unsubscribePush(sub.endpoint)));
        await sub.unsubscribe();
      }
      setMine(null);
    });

  const telegram = () =>
    act(async () => {
      const { url } = await withSession(() => api.linkTelegram());
      setTelegramUrl(url);
    });

  if (!alerts) return null;
  const on = tab.on || mine !== null;
  return (
    <section aria-labelledby="away-title" className="mt-6 rounded-card border border-line bg-card p-4">
      <h2 id="away-title" className="font-extrabold">
        New tasks
      </h2>
      <p className="mt-1 text-sm leading-6 text-ink-2">
        We can tell you when a task is waiting, even with this page closed. Open it to answer and be paid.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {tab.supported ? (
          <Button size="md" variant={on ? 'quiet' : 'secondary'} busy={busy} disabled={tab.denied && !on} onClick={() => void (on ? turnOff() : turnOn())}>
            {on ? 'Stop new-task alerts' : 'Tell me about new tasks'}
          </Button>
        ) : (
          <p className="text-sm text-ink-2">This browser cannot show notifications. On an iPhone, add Blitz to the home screen first.</p>
        )}
        {alerts.telegram.available &&
          (alerts.telegram.linked ? (
            <Button size="md" variant="quiet" busy={busy} onClick={() => void act(async () => setAlerts(await withSession(() => api.unlinkTelegram())))}>
              Stop Telegram messages
            </Button>
          ) : telegramUrl ? (
            <a className="hit font-semibold underline underline-offset-2" href={telegramUrl} target="_blank" rel="noreferrer">
              Open Telegram and press Start
            </a>
          ) : (
            <Button size="md" variant="secondary" busy={busy} onClick={() => void telegram()}>
              Telegram
            </Button>
          ))}
      </div>
      {tab.denied && !on && <p className="mt-2 text-sm text-ink-2">Alerts are blocked for this site in your browser settings.</p>}
      {problem && (
        <p role="alert" className="mt-2 text-sm text-bad">
          {problem}
        </p>
      )}
    </section>
  );
}
