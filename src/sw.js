// Service worker, built into dist/sw.js by the `serviceWorker` plugin of
// vite.config.js, which fills in BUILD with this build's file list. Two jobs:
//
// 1. Cross-origin isolation: GitHub Pages can't send COOP/COEP headers, so they
//    are added to every same-origin response (approach of coi-serviceworker,
//    MIT, Guido Zuidhof and contributors). Needed for SharedArrayBuffer.
// 2. Offline app: the files of this build are cached at install ("core") or
//    right after ("lazy": the 30 MB ONNX Runtime WASM, fetched once the page
//    asks). Everything same-origin is served cache first; a new deploy installs
//    a new worker that waits until the page asks to switch (update banner).
//
// The model (Hugging Face, cross-origin) is not handled here: the separation
// worker keeps it in its own cache (chimere-model-v1), never deleted here.

const BUILD = self.__BUILD__; // { version, core: [...], lazy: [...] }
const PREFIX = 'chimere-app-';
const CACHE = PREFIX + BUILD.version;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(BUILD.core)));
  // The first install activates at once; an update waits for the page.
  if (!self.registration.active) self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'skip') self.skipWaiting();
  else if (msg.type === 'warm') event.waitUntil(warm());
  else if (msg.type === 'status') event.waitUntil(status().then((s) => event.ports[0]?.postMessage(s)));
});

/** Cache the lazy files that are not cached yet. */
async function warm() {
  const cache = await caches.open(CACHE);
  for (const url of BUILD.lazy) {
    if (await cache.match(url)) continue;
    try {
      const res = await fetch(url);
      if (res.ok) await cache.put(url, res);
    } catch {
      // offline: try again at the next visit
    }
  }
}

async function status() {
  const cache = await caches.open(CACHE);
  const all = [...BUILD.core, ...BUILD.lazy];
  let cached = 0;
  for (const url of all) if (await cache.match(url)) cached++;
  return { version: BUILD.version, cached, total: all.length };
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // plain network (CORS)
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  event.respondWith(respond(req, url));
});

async function respond(req, url) {
  const cache = await caches.open(CACHE);
  // Navigations (any hash or query, e.g. ?threads=4) get this build's page.
  const key = req.mode === 'navigate' ? new URL('./index.html', self.registration.scope).href : url.href.split('#')[0];
  let res = await cache.match(key, { ignoreSearch: req.mode === 'navigate' });
  if (!res) {
    res = await fetch(req);
    // Hashed build files never change: keep any that was missed.
    if (res.ok && url.pathname.includes('/assets/')) await cache.put(key, res.clone());
  }
  return isolate(res);
}

/** Copy of a response with the cross-origin isolation headers. */
function isolate(res) {
  if (res.status === 0) return res; // opaque
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
