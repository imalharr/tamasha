const CACHE_VERSION = 'tamasha-shell-v1';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_VERSION)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

function shouldBypassCache(url) {
  const host = url.hostname.toLowerCase();
  if (
    host.includes('youtube.com') ||
    host.includes('ytimg.com') ||
    host.includes('googlevideo.com')
  ) {
    return true;
  }
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/api' ||
    url.pathname.startsWith('/transitions/') ||
    url.pathname === '/transitions' ||
    url.pathname === '/library.json'
  ) {
    return true;
  }
  return false;
}

function isStaticShellAsset(url) {
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    return true;
  }
  if (url.origin !== self.location.origin) {
    return false;
  }
  const p = url.pathname;
  return (
    p === '/' ||
    p === '/index.html' ||
    p === '/manifest.webmanifest' ||
    p.startsWith('/assets/') ||
    p.endsWith('.js') ||
    p.endsWith('.css') ||
    p.endsWith('.woff2') ||
    p.endsWith('.png') ||
    p.endsWith('.svg')
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (shouldBypassCache(url) || !isStaticShellAsset(url)) {
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
