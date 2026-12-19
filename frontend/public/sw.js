/* Push-only service worker for The Classroom. No caching/fetch interception. */

const DEFAULT_ICON = '/icons/icon-192x192.png';
const DEFAULT_BADGE = '/icons/icon-96x96.png';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

const absoluteUrl = (path, fallback = '/') => {
  try {
    return new URL(path || fallback, self.location.origin).href;
  } catch {
    return new URL(fallback, self.location.origin).href;
  }
};

const parsePush = (event) => {
  try {
    return event.data ? event.data.json() : {};
  } catch {
    try {
      return { body: event.data ? event.data.text() : '' };
    } catch {
      return {};
    }
  }
};

self.addEventListener('push', (event) => {
  const data = parsePush(event);
  const title = data.title || 'The Classroom';
  const body = data.body || '';
  const url = data.url || '/';
  const kind = data.kind || 'general';
  const notificationId = data.notificationId ? String(data.notificationId) : '';
  const tag = data.tag || (notificationId ? `notif-${notificationId}` : undefined);

  const options = {
    body,
    icon: absoluteUrl(data.icon || DEFAULT_ICON),
    badge: absoluteUrl(data.badge || DEFAULT_BADGE),
    data: { url, kind, notificationId },
    vibrate: [160, 80, 160],
    timestamp: Date.now(),
  };
  if (tag) {
    options.tag = tag;
    options.renotify = true;
  }

  event.waitUntil(
    (async () => {
      // Notify any open portal tabs first so the in-app banner appears instantly.
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windowClients) {
        try {
          client.postMessage({
            type: 'PUSH_NOTIFICATION',
            notification: {
              title,
              body,
              url,
              kind,
              notificationId,
              tag: tag || '',
              createdAt: new Date().toISOString(),
            },
          });
        } catch {
          // Ignore tabs that cannot receive messages.
        }
      }

      await self.registration.showNotification(title, options);
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const clickData = event.notification.data || {};
  const targetPath = clickData.url || '/';
  const targetUrl = absoluteUrl(targetPath, '/');
  const notificationId = clickData.notificationId
    ? String(clickData.notificationId)
    : '';

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of windowClients) {
        let clientUrl;
        try {
          clientUrl = new URL(client.url);
        } catch {
          continue;
        }
        if (clientUrl.origin !== self.location.origin) continue;

        if ('focus' in client) {
          await client.focus();
        }
        try {
          client.postMessage({
            type: 'NOTIFICATION_CLICK',
            notificationId,
            url: targetUrl,
          });
        } catch {
          // Ignore clients that cannot receive messages.
        }
        if (clientUrl.href !== targetUrl && 'navigate' in client) {
          try {
            await client.navigate(targetUrl);
          } catch {
            // Ignore navigation failures on uncontrolled clients.
          }
        }
        return;
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});

// When the browser rotates the push subscription, ask open tabs to re-save it.
// Next app open repairs it automatically even if no tab was open.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windowClients) {
        try {
          client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGE' });
        } catch {
          // Ignore clients that cannot receive messages.
        }
      }
    })()
  );
});
