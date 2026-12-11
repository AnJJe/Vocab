/* Хранилище: настройки, прогресс карточек, журнал по дням. Всё лежит в localStorage этого устройства.
 *
 * Прогресс карточки (по id = hash(k)) — массив:
 *   [0] ступень (0 = не выучена/забыта), [1] срок следующего повтора (мс),
 *   [2] число ответов, [3] время последнего ответа (мс),
 *   [4] 1 = отложена (не показывать), [5] число «провалов», [6] текущий интервал в днях,
 *   [7] время последнего изменения записи (мс; ставит touch(); нужно для синхронизации между устройствами —
 *       у старых записей поля нет, тогда берётся [3]).
 * Первые четыре поля совместимы с первой версией (артефакт Claude).
 * Удалённая карточка оставляет «надгробие» meta.tomb[id] = время удаления (см. js/merge.js).
 * Журнал: { 'YYYY-MM-DD': [новых, повторений, верных] } — только этого устройства; журналы остальных устройств
 * приходят с сервера в meta.otherLogs, читать общий журнал нужно через logAt() / logTotal(). */
import { SCHEMA, defaults, sanitize } from './schema.js';
import { mergeInto, pruneTomb } from './merge.js';

const K_SET = 'vocab.settings.v2';
const K_PROG = 'vocab.progress.v2';
const K_LOG = 'vocab.log.v2';
const K_META = 'vocab.meta.v2';

export const state = { settings: defaults(), progress: {}, log: {}, meta: {} };
let listeners = [];
export function onChange(fn) { listeners.push(fn); }
function emit(what, info) { listeners.forEach((fn) => { try { fn(what, info); } catch (e) { console.error(e); } }); }

function read(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; }
}
function write(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; }
}

export function load() {
  const saved = read(K_SET, {});
  const s = defaults();
  for (const def of SCHEMA) if (def.key in saved) s[def.key] = sanitize(def, saved[def.key]);
  state.settings = s;
  state.progress = read(K_PROG, {});
  state.log = read(K_LOG, {});
  state.meta = read(K_META, {});
  if (!state.meta.installedAt) { state.meta.installedAt = Date.now(); write(K_META, state.meta); }
}

export function get(key) { return state.settings[key]; }
export function setSetting(key, val) {
  const def = SCHEMA.find((d) => d.key === key);
  if (!def) return;
  state.settings[key] = sanitize(def, val);
  write(K_SET, state.settings);
  emit('settings');
}
export function resetSettings() { state.settings = defaults(); write(K_SET, state.settings); emit('settings'); }

/* Слушатели сохранений (для синхронизации). Сохранения, вызванные применением данных с сервера, слушателей не будят. */
let savedFns = [];
let applying = false;
export function onSaved(fn) { savedFns.push(fn); }
function notifySaved(what) { if (!applying) savedFns.forEach((fn) => { try { fn(what); } catch (e) { console.error(e); } }); }
export function saveProgress() { const ok = write(K_PROG, state.progress); notifySaved('progress'); return ok; }
export function saveLog() { const ok = write(K_LOG, state.log); notifySaved('log'); return ok; }

/** Помечает запись изменённой сейчас (нужно для слияния между устройствами). */
export function touch(rec) {
  for (let i = rec.length; i < 7; i++) rec[i] = 0;
  rec[7] = Date.now();
  return rec;
}
/** Удаляет прогресс карточки и запоминает это (надгробие), чтобы удаление дошло до других устройств. */
export function forgetCard(id) {
  delete state.progress[id];
  (state.meta.tomb || (state.meta.tomb = {}))[id] = Date.now();
  write(K_META, state.meta);
  saveProgress();
}

/** Общий журнал за день: этого устройства и остальных (по данным последней синхронизации). */
export function logAt(key) {
  const e = state.log[key];
  const sum = e ? [e[0], e[1], e[2]] : [0, 0, 0];
  const others = state.meta.otherLogs;
  if (others) for (const lg of Object.values(others)) { const x = lg[key]; if (x) { sum[0] += x[0]; sum[1] += x[1]; sum[2] += x[2]; } }
  return sum;
}
/** Всего ответов (новых + повторений) за всё время по всем устройствам. */
export function logTotal() {
  let n = 0;
  for (const e of Object.values(state.log)) n += e[0] + e[1];
  const others = state.meta.otherLogs;
  if (others) for (const lg of Object.values(others)) for (const e of Object.values(lg)) n += e[0] + e[1];
  return n;
}

/** Применяет ответ сервера синхронизации: сливает прогресс, запоминает журналы других устройств. Возвращает число изменённых карточек. */
export function applyRemote(res, dev) {
  applying = true;
  let n = 0, logsChanged = false;
  try {
    if (res.stale) { state.progress = {}; state.meta.tomb = {}; }       // на другом устройстве прогресс сбросили
    const a = { progress: state.progress, del: state.meta.tomb || (state.meta.tomb = {}) };
    n = mergeInto(a, { progress: res.progress || {}, del: res.del || {} });
    pruneTomb(a.del);
    state.progress = a.progress; state.meta.tomb = a.del;
    if (res.stale) state.log = (res.logs && res.logs[dev]) || {};
    const others = {};
    for (const [d, lg] of Object.entries(res.logs || {})) if (d !== dev) others[d] = lg;
    logsChanged = !!res.stale || JSON.stringify(others) !== JSON.stringify(state.meta.otherLogs || {});
    state.meta.otherLogs = others;
    write(K_META, state.meta); saveProgress(); saveLog();
  } finally { applying = false; }
  // changed — сколько карточек изменилось, logs — изменились ли журналы других устройств (для «Итогов»)
  emit('remote', { changed: n + (res.stale ? 1 : 0), logs: logsChanged });
  return n;
}
export function setMeta(patch) { Object.assign(state.meta, patch); write(K_META, state.meta); }

export function resetAllProgress() {
  state.progress = {}; state.log = {};
  state.meta.tomb = {}; state.meta.otherLogs = {};
  write(K_META, state.meta);
  saveProgress(); saveLog(); emit('progress');
}

/* ---------- журнал по дням ---------- */
export function bumpLog(key, dn, dr, dc) {
  const e = state.log[key] || [0, 0, 0];
  e[0] += dn; e[1] += dr; e[2] += dc;
  state.log[key] = e;
  // храним последние ~500 дней
  const keys = Object.keys(state.log);
  if (keys.length > 520) keys.sort().slice(0, keys.length - 500).forEach((k) => delete state.log[k]);
  saveLog();
}

/* ---------- экспорт / импорт ---------- */
export function exportData() {
  return {
    app: 'vocab-pwa', format: 2, exportedAt: new Date().toISOString(),
    settings: state.settings, progress: state.progress, log: state.log
  };
}

function looksLikeLegacyProgress(o) {
  const vals = Object.values(o);
  return vals.length > 0 && vals.every((v) => Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number');
}

/** Возвращает {cards, settings, days} или бросает Error с понятным сообщением. */
export function importData(text, replace) {
  let obj;
  try { obj = JSON.parse(text); } catch (e) { throw new Error('Это не похоже на сохранённый прогресс: не удалось прочитать JSON.'); }
  if (!obj || typeof obj !== 'object') throw new Error('Неподходящий формат данных.');
  let prog, log = {}, sets = null;
  if (obj.app === 'vocab-pwa') { prog = obj.progress || {}; log = obj.log || {}; sets = obj.settings || null; }
  else if (looksLikeLegacyProgress(obj)) prog = obj;           // формат первой версии (артефакт)
  else if (obj.p && looksLikeLegacyProgress(obj.p)) prog = obj.p;
  else throw new Error('Не нашёл в файле прогресс карточек.');
  if (replace) { state.progress = {}; state.log = {}; }
  const merged = { progress: state.progress, del: state.meta.tomb || (state.meta.tomb = {}) };
  const n = mergeInto(merged, { progress: prog, del: {} });
  state.progress = merged.progress;
  write(K_META, state.meta);
  for (const [d, v] of Object.entries(log)) {
    const cur = state.log[d];
    if (!cur || (v[0] + v[1]) > (cur[0] + cur[1])) state.log[d] = v;
  }
  let setApplied = false;
  if (sets && (replace || obj.settings)) {
    for (const def of SCHEMA) if (def.key in sets) state.settings[def.key] = sanitize(def, sets[def.key]);
    write(K_SET, state.settings); setApplied = true;
  }
  saveProgress(); saveLog(); emit('progress'); if (setApplied) emit('settings');
  return { cards: n, settings: setApplied, days: Object.keys(log).length };
}

export async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return 'yes';
      return (await navigator.storage.persist()) ? 'yes' : 'no';
    }
  } catch (e) { /* ignore */ }
  return 'unsupported';
}
