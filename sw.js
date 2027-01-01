const PREFIX = 'film-wishlist-' + self.registration.scope + '-';
const CACHE = PREFIX + 'v21';
const ASSETS = ['./', './index.html', './styles.css', './app.js'];
const OPTIONAL = ['./manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(async cache => {
  const request = asset => new Request(asset, { cache: 'reload' });
  await cache.addAll(ASSETS.map(request));
  await Promise.all(OPTIONAL.map(asset => cache.add(request(asset)).catch(() => {})));
  return self.skipWaiting();
})));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(caches.open(CACHE).then(cache => cache.match(request)).then(cached => cached || fetch(request).then(response => {
    if (response.ok) {
      const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(request, copy));
    }
    return response;
  }).catch(async () => {
    if (request.mode === 'navigate') return (await (await caches.open(CACHE)).match('./index.html')) || Response.error();
    return Response.error();
  })));
});
