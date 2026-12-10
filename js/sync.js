/* Синхронизация прогресса между устройствами через свой сервер (Cloudflare Worker, см. worker/index.js и SYNC.md).
 *
 * Как работает: приложение присылает серверу весь свой прогресс, сервер сливает его с хранящимся (для каждой карточки
 * побеждает запись, изменённая позже; правила — в js/merge.js) и возвращает результат; приложение сливает ответ с локальными
 * данными. Локальные данные главные: без сети приложение работает как раньше, синхронизация догоняет потом.
 *
 * Доступ — «ключ синхронизации» (длинная случайная строка). Он создаётся на первом устройстве и переносится на остальные
 * в виде «кода подключения» (адрес сервера + ключ). Настройки подключения лежат в localStorage под ключом vocab.sync.v1,
 * в резервные копии и экспорт не попадают.
 *
 * Протокол (PROTO = 1): POST {url}/v1/sync, заголовок Authorization: Bearer <ключ>, тело
 *   { v, dev, epoch, reset, progress: {id: запись}, del: {id: время}, log: {дата: [новых, повторений, верных]} }
 * ответ { ok, epoch, stale, progress, del, logs: {устройство: журнал}, devices }.
 * epoch растёт при «сбросе везде»; устройство с меньшей эпохой получает stale=true и принимает состояние сервера целиком. */
import * as store from './store.js';
import { state, get } from './store.js';
import { validRec } from './merge.js';

const K = 'vocab.sync.v1';
const PROTO = 1;
const CODE_PREFIX = 'vsync1.';
const DEBOUNCE = 20000;      // пауза после последнего изменения перед отправкой, мс
const MIN_GAP = 20000;       // не чаще одного обмена в это время, мс
const TIMEOUT = 20000;
export const KEY_RE = /^[A-Za-z0-9_-]{32,64}$/;
const INVITE_RE = /^[\x21-\x7E]{1,64}$/;     // в заголовке HTTP допустим только ASCII

export class SyncError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const MSG = {
  auth: 'Сервер не принял ключ синхронизации. Проверьте код подключения.',
  invite: 'Серверу нужен код приглашения: он требуется при создании новой записи.',
  kv: 'На сервере не подключено хранилище KV с именем SYNC (SYNC.md, шаг 4).',
  big: 'Слишком много данных для сервера.',
  bad: 'Сервер не принял данные (ошибка формата). Обновите приложение и сервер до одной версии.',
  notfound: 'По этому адресу нет сервера синхронизации. Проверьте адрес.',
  internal: 'Ошибка на сервере. Попробуйте позже.'
};

/* ---------- настройки подключения ---------- */
function readCfg() {
  try {
    const c = JSON.parse(localStorage.getItem(K));
    return c && c.url && KEY_RE.test(c.key || '') && c.dev ? c : null;
  } catch (e) { return null; }
}
function saveCfg() {
  try { if (cfg) localStorage.setItem(K, JSON.stringify(cfg)); else localStorage.removeItem(K); } catch (e) { /* хранилище недоступно */ }
}
let cfg = readCfg();
let busy = null, timer = null, dirty = false, lastRun = 0;
let phase = cfg ? 'idle' : 'off';          // off | idle | syncing | ok | error
const subs = [];
export function onStatus(fn) { subs.push(fn); }
function setPhase(p) { phase = p; subs.forEach((fn) => { try { fn(info()); } catch (e) { console.error(e); } }); }

export const isOn = () => !!cfg;
export function info() {
  return cfg
    ? { on: true, phase, url: cfg.url, last: cfg.last || 0, devices: cfg.devices || 0, err: cfg.err || '', pendingReset: !!cfg.pendingReset }
    : { on: false, phase: 'off' };
}

/* ---------- ключ и код подключения ---------- */
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
export function makeKey() { const a = new Uint8Array(32); crypto.getRandomValues(a); return b64url(a); }
function makeDev() { const a = new Uint8Array(8); crypto.getRandomValues(a); return [...a].map((b) => b.toString(16).padStart(2, '0')).join(''); }

export function normUrl(u) {
  let s = String(u || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let x; try { x = new URL(s); } catch (e) { return null; }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(x.hostname);
  if (!local && !x.hostname.includes('.')) return null;
  if (x.protocol !== 'https:' && !(x.protocol === 'http:' && local)) return null;
  return x.origin;
}
export function encodeCode(c = cfg) {
  const o = { u: c.url, k: c.key };
  if (c.invite) o.i = c.invite;
  return CODE_PREFIX + b64url(new TextEncoder().encode(JSON.stringify(o)));
}
export function decodeCode(text) {
  const s = String(text || '').replace(/\s+/g, '');
  const bad = () => new SyncError('code', 'Код подключения не распознан. Скопируйте его целиком, он начинается с «' + CODE_PREFIX + '».');
  if (!s.startsWith(CODE_PREFIX)) throw bad();
  let o;
  try { o = JSON.parse(new TextDecoder().decode(fromB64url(s.slice(CODE_PREFIX.length)))); } catch (e) { throw bad(); }
  if (!o || typeof o.u !== 'string' || typeof o.k !== 'string') throw bad();
  return { url: o.u, key: o.k, invite: typeof o.i === 'string' ? o.i : '' };
}

/* ---------- запросы ---------- */
async function call(path, { method = 'POST', body, url, key, invite } = {}) {
  const ctl = new AbortController();
  const timeout = setTimeout(() => ctl.abort(), TIMEOUT);
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers.Authorization = 'Bearer ' + key;
  if (invite) headers['X-Invite'] = invite;
  let res;
  try {
    res = await fetch(url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal, cache: 'no-store' });
  } catch (e) {
    throw new SyncError('net', e && e.name === 'AbortError' ? 'Сервер не ответил за 20 секунд.' : 'Нет связи с сервером.');
  } finally { clearTimeout(timeout); }
  let json = null;
  try { json = await res.json(); } catch (e) { /* ответ не JSON */ }
  if (!res.ok || !json || json.ok === false) {
    const code = (json && json.error) || (res.status === 404 ? 'notfound' : 'http' + res.status);
    const generic = res.status === 429 || res.status >= 500
      ? 'Сервер ответил ошибкой ' + res.status + '. Если повторяется, возможно исчерпан дневной лимит бесплатного тарифа Cloudflare: подождите до завтра (SYNC.md, «Если что-то не работает»).'
      : 'Сервер ответил ошибкой ' + res.status + '.';
    throw new SyncError(code, MSG[code] || (json && json.message) || generic);
  }
  return json;
}

/** Проверка адреса сервера: { invite: нужен ли код приглашения, kv: подключено ли хранилище }. */
export async function ping(url) {
  const u = normUrl(url);
  if (!u) throw new SyncError('url', 'Адрес сервера должен начинаться с https://');
  let j;
  try { j = await call('/v1/ping', { method: 'GET', url: u }); }
  catch (e) { if (e.code === 'notfound') throw new SyncError('notfound', MSG.notfound); throw e; }
  if (j.service !== 'vocab-sync') throw new SyncError('notfound', 'По этому адресу отвечает не сервер синхронизации словаря.');
  return { url: u, invite: !!j.invite, kv: !!j.kv };
}

/* ---------- обмен ---------- */
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
function buildBody() {
  const progress = {};
  for (const [id, r] of Object.entries(state.progress)) {
    if (!Array.isArray(r) || r.length < 4) continue;
    const c = r.map(num);
    if (validRec(c)) progress[id] = c;
  }
  const log = {};
  for (const [d, e] of Object.entries(state.log)) {
    if (Array.isArray(e) && e.length === 3) log[d] = e.map((n) => Math.max(0, Math.floor(num(n))));
  }
  return { v: PROTO, dev: cfg.dev, epoch: cfg.epoch == null ? null : cfg.epoch, reset: !!cfg.pendingReset, progress, del: state.meta.tomb || {}, log };
}

/** Один обмен с сервером. Возвращает { ok, changed, stale } или { ok: false, error, code }. */
export function syncNow(reason = 'manual') {
  if (!cfg) return Promise.resolve({ ok: false, error: 'Синхронизация не настроена.', code: 'off' });
  if (busy) return busy;
  clearTimeout(timer);
  busy = (async () => {
    setPhase('syncing');
    try {
      dirty = false;
      const body = buildBody();
      const res = await call('/v1/sync', { body, url: cfg.url, key: cfg.key, invite: cfg.invite });
      const changed = store.applyRemote(res, cfg.dev);
      cfg.epoch = res.epoch; cfg.last = Date.now(); cfg.devices = res.devices || 0; cfg.err = ''; cfg.pendingReset = false;
      saveCfg(); setPhase('ok');
      return { ok: true, changed, stale: !!res.stale, reason };
    } catch (e) {
      dirty = true;
      cfg.err = (e && e.message) || 'Ошибка синхронизации.'; saveCfg(); setPhase('error');
      return { ok: false, error: cfg.err, code: e && e.code };
    } finally {
      busy = null; lastRun = Date.now();
      if (dirty && cfg && get('syncAuto') && phase !== 'error') schedule();
    }
  })();
  return busy;
}

function schedule() {
  if (!cfg || !get('syncAuto')) return;
  clearTimeout(timer);
  timer = setTimeout(() => { syncNow('auto'); }, Math.max(DEBOUNCE, MIN_GAP - (Date.now() - lastRun)));
}

/* ---------- подключение и отключение ---------- */
export async function connect({ url, key, invite }) {
  const u = normUrl(url);
  if (!u) throw new SyncError('url', 'Адрес сервера должен начинаться с https://');
  if (!KEY_RE.test(key || '')) throw new SyncError('key', 'Ключ синхронизации повреждён: он должен состоять из 32–64 латинских букв, цифр, «-» и «_».');
  if (invite && !INVITE_RE.test(invite)) throw new SyncError('invite', 'Код приглашения: только латинские буквы, цифры и знаки без пробелов.');
  const prev = cfg;
  cfg = { url: u, key, invite: invite || '', dev: (prev && prev.dev) || makeDev(), epoch: null, last: 0, devices: 0, err: '', pendingReset: false };
  const r = await syncNow('connect');
  if (!r.ok) {
    cfg = prev; saveCfg();
    setPhase(cfg ? 'idle' : 'off');
    throw new SyncError(r.code || 'net', r.error);
  }
  return r;
}
/** Отключает это устройство; данные на сервере остаются. */
export function disconnect() {
  clearTimeout(timer);
  cfg = null; saveCfg();
  store.setMeta({ otherLogs: {} });
  setPhase('off');
}
/** Удаляет данные на сервере и отключает это устройство. */
export async function forget() {
  if (!cfg) return;
  await call('/v1/forget', { body: {}, url: cfg.url, key: cfg.key });
  disconnect();
}
/** Отметить, что при ближайшем обмене прогресс нужно сбросить на сервере и на всех устройствах («сбросить везде»). */
export function markReset() { if (cfg) { cfg.pendingReset = true; saveCfg(); } }

export const code = () => (cfg ? encodeCode(cfg) : '');

/* ---------- автоматическая синхронизация ---------- */
export function init() {
  store.onSaved(() => { dirty = true; schedule(); });
  document.addEventListener('visibilitychange', () => {
    if (!cfg || !get('syncAuto')) return;
    if (document.visibilityState === 'hidden') { if (dirty) syncNow('hide'); }
    else if (Date.now() - lastRun > 60000) syncNow('show');
  });
  window.addEventListener('online', () => { if (cfg && get('syncAuto') && (dirty || phase === 'error')) syncNow('online'); });
  if (cfg && get('syncAuto')) syncNow('boot');
}
