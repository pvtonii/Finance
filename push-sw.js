/* Finance — notifications only.
   No fetch handler and no cache on purpose: the app always loads fresh from the network.
   Registered by the Push object in index.html when notifications are turned on. */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let m = {};
  try { m = event.data.json(); } catch (e) {}
  event.waitUntil(self.registration.showNotification(m.title || 'Finance', {
    body: m.body || '',
    tag: m.tag,
    icon: 'icons/icon-192.png?v=4',
    data: { page: m.page || 'dashboard' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const page = event.notification.data?.page || 'dashboard';
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (open.length) {
      open[0].postMessage({ type: 'open-page', page });
      return open[0].focus();
    }
    return self.clients.openWindow('./index.html?open=' + page);
  })());
});
