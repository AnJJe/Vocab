// Тесты сервера синхронизации.
//   node worker/test.mjs                      — Worker в памяти, KV подменён (быстро, считает записи в KV)
//   WORKER_URL=http://127.0.0.1:8787 node worker/test.mjs   — настоящий Worker (например, npx wrangler dev)
//   INVITE=secret WORKER_URL=... node worker/test.mjs        — сервер запущен с INVITE_CODE=секрет: проверяются коды приглашения
import assert from 'node:assert/strict';
import worker from './index.js';
import { mergeInto } from '../js/merge.js';

const URL_ = process.env.WORKER_URL || '';
const INVITE = process.env.INVITE || '';
const kvStore = new Map();
const stats = { puts: 0 };
const mockKV = {
  async get(k) { const v = kvStore.get(k); return v === undefined ? null : v; },   // как настоящее KV: текст
  async put(k, v) { stats.puts++; kvStore.set(k, v); },
  async delete(k) { kvStore.delete(k); }
};
let env = { SYNC: mockKV };

async function call(path, { method = 'POST', key, body, invite, raw } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = 'Bearer ' + key;
  if (invite) headers['X-Invite'] = invite;
  const payload = raw !== undefined ? raw : (body === undefined ? undefined : JSON.stringify(body));
  let res;
  if (URL_) res = await fetch(URL_ + path, { method, headers, body: method === 'GET' ? undefined : payload });
  else res = await worker.fetch(new Request('https://w.test' + path, { method, headers, body: method === 'GET' ? undefined : payload }), env);
  let json = null; try { json = await res.json(); } catch (e) { /* не JSON */ }
  return { status: res.status, json, headers: res.headers };
}

const rnd = (n = 43) => { const c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'; let s = ''; for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)]; return s; };
const devA = 'aaaaaaaa11', devB = 'bbbbbbbb22';
const T0 = Date.now() - 3600000;   // «недавнее» время для меток
const sync = (key, dev, extra = {}) => call('/v1/sync', { key, invite: INVITE || undefined, body: { v: 1, dev, epoch: null, progress: {}, del: {}, log: {}, ...extra } });
let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('  ok  ' + name); };

console.log(URL_ ? 'Режим: настоящий сервер ' + URL_ : 'Режим: Worker в памяти');

await t('ping без ключа', async () => {
  const r = await call('/v1/ping', { method: 'GET' });
  assert.equal(r.status, 200); assert.equal(r.json.ok, true); assert.equal(r.json.service, 'vocab-sync'); assert.equal(r.json.kv, true);
  assert.equal(r.json.invite, !!INVITE || (!URL_ && !!env.INVITE_CODE));
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  const r2 = await call('/', { method: 'GET' }); assert.equal(r2.status, 200);
});

await t('CORS: ответ на OPTIONS', async () => {
  let res;
  if (URL_) res = await fetch(URL_ + '/v1/sync', { method: 'OPTIONS' });
  else res = await worker.fetch(new Request('https://w.test/v1/sync', { method: 'OPTIONS' }), env);
  assert.equal(res.status, 204); assert.match(res.headers.get('access-control-allow-headers'), /Authorization/);
});

await t('без ключа или с плохим ключом: 401', async () => {
  assert.equal((await call('/v1/sync', { body: { v: 1, dev: devA } })).status, 401);
  assert.equal((await call('/v1/sync', { key: 'short', body: { v: 1, dev: devA } })).status, 401);
  assert.equal((await call('/v1/forget', {})).status, 401);
});

await t('неизвестный адрес и неверный метод', async () => {
  assert.equal((await call('/v1/nothing', { key: rnd() })).status, 404);
  assert.equal((await call('/v1/sync', { method: 'GET' })).status, 404);
});

await t('плохие запросы: 400', async () => {
  const key = rnd();
  assert.equal((await call('/v1/sync', { key, raw: 'это не json' })).json.error, 'bad');
  assert.equal((await call('/v1/sync', { key, body: { v: 2, dev: devA } })).json.error, 'bad');
  assert.equal((await call('/v1/sync', { key, body: { v: 1, dev: 'ПЛОХОЙ' } })).json.error, 'bad');
});

await t('слишком большой запрос: 413', async () => {
  const r = await call('/v1/sync', { key: rnd(), raw: JSON.stringify({ v: 1, dev: devA, pad: 'x'.repeat(1600000) }) });
  assert.equal(r.status, 413);
});

const K1 = rnd();
await t('создание записи и первая синхронизация', async () => {
  const before = stats.puts;
  const r = await sync(K1, devA, { progress: { a1: [1, 5000, 1, 1000, 0, 0, 1, 1000] }, log: { '2026-12-01': [1, 0, 1] } });
  assert.equal(r.status, 200); assert.equal(r.json.epoch, 0); assert.equal(r.json.stale, false); assert.equal(r.json.devices, 1);
  assert.deepEqual(r.json.progress.a1, [1, 5000, 1, 1000, 0, 0, 1, 1000]);
  assert.deepEqual(r.json.logs[devA], { '2026-12-01': [1, 0, 1] });
  if (!URL_) assert.equal(stats.puts - before, 1);
});

await t('повтор без изменений не пишет в KV', async () => {
  const before = stats.puts;
  const r = await sync(K1, devA, { progress: { a1: [1, 5000, 1, 1000, 0, 0, 1, 1000] }, log: { '2026-12-01': [1, 0, 1] } });
  assert.equal(r.json.changed, false);
  if (!URL_) assert.equal(stats.puts, before);
});

await t('второе устройство: объединение, побеждает более новая запись', async () => {
  const r = await sync(K1, devB, { progress: { a1: [2, 9000, 2, 2000, 0, 0, 3, 2000], b1: [1, 4000, 1, 500, 0, 0, 1] }, log: { '2026-12-01': [0, 3, 2] } });
  assert.equal(r.json.devices, 2);
  assert.deepEqual(r.json.progress.a1, [2, 9000, 2, 2000, 0, 0, 3, 2000]);
  assert.deepEqual(r.json.progress.b1, [1, 4000, 1, 500, 0, 0, 1]);
  assert.deepEqual(r.json.logs[devA], { '2026-12-01': [1, 0, 1] });
  assert.deepEqual(r.json.logs[devB], { '2026-12-01': [0, 3, 2] });
  // устройство A присылает старую версию a1: она не затирает новую
  const r2 = await sync(K1, devA, { progress: { a1: [1, 5000, 1, 1000, 0, 0, 1, 1000] } });
  assert.deepEqual(r2.json.progress.a1, [2, 9000, 2, 2000, 0, 0, 3, 2000]);
});

await t('при равных метках побеждает запись с большим числом ответов', async () => {
  const k = rnd();
  await sync(k, devA, { progress: { c1: [1, 1, 3, 100, 0, 0, 1, 100] } });
  const r = await sync(k, devB, { progress: { c1: [2, 2, 5, 100, 0, 0, 2, 100] } });
  assert.equal(r.json.progress.c1[2], 5);
});

await t('надгробие: удалённая карточка не возвращается, но новее — побеждает', async () => {
  const k = rnd();
  await sync(k, devA, { progress: { b1: [1, T0 + 4000, 1, T0 + 500, 0, 0, 1] } });
  const r = await sync(k, devA, { del: { b1: T0 + 3000 } });
  assert.equal(r.json.progress.b1, undefined); assert.equal(r.json.del.b1, T0 + 3000);
  const r2 = await sync(k, devB, { progress: { b1: [1, T0 + 4000, 1, T0 + 500, 0, 0, 1] } });      // старая запись
  assert.equal(r2.json.progress.b1, undefined);
  const fresh = [1, T0 + 9000, 2, T0 + 4000, 0, 0, 1, T0 + 4000];
  const r3 = await sync(k, devB, { progress: { b1: fresh } });                                      // новее надгробия
  assert.deepEqual(r3.json.progress.b1, fresh); assert.equal(r3.json.del.b1, undefined);
});

await t('очень старые надгробия (старше 400 дней) удаляются', async () => {
  const k = rnd();
  const r = await sync(k, devA, { del: { old1: Date.now() - 500 * 86400000, new1: Date.now() - 86400000 } });
  assert.deepEqual(Object.keys(r.json.del), ['new1']);
});

await t('неверные записи пропускаются, а не ломают синхронизацию', async () => {
  const k = rnd();
  const r = await sync(k, devA, { progress: { ok1: [1, 1, 1, 1], 'ПЛОХОЙ ID': [1, 1, 1, 1], x2: 'строка', x3: [1, 'a', 3, 4], x4: [1, 2], x5: [1, 2, 3, NaN] } });
  assert.equal(r.status, 200); assert.deepEqual(Object.keys(r.json.progress), ['ok1']);
});

await t('журнал: плохие даты и значения отбрасываются', async () => {
  const k = rnd();
  const r = await sync(k, devA, { log: { '2026-12-01': [1, 2, 3], '2026-13-xx': [1, 2, 3], '2026-12-02': [1, 2], '2026-12-03': [-1, 0, 0], '2026-12-04': [1.5, 0, 0] } });
  assert.deepEqual(Object.keys(r.json.logs[devA]), ['2026-12-01']);
});

await t('сброс: эпоха растёт, устаревшее устройство не затирает данные', async () => {
  const k = rnd();
  await sync(k, devA, { progress: { s1: [1, 1, 1, 100, 0, 0, 1, 100] }, log: { '2026-12-01': [1, 0, 1] } });
  await sync(k, devB, { progress: { s2: [1, 1, 1, 200, 0, 0, 1, 200] } });
  const reset = await sync(k, devA, { reset: true });
  assert.equal(reset.json.epoch, 1); assert.deepEqual(reset.json.progress, {}); assert.deepEqual(reset.json.logs, {});
  // устройство B ещё в эпохе 0 и присылает старый прогресс — он не принимается, а ему возвращают новое состояние
  const stale = await sync(k, devB, { epoch: 0, progress: { s2: [1, 1, 1, 200, 0, 0, 1, 200] } });
  assert.equal(stale.json.stale, true); assert.equal(stale.json.epoch, 1); assert.deepEqual(stale.json.progress, {});
  // после принятия эпохи — обычное слияние
  const ok = await sync(k, devB, { epoch: 1, progress: { s3: [1, 1, 1, 300, 0, 0, 1, 300] } });
  assert.equal(ok.json.stale, false); assert.deepEqual(Object.keys(ok.json.progress), ['s3']);
  // сброс вместе с новыми ответами: они сохраняются
  const r2 = await sync(k, devA, { reset: true, progress: { n1: [1, 1, 1, 400, 0, 0, 1, 400] } });
  assert.equal(r2.json.epoch, 2); assert.deepEqual(Object.keys(r2.json.progress), ['n1']);
  // новое устройство с эпохой null присоединяется слиянием
  const j = await sync(k, 'cccccccc33', { epoch: null, progress: { j1: [1, 1, 1, 500, 0, 0, 1, 500] } });
  assert.deepEqual(Object.keys(j.json.progress).sort(), ['j1', 'n1']);
});

await t('«забыть»: запись удаляется, новый ключ начинается с нуля', async () => {
  const k = rnd();
  await sync(k, devA, { epoch: null, progress: { f1: [1, 1, 1, 100] } });
  const f = await call('/v1/forget', { key: k });
  assert.equal(f.json.ok, true);
  const r = await sync(k, devA, { epoch: 7 });
  assert.deepEqual(r.json.progress, {}); assert.equal(r.json.epoch, 0); assert.equal(r.json.stale, false);
});

await t('сервер совпадает с клиентским слиянием (200 случайных пар)', async () => {
  const ids = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'];
  const R = (n) => Math.floor(Math.random() * n);
  const randState = () => {
    const progress = {}, del = {};
    for (const id of ids) {
      const x = R(4);
      if (x === 0) progress[id] = [R(5), R(1000), R(6), T0 + R(500), 0, 0, 0, R(5) === 0 ? 0 : T0 + R(500)].slice(0, R(2) ? 8 : 7);
      if (x === 1) del[id] = T0 + R(500);
    }
    return { progress, del };
  };
  for (let i = 0; i < 200; i++) {
    const A = randState(), B = randState();
    const key = rnd();
    const exp = { progress: {}, del: {} };
    mergeInto(exp, structuredClone(A)); mergeInto(exp, structuredClone(B));
    await sync(key, devA, { progress: A.progress, del: A.del });
    const r = await sync(key, devB, { progress: B.progress, del: B.del });
    assert.deepEqual(r.json.progress, exp.progress, 'прогресс, пара ' + i + ' ' + JSON.stringify({ A, B }));
    assert.deepEqual(r.json.del, exp.del, 'надгробия, пара ' + i);
  }
});

if (!URL_) {
  await t('код приглашения: нужен только для создания записи', async () => {
    env = { SYNC: mockKV, INVITE_CODE: 'secretik' };
    const k = rnd();
    assert.equal((await call('/v1/ping', { method: 'GET' })).json.invite, true);
    const no = await call('/v1/sync', { key: k, body: { v: 1, dev: devA } });
    assert.equal(no.status, 403); assert.equal(no.json.error, 'invite');
    assert.equal((await call('/v1/sync', { key: k, invite: 'wrong', body: { v: 1, dev: devA } })).status, 403);
    assert.equal((await call('/v1/sync', { key: k, invite: 'secretik', body: { v: 1, dev: devA, progress: { i1: [1, 1, 1, 1] } } })).status, 200);
    // запись уже есть: второе устройство работает без кода
    const again = await call('/v1/sync', { key: k, body: { v: 1, dev: devB } });
    assert.equal(again.status, 200); assert.deepEqual(Object.keys(again.json.progress), ['i1']);
    env = { SYNC: mockKV };
  });

  await t('без привязки KV: понятная ошибка, ping всё равно отвечает', async () => {
    env = {};
    const p = await call('/v1/ping', { method: 'GET' }); assert.equal(p.json.kv, false);
    const r = await call('/v1/sync', { key: rnd(), body: { v: 1, dev: devA } });
    assert.equal(r.status, 500); assert.equal(r.json.error, 'kv');
    env = { SYNC: mockKV };
  });

  await t('ALLOWED_ORIGIN попадает в заголовки', async () => {
    env = { SYNC: mockKV, ALLOWED_ORIGIN: 'https://me.github.io' };
    const r = await call('/v1/ping', { method: 'GET' });
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://me.github.io');
    env = { SYNC: mockKV };
  });
} else if (INVITE) {
  await t('код приглашения на настоящем сервере', async () => {
    const k = rnd();
    const no = await call('/v1/sync', { key: k, body: { v: 1, dev: devA } });
    assert.equal(no.status, 403);
    assert.equal((await sync(k, devA)).status, 200);                       // sync() подставляет INVITE
    assert.equal((await call('/v1/sync', { key: k, body: { v: 1, dev: devB } })).status, 200);
  });
}

console.log('\nПройдено проверок: ' + passed);
