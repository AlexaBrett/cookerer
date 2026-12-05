// Minimal service worker to enable Android PWA install & Web Share Target without caching API/SSE responses.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
  // Pass all requests directly to the network so live SQLite data and SSE streams are never stale.
});
