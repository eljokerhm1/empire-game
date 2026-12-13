// Offline shell for the installed game. Pages come from the network first (so every deploy shows up at once)
// and fall back to the last copy when offline. The API, video and music are never cached.
const CACHE = 'empire-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})); });
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || /\.(mp4|m4a)$/.test(url.pathname)) return;
  e.respondWith(fetch(req).then(res => {
    if (res.ok && (req.mode === 'navigate' || /\.(png|webmanifest|html)$/.test(url.pathname))) {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req.mode === 'navigate' && url.pathname === '/' ? '/' : req, copy));
    }
    return res;
  }).catch(async () => (await caches.match(req, { ignoreSearch: req.mode === 'navigate' })) || (req.mode === 'navigate' ? caches.match('/') : Response.error())));
});
