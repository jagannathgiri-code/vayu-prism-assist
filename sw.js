// VaYu Prism Assist offline support - (c) 2026 VaYu Trade
// Keeps the app and the AI runtime available with no internet.
// The AI model itself is kept by the LiteRT-LM model cache, not here.

const VERSION = 'vpa-1.02';
const RUNTIME = 'vpa-runtime-litert-0.21.0';
const SHELL = [
  './',
  './index.html',
  './app.css',
  './app.js',
  './search.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './vendor/litert-lm.js',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('vpa-') && name !== VERSION && name !== RUNTIME) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // model downloads etc. pass straight through
  if (req.headers.has('range')) return;

  // The knowledge base on the link: newest first, saved copy when offline.
  if (url.pathname.endsWith('/kb/kb.json')) {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      try {
        const res = await fetch(req, { cache: 'no-cache' });
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        return (await cache.match(req, { ignoreSearch: true })) || new Response('', { status: 404 });
      }
    })());
    return;
  }

  // AI runtime files (large, versioned): cache first, store on first use.
  if (url.pathname.includes('/vendor/wasm/')) {
    event.respondWith((async () => {
      const cache = await caches.open(RUNTIME);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }

  // App files: serve the saved copy at once, refresh it in the background.
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req, { ignoreSearch: true }) ||
      (req.mode === 'navigate' ? await cache.match('./index.html') : undefined);
    const refresh = fetch(req).then(res => {
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    }).catch(() => undefined);
    if (hit) { event.waitUntil(refresh); return hit; }
    const res = await refresh;
    return res || new Response('Offline and not saved yet. Open the app once while online.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  })());
});
