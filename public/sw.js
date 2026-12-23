// Offline shell for the installed game. Pages come from the network first (so every deploy shows up at once)
// and fall back to the last copy when offline. The API, video and music are never cached.
const CACHE = 'empire-v3';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png?v=3', '/logo.svg'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})); });
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || /\.(mp4|m4a|mp3)$/.test(url.pathname)) return;
  const net = fetch(req).then(res => {
    if (res.ok && (req.mode === 'navigate' || /\.(png|svg|webmanifest|html)$/.test(url.pathname))) {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req.mode === 'navigate' && url.pathname === '/' ? '/' : req, copy));
    }
    return res;
  });
  const old = async () => (await caches.match(req, { ignoreSearch: req.mode === 'navigate' })) || (req.mode === 'navigate' ? caches.match('/') : null);
  if (req.mode !== 'navigate' || url.pathname !== '/') { e.respondWith(net.catch(async () => (await old()) || Response.error())); return; }
  e.waitUntil(net.catch(() => {}));
  e.respondWith(new Promise(done => {
    let over = false;
    const slow = setTimeout(async () => { const c = await old(); if (c && !over) { over = true; done(c); } }, 4000);
    net.then(r => { if (!over) { over = true; clearTimeout(slow); done(r); } },
      async () => { if (over) return; over = true; clearTimeout(slow); done((await old()) || Response.error()); });
  }));
});

// Push: the server sends an empty push; ask it what to show, then show it.
self.addEventListener('push', e => e.waitUntil((async () => {
  let m = { title: '👑', body: '', url: '/', tag: 'empire' };
  try {
    const sub = await self.registration.pushManager.getSubscription();
    const r = await fetch('/api/push/msg?ep=' + encodeURIComponent(sub ? sub.endpoint : ''), { cache: 'no-store' });
    m = Object.assign(m, await r.json());
  } catch (err) { /* show the default */ }
  await self.registration.showNotification(m.title, { body: m.body, icon: '/icon-192.png?v=3', badge: '/badge-96.png', tag: m.tag, data: { url: m.url || '/' }, dir: 'auto' });
})()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const u = new URL(url, location.origin), sp = u.searchParams, go = sp.get('go'), pn = sp.get('pn');
    // the owner's alerts open the control panel, not the game
    if (u.pathname !== '/') {
      for (const c of all) if (new URL(c.url).pathname === u.pathname && 'focus' in c) { if ('navigate' in c) await c.navigate(u.href).catch(() => {}); return c.focus(); }
      return clients.openWindow(u.href);
    }
    for (const c of all) if (new URL(c.url).origin === location.origin && 'focus' in c) { if (go || pn) c.postMessage({ go, pn }); return c.focus(); }
    return clients.openWindow(url);
  })());
});
