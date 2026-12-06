/* Хранилище: настройки, прогресс карточек, журнал по дням. Всё лежит в localStorage этого устройства.
 *
 * Прогресс карточки (по id = hash(k)) — массив:
 *   [0] ступень (0 = не выучена/забыта), [1] срок следующего повтора (мс),
 *   [2] число ответов, [3] время последнего ответа (мс),
 *   [4] 1 = отложена (не показывать), [5] число «провалов», [6] текущий интервал в днях.
 * Первые четыре поля совместимы с первой версией (артефакт Claude).
 * Журнал: { 'YYYY-MM-DD': [новых, повторений, верных] }. */
import { SCHEMA, defaults, sanitize } from './schema.js';

const K_SET = 'vocab.settings.v2';
const K_PROG = 'vocab.progress.v2';
const K_LOG = 'vocab.log.v2';
const K_META = 'vocab.meta.v2';

export const state = { settings: defaults(), progress: {}, log: {}, meta: {} };
let listeners = [];
export function onChange(fn) { listeners.push(fn); }
function emit(what) { listeners.forEach((fn) => { try { fn(what); } catch (e) { console.error(e); } }); }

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

export function saveProgress() { return write(K_PROG, state.progress); }
export function saveLog() { return write(K_LOG, state.log); }
export function setMeta(patch) { Object.assign(state.meta, patch); write(K_META, state.meta); }

export function resetAllProgress() {
  state.progress = {}; state.log = {};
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
  let n = 0;
  for (const [id, v] of Object.entries(prog)) {
    if (!Array.isArray(v) || typeof v[0] !== 'number') continue;
    const cur = state.progress[id];
    if (!cur || (v[3] || 0) > (cur[3] || 0)) { state.progress[id] = v; n++; }
  }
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
