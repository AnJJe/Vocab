/* Service worker: приложение работает без сети.
 *
 * Стратегия: сначала сеть (с таймаутом), при неудаче — копия из кэша. Поэтому после деплоя
 * новые файлы и новые карточки (data/deck.json) подхватываются при первом открытии с интернетом,
 * а без интернета приложение открывается из кэша.
 *
 * ВЕРСИЯ вида MAJOR.DICT.PATCH: первая цифра — крупное обновление функционала, вторая — обновление словаря
 * (поднимает tools/add_cards.py), третья — мелкие правки кода. Менять VERSION и js/version.js всегда вместе.
 */
const VERSION = '3.0.2';
const CACHE = 'vocab-' + VERSION;
const SHELL = [
  './', 'index.html', 'manifest.webmanifest',
  'css/app.css', 'css/ui2.css',
  'js/version.js', 'js/util.js', 'js/schema.js', 'js/merge.js', 'js/store.js', 'js/srs.js', 'js/sync.js', 'js/ui2.js', 'js/app.js',
  'data/deck.json', 'data/meta.json',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png'
];
const NETWORK_TIMEOUT_MS = 4000;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('vocab-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function fetchWithTimeout(request) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS);
    fetch(request, { cache: 'no-cache' }).then(
      (res) => { clearTimeout(timer); resolve(res); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetchWithTimeout(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const shell = (await cache.match('index.html')) || (await cache.match('./'));
        if (shell) return shell;
      }
      throw err;
    }
  })());
});
