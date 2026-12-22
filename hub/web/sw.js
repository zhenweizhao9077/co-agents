/* Co_Agents PWA Service Worker — Zero-IM Lock-Screen Web Push Notifications */
'use strict';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', event => {
  let payload = {
    title: 'Co_Agents War Room',
    body: 'An agent needs your attention.',
    tag: 'co-agents-push',
    url: '/'
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.tag || 'co-agents-push',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      requireInteraction: Boolean(payload.requireInteraction),
      data: {
        url: payload.url || '/',
        threadId: payload.threadId || '',
        interactionId: payload.interactionId || ''
      }
    })
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windowClients => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.postMessage({
            type: 'coagents_push_click',
            data: event.notification.data || {}
          });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return null;
    })
  );
});
