// Digress's service worker: keeps the app fast and usable without a connection, for reviewing flashcards.
//  - When served by server/server.mjs, BUILD and APP_ASSETS are injected at request time from the hashes
//    of web/ files. Each new BUILD atomically precaches all app files into digress-app-<BUILD> before
//    activating, so normal loads serve HTML/CSS/JS from cache in ~1 ms with zero mixed-version files.
//  - Libraries and fonts (this server's lib/ copies, or the CDNs'): versioned URLs that never change, so cache first.
//  - GET /api/files/<id> (pasted screenshots, snips kept with cards): ids are never reused, so cache first.
//  - Everything else under /api/ (conversations, chat, cards) always goes to the server; the page keeps
//    its own offline copy of your cards and sends changes once the server is back.
// Only runs on https or localhost (a browser rule), e.g. Tailscale Serve or 127.0.0.1.
const BUILD = 'dev';
const APP_ASSETS = [];
const APP_CACHE = 'digress-app-' + BUILD;
const STATIC_CACHE = 'digress-static-v4';
const LIBS = /^https:\/\/(cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)\//;

self.addEventListener('install', (e) => {
  if (!APP_ASSETS.length) { self.skipWaiting(); return; }
  e.waitUntil((async () => {
    const c = await caches.open(APP_CACHE);
    const scope = self.registration.scope;
    await Promise.all(APP_ASSETS.map(async (rel) => {
      const url = new URL(rel, scope).href;
      const res = await fetch(new Request(url, { cache: 'reload' }));
      if (!res.ok) throw new Error('precache failed: ' + rel + ' (' + res.status + ')');
      await c.put(url, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) {
    if (k !== APP_CACHE && k !== STATIC_CACHE) await caches.delete(k);
  }
  await self.clients.claim();
})()));

async function cacheFirst(req, cacheName, key) {
  const c = await caches.open(cacheName);
  const k = key || req;
  const hit = await c.match(k);
  if (hit) return hit;
  const res = await fetch(req);   // offline and not kept: an error; a font's stylesheet then falls back to system fonts
  if (res.ok || res.type === 'opaque') c.put(k, res.clone());
  return res;
}

const MAX_SW_FILE_BYTES = 5 * 1024 * 1024;   // only small images live in SW cache; PDFs live in capped IndexedDB

async function cacheFirstImage(req, cacheName) {
  const c = await caches.open(cacheName);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const len = Number(res.headers.get('content-length') || 0);
    if (ct.startsWith('image/') && (!len || len <= MAX_SW_FILE_BYTES)) {
      c.put(req, res.clone());
    }
  }
  return res;
}

async function networkFirst(req, cacheName, key) {
  const c = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) c.put(key, res.clone());
    return res;
  } catch (e) {
    return (await c.match(key)) || Response.error();
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (LIBS.test(req.url)) return e.respondWith(cacheFirst(req, STATIC_CACHE));
  if (url.origin !== self.location.origin) return;
  // the app's own page only: the widgets' sandboxed frame is a navigation too, and keeping it under the page's key
  // replaced the app's offline copy with that frame
  if (req.mode === 'navigate' && /\/widget-frame\.html$/.test(url.pathname)) return;
  const appStrategy = BUILD !== 'dev' ? cacheFirst : networkFirst;
  if (req.mode === 'navigate') return e.respondWith(appStrategy(req, APP_CACHE, new URL('./', self.registration.scope).href));
  if (/\/(prompts|threads)\.js$|\/js\/[^/]+\.js$|\/styles\.css$/.test(url.pathname)) return e.respondWith(appStrategy(req, APP_CACHE, url.origin + url.pathname));
  if (/\/api\/files\/[a-f0-9]{32}$/.test(url.pathname)) return e.respondWith(cacheFirstImage(req, STATIC_CACHE));
  if (/\/lib\/[^/]+@/.test(url.pathname) || /\/lib\/@[^/]+\/[^/]+@/.test(url.pathname)) return e.respondWith(cacheFirst(req, STATIC_CACHE));
});
