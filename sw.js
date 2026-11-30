const VERSION = '6';
const CACHE = 'himori-v' + VERSION;
const FILES = ['./', './index.html', './game.js', './sound.js', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
// 新しい版を確実に取る：ブラウザに残った古いファイルを使わず、毎回サーバーに確かめる
function fresh(req) {
  return req.mode === 'navigate'
    ? fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }))
    : fetch(req, { cache: 'no-cache' });
}
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fresh(e.request).then(r => {
    const copy = r.clone();
    caches.open(CACHE).then(c => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
