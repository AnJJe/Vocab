/* Service worker: приложение работает без сети.
 *
 * Стратегия:
 *  - оболочка (html, css, js, иконки) — из кэша. Кэш свой у каждой версии (CACHE = 'vocab-' + VERSION) и целиком
 *    наполняется при установке нового воркера, поэтому файлы разных версий не смешиваются, а запуск не ждёт сеть даже
 *    на плохой связи (модули js грузятся цепочкой, и раньше каждое звено могло ждать по 4 секунды).
 *    Новый код приходит только с новым воркером, то есть с новой VERSION: правка кода без подъёма версии до телефона не дойдёт;
 *  - данные (data/*.json) и явные запросы приложения с cache: 'no-cache' (проверка версии) — сначала сеть с таймаутом,
 *    при неудаче копия из кэша. Поэтому новые карточки подхватываются при первом открытии с интернетом;
 *  - запросы с параметром probe (проверка обновлений) идут мимо воркера и кэша.
 * Ответ сети, пришедший позже таймаута, всё равно сохраняется в кэш.
 *
 * ВЕРСИЯ вида MAJOR.DICT.PATCH: первая цифра — крупное обновление функционала, вторая — обновление словаря
 * (поднимает tools/add_cards.py), третья — мелкие правки кода. Менять VERSION и js/version.js всегда вместе.
 */
const VERSION = '3.0.4';
const CACHE = 'vocab-' + VERSION;
const SHELL = [
  './', 'index.html', 'manifest.webmanifest',
  'css/app.css', 'css/ui2.css',
  'js/version.js', 'js/util.js', 'js/schema.js', 'js/merge.js', 'js/store.js', 'js/srs.js', 'js/sync.js', 'js/ui2.js', 'js/app.js',
  'data/deck.json', 'data/meta.json',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png'
];
const NETWORK_TIMEOUT_MS = 4000;
const DATA_RE = /\/data\/[^/]+\.json$/;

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

const fromCache = async (req) => (await caches.open(CACHE)).match(req, { ignoreSearch: true });
async function shellFallback(req) {
  if (req.mode !== 'navigate') return null;
  const cache = await caches.open(CACHE);
  return (await cache.match('index.html')) || (await cache.match('./')) || null;
}
const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.searchParams.has('probe')) return;          // проверка обновлений: только сеть

  const networkFirst = DATA_RE.test(url.pathname) || req.cache === 'no-cache' || req.cache === 'reload' || req.cache === 'no-store';
  if (networkFirst) {
    const net = fromNetwork(event, req);
    event.respondWith((async () => {
      try { return await Promise.race([net, timeout(NETWORK_TIMEOUT_MS)]); }
      catch (err) {
        const hit = (await fromCache(req)) || (await shellFallback(req));
        return hit || net;                             // копии нет: продолжаем ждать сеть
      }
    })());
    return;
  }
  event.respondWith((async () => {
    const hit = await fromCache(req);
    if (hit) return hit;
    try { return await fromNetwork(event, req); }
    catch (err) { const shell = await shellFallback(req); if (shell) return shell; throw err; }
  })());
});

/** Запрос в сеть; удачный ответ кладётся в кэш, даже если страница его уже не дождалась (таймаут). */
function fromNetwork(event, req) {
  const net = fetch(req, { cache: 'no-cache' });
  event.waitUntil(net.then(async (res) => {
    if (res && res.ok) await (await caches.open(CACHE)).put(req, res.clone());
  }).catch(() => {}));
  return net;
}
