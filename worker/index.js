/* Сервер синхронизации словаря: Cloudflare Worker + хранилище KV.
 *
 * Развёртывание: см. SYNC.md в корне репозитория (через панель Cloudflare, ничего не устанавливая).
 * Что нужно Worker'у:
 *   — привязка KV с именем SYNC (Workers & Pages → ваш Worker → Bindings → Add binding → KV namespace);
 *   — по желанию: секрет INVITE_CODE (Settings → Variables and Secrets): тогда новую запись можно создать только с этим кодом;
 *   — по желанию: переменная ALLOWED_ORIGIN, например https://ваш-логин.github.io (по умолчанию доступ разрешён с любого сайта,
 *     защищает ключ синхронизации, а не адрес).
 *
 * Как это устроено. Приложение присылает свой прогресс, сервер сливает его с хранящимся (для каждой карточки побеждает
 * то, что изменено позже), записывает результат и возвращает его целиком. Данные одного пользователя лежат в одной записи KV,
 * ключ записи — SHA-256 от «ключа синхронизации». Сам ключ на сервере не хранится.
 * Прогресс сливается так же, как в приложении (js/merge.js): правки в одном месте требуют правки в другом.
 *
 * Лимиты бесплатного тарифа: 10 мс процессорного времени на запрос, 1000 записей KV в сутки. Поэтому запись в KV делается
 * только если данные действительно изменились. */

const PROTO = 1;
const MAX_BODY = 1500000;           // байт в запросе
const MAX_CARDS = 20000;
const MAX_LOG_DAYS = 800;
const TOMB_TTL = 400 * 86400000;
const KEY_RE = /^[A-Za-z0-9_-]{32,64}$/;
const DEV_RE = /^[a-z0-9]{8,32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[0-9a-z]{1,24}$/;

/* ---------- слияние (копия js/merge.js) ---------- */
const upd = (r) => (Array.isArray(r) ? (r[7] || r[3] || 0) : 0);
function validRec(r) {
  if (!Array.isArray(r) || r.length < 4 || r.length > 12) return false;
  for (let i = 0; i < r.length; i++) { const x = r[i]; if (typeof x !== 'number' || !(x > -1e16 && x < 1e16)) return false; }
  return true;
}
function mergeInto(a, b) {
  let n = 0;
  const A = a.progress;
  const D = a.del || (a.del = {});
  for (const [id, ts] of Object.entries(b.del || {})) {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > (D[id] || 0)) D[id] = ts;
  }
  for (const [id, r] of Object.entries(b.progress || {})) {
    if (!validRec(r)) continue;
    const cur = A[id];
    if (!cur || upd(r) > upd(cur) || (upd(r) === upd(cur) && r[2] > cur[2])) { A[id] = r; n++; }
  }
  for (const id of Object.keys(D)) {
    const rec = A[id];
    if (!rec) continue;
    if (upd(rec) <= D[id]) { delete A[id]; n++; } else delete D[id];
  }
  return n;
}

/* ---------- вспомогательное ---------- */
function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': (env && env.ALLOWED_ORIGIN) || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Invite',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}
function reply(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors }
  });
}
const fail = (error, status, cors, message) => reply({ ok: false, error, message }, status, cors);

async function sha256hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function bearer(request) {
  const m = /^Bearer\s+(\S+)$/.exec(request.headers.get('Authorization') || '');
  return m && KEY_RE.test(m[1]) ? m[1] : null;
}
const freshState = () => ({ v: PROTO, epoch: 0, progress: {}, del: {}, logs: {}, devs: {} });   // порядок ключей = порядок в записи
const goodLogEntry = (e) => Array.isArray(e) && e.length === 3 && e.every((n) => Number.isInteger(n) && n >= 0 && n < 1000000);

/* ---------- обработчики ---------- */
async function handleSync(request, env, cors) {
  const key = bearer(request);
  if (!key) return fail('auth', 401, cors, 'Нужен ключ синхронизации.');
  const raw = await request.text();
  if (raw.length > MAX_BODY) return fail('big', 413, cors, 'Слишком много данных.');
  let body;
  try { body = JSON.parse(raw); } catch (e) { return fail('bad', 400, cors, 'Не удалось прочитать JSON.'); }
  if (!body || typeof body !== 'object' || body.v !== PROTO || !DEV_RE.test(String(body.dev))) {
    return fail('bad', 400, cors, 'Неподходящий формат запроса.');
  }
  const inProgress = body.progress && typeof body.progress === 'object' ? body.progress : {};
  if (Object.keys(inProgress).length > MAX_CARDS) return fail('big', 413, cors, 'Слишком много карточек.');

  const sk = 's:' + await sha256hex(key);
  const stored = await env.SYNC.get(sk, { cacheTtl: 30 });     // текст: так запись можно сравнить без повторной сериализации
  let S;
  if (stored) S = JSON.parse(stored);
  else {
    if (env.INVITE_CODE && request.headers.get('X-Invite') !== env.INVITE_CODE) {
      return fail('invite', 403, cors, 'Для создания новой записи нужен код приглашения.');
    }
    S = freshState();
  }
  const dev = body.dev;
  let stale = false;

  if (body.reset === true) {
    S = { ...freshState(), epoch: (S.epoch || 0) + 1, devs: S.devs || {} };
  } else if (typeof body.epoch === 'number' && body.epoch < (S.epoch || 0)) {
    stale = true;   // другое устройство сбросило прогресс: данные этого устройства устарели и не принимаются
  }

  if (!stale) {
    const cleanDel = {};
    for (const [id, ts] of Object.entries(body.del && typeof body.del === 'object' ? body.del : {})) {
      if (ID_RE.test(id) && typeof ts === 'number') cleanDel[id] = ts;
    }
    const cleanProg = {};
    for (const [id, r] of Object.entries(inProgress)) if (ID_RE.test(id) && validRec(r)) cleanProg[id] = r;
    mergeInto(S, { progress: cleanProg, del: cleanDel });
    const now = Date.now();
    for (const id of Object.keys(S.del)) if (now - S.del[id] > TOMB_TTL) delete S.del[id];

    const inLog = body.log && typeof body.log === 'object' ? body.log : {};
    const entries = Object.entries(inLog).filter(([d, e]) => DATE_RE.test(d) && goodLogEntry(e));
    if (entries.length) {
      const mine = S.logs[dev] || (S.logs[dev] = {});
      for (const [d, e] of entries) mine[d] = e;
      const days = Object.keys(mine);
      if (days.length > MAX_LOG_DAYS) days.sort().slice(0, days.length - MAX_LOG_DAYS).forEach((d) => delete mine[d]);
    }
  }
  if (Object.keys(S.progress).length > MAX_CARDS) return fail('big', 413, cors, 'Слишком много карточек.');

  const today = new Date().toISOString().slice(0, 10);
  if (S.devs[dev] !== today) S.devs[dev] = today;

  // Сериализуем крупные части один раз: из них собираются и запись для KV, и ответ (экономит процессорное время).
  const epoch = S.epoch || 0;
  const pp = JSON.stringify(S.progress), dd = JSON.stringify(S.del), ll = JSON.stringify(S.logs);
  const after = '{"v":' + PROTO + ',"epoch":' + epoch + ',"progress":' + pp + ',"del":' + dd + ',"logs":' + ll + ',"devs":' + JSON.stringify(S.devs) + '}';
  const changed = after !== stored;
  if (changed) await env.SYNC.put(sk, after);

  return new Response('{"ok":true,"epoch":' + epoch + ',"stale":' + stale + ',"devices":' + Object.keys(S.devs).length +
    ',"changed":' + changed + ',"progress":' + pp + ',"del":' + dd + ',"logs":' + ll + '}', {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors }
  });
}

async function handleForget(request, env, cors) {
  const key = bearer(request);
  if (!key) return fail('auth', 401, cors, 'Нужен ключ синхронизации.');
  await env.SYNC.delete('s:' + await sha256hex(key));
  return reply({ ok: true }, 200, cors);
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
      if ((path === '/' || path === '/v1/ping') && request.method === 'GET') {
        return reply({ ok: true, service: 'vocab-sync', proto: PROTO, invite: !!env.INVITE_CODE, kv: !!env.SYNC }, 200, cors);
      }
      if (!env.SYNC) return fail('kv', 500, cors, 'К Worker не привязано хранилище KV с именем SYNC.');
      if (path === '/v1/sync' && request.method === 'POST') return await handleSync(request, env, cors);
      if (path === '/v1/forget' && request.method === 'POST') return await handleForget(request, env, cors);
      return fail('notfound', 404, cors, 'Нет такого адреса.');
    } catch (e) {
      return fail('internal', 500, cors, String((e && e.message) || e));
    }
  }
};
