// Shows a "task is waiting" notification when the page is closed (engine flows/alerts.ts), and opens the tasks
// page when it is pressed. It caches nothing and changes no request.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Blitz', {
      body: data.body || 'A task is waiting.',
      icon: '/icon-192.png',
      tag: 'blitz-task',
      renotify: true,
      data: { url: data.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Only ever our own site, whatever the message said.
  const wanted = new URL('/tasks', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
      const here = open.find((c) => new URL(c.url).origin === self.location.origin);
      return here ? here.focus() : self.clients.openWindow(wanted);
    }),
  );
});
