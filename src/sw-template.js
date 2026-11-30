// Offline support. Every file the app needs is stored on first load, then the
// app is served from that store. It only ever fetches its own files.
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `house-budget-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    // Always from the server, never the browser's own short-term copy: a page
    // from the last version next to scripts from this one is a blank screen.
    caches.open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('house-budget-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(request.mode === 'navigate' ? './index.html' : request, { ignoreSearch: true, ignoreVary: true });
      return hit ?? fetch(request);
    }),
  );
});
