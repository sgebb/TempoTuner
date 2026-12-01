const CACHE_NAME = 'tempotuner-v4';
const ASSETS = ['/', '/index.html', '/favicon.svg', '/icon-tile.svg', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok && new URL(event.request.url).origin === self.location.origin) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((match) => match || caches.match('/')))
  );
});

// ---------- daily push (see src/lib/push.ts, api/src/functions/pushDaily.ts) ----------

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // non-JSON payload — fall back to defaults
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'TempoTuner', {
      body: data.body || "Today's song is live.",
      // icon = the full-colour picture; badge = the small status-bar mark,
      // which Android draws as a white silhouette (so it's white-on-transparent)
      icon: '/notify-icon-192.png',
      badge: '/notify-badge-96.png',
      // one tag: yesterday's unread ping is replaced, never piled up
      tag: 'tempotuner-daily',
      data: { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const win of wins) {
        if ('focus' in win) return win.focus();
      }
      return self.clients.openWindow(url);
    })
  );
});
