// Service worker do app de vendas: guarda os arquivos do app para ele abrir sem internet.
// As chamadas para /api/ nunca passam pelo cache.
const CACHE = 'gelobb-vendas-v1';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/logo-gelo-bb.png', '/manifest.webmanifest'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Rede primeiro (para sempre pegar a versão nova); sem internet, usa a cópia guardada.
  event.respondWith(
    fetch(request)
      .then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request.mode === 'navigate' ? '/index.html' : request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request.mode === 'navigate' ? '/index.html' : request, { ignoreSearch: true })
        .then(cached => cached || caches.match('/index.html')))
  );
});
