/*
 * The web wallet's service worker. It exists so a phone's browser offers to INSTALL the wallet
 * (Chrome shows its install prompt only to a page whose worker handles `fetch`), and for nothing
 * else: it caches nothing, so a deploy is never served stale and no old code keeps signing.
 * Page loads go straight to the network, as without it; every other request never reaches it.
 *
 * Registered by src/lib/installable.ts, on the web build only. Plain JS in public/ on purpose:
 * it must sit at the root of the scope it serves (/wallet/ in production), unhashed.
 */
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request));
});
