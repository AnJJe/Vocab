/* Планировщик интервальных повторений (ступени Лейтнера с настраиваемыми интервалами). */
import { state, get, bumpLog, saveProgress } from './store.js';
import { parseIntervals, DEFAULT_INTERVALS } from './schema.js';
import { shuffle, lev } from './util.js';

const MIN = 60000, DAY = 86400000;
const pad = (n) => String(n).padStart(2, '0');

export function intervals() {
  const a = parseIntervals(get('intervals'));
  return a.length ? a : parseIntervals(DEFAULT_INTERVALS);
}

/* ---------- логический день (с учётом часа начала дня) ---------- */
export function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(get('dayStart'), 0, 0, 0);
  if (d.getTime() > ts) d.setDate(d.getDate() - 1);
  return d.getTime();
}
export function addDays(ts, n) { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); }
export function dayKey(ts) {
  const d = new Date(startOfDay(ts));
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}
export function todayCounts(now = Date.now()) {
  const e = state.log[dayKey(now)] || [0, 0, 0];
  return { n: e[0], r: e[1], c: e[2] };
}

/* ---------- статус ---------- */
export function statusOf(c) {
  const p = state.progress[c.id];
  if (!p) return 'new';
  if (p[4]) return 'suspended';
  return p[0] >= get('masteredBox') ? 'mastered' : 'learning';
}

/* ---------- расчёт нового состояния ---------- */
function ivlForBox(box, prevIvl, iv) {
  const N = iv.length;
  if (box <= N) return iv[box - 1];
  return (prevIvl || iv[N - 1]) * get('afterLastFactor');
}
function dueFor(now, days) {
  if (days < 1 || !get('dueAtDayStart')) return now + days * DAY;
  return addDays(startOfDay(now), Math.max(1, Math.round(days)));
}
const FIRST = { normal: 1, skip: 2, easy: 3 };

/** Возвращает { entry, nominal } — новое состояние карточки и номинальный интервал в днях. */
export function schedule(cur, g, now, withFuzz) {
  const iv = intervals(), N = iv.length;
  const box = cur ? cur[0] : 0;
  const seen = cur ? cur[2] : 0;
  const susp = cur ? (cur[4] || 0) : 0;
  let lapses = cur ? (cur[5] || 0) : 0;
  let ivl = cur ? (cur[6] || 0) : 0;
  if (box >= 1 && !ivl) ivl = box <= N ? iv[box - 1] : iv[N - 1];
  const firstTime = seen === 0;
  let nb, days, newIvl = ivl, due;

  if (g === 'again') {
    lapses++;
    const mode = get('lapseMode');
    nb = mode === 'reset' ? 0 : mode === 'minus2' ? Math.max(0, box - 2) : mode === 'minus1' ? Math.max(0, box - 1) : box;
    newIvl = nb === 0 ? 0 : (nb <= N ? iv[nb - 1] : ivl);
    const mins = get('againMinutes');
    due = now + mins * MIN;
    return { entry: [nb, due, seen + 1, now, susp, lapses, newIvl], nominal: mins / 1440 };
  }
  if (g === 'hard') {
    nb = Math.max(box, 1);
    const base = box >= 1 ? ivl : iv[0];
    days = base * get('hardFactor');
    newIvl = base;
  } else if (g === 'good') {
    nb = firstTime ? FIRST[get('firstGood')] : box + 1;
    days = ivlForBox(nb, ivl, iv);
    newIvl = days;
  } else { // easy
    nb = firstTime ? FIRST[get('firstGood')] + 1 : box + 2;
    days = ivlForBox(nb, ivl, iv) * get('easyBonus');
    newIvl = days;
  }
  days = Math.min(days, get('maxInterval'));
  newIvl = Math.min(newIvl, get('maxInterval'));
  let sched = days;
  const fz = get('fuzz');
  if (withFuzz && fz > 0 && days >= 2) sched = days * (1 + (Math.random() * 2 - 1) * fz / 100);
  due = dueFor(now, sched);
  return { entry: [nb, due, seen + 1, now, susp, lapses, newIvl], nominal: days };
}

export function fmtSpan(days) {
  if (days < 1 / 24) return Math.max(1, Math.round(days * 1440)) + ' мин';
  if (days < 1) return Math.round(days * 24) + ' ч';
  if (days < 30) return Math.round(days) + ' дн.';
  if (days < 365) return Math.round(days / 30) + ' мес.';
  return (days / 365).toFixed(1).replace('.0', '') + ' г.';
}
export function previewLabel(card, g) {
  return fmtSpan(schedule(state.progress[card.id], g, Date.now(), false).nominal);
}

/** Применяет ответ. cram = режим «подряд»: для карточек, которым ещё не пора, успех не двигает расписание.
 *  Возвращает данные для отмены. */
export function applyGrade(card, g, { cram = false } = {}) {
  const now = Date.now();
  const cur = state.progress[card.id];
  const key = dayKey(now);
  const undo = { id: card.id, prev: cur ? cur.slice() : null, key, prevLog: (state.log[key] || [0, 0, 0]).slice() };
  const notDue = cur && !cur[4] && cur[1] > now + get('learnAhead') * MIN;
  const isNew = !cur || cur[2] === 0;
  if (cram && notDue && g !== 'again') {
    // только фиксируем в журнале, расписание не трогаем
    bumpLog(key, 0, 1, 1);
    return undo;
  }
  const { entry } = schedule(cur, g, now, true);
  if (cur && cur[4]) entry[4] = cur[4];
  state.progress[card.id] = entry;
  saveProgress();
  bumpLog(key, isNew ? 1 : 0, isNew ? 0 : 1, g === 'again' ? 0 : 1);
  return undo;
}
export function revertGrade(undo) {
  if (undo.prev) state.progress[undo.id] = undo.prev; else delete state.progress[undo.id];
  state.log[undo.key] = undo.prevLog;
  saveProgress(); bumpLog(undo.key, 0, 0, 0);
}

/* ---------- действия над карточкой ---------- */
export function suspend(card) {
  const p = state.progress[card.id];
  if (p) p[4] = 1; else state.progress[card.id] = [0, 0, 0, Date.now(), 1, 0, 0];
  state.progress[card.id][3] = Date.now();
  saveProgress();
}
export function unsuspend(card) {
  const p = state.progress[card.id];
  if (!p) return;
  if (p[2] === 0) delete state.progress[card.id]; else { p[4] = 0; p[3] = Date.now(); }
  saveProgress();
}
export function markKnown(card) {
  const iv = intervals();
  const box = Math.max(get('masteredBox'), 1);
  const days = Math.min(box <= iv.length ? iv[box - 1] : iv[iv.length - 1], get('maxInterval'));
  const now = Date.now();
  const p = state.progress[card.id];
  state.progress[card.id] = [box, dueFor(now, days), p ? p[2] : 0, now, 0, p ? (p[5] || 0) : 0, days];
  saveProgress();
}
export function resetCard(card) {
  delete state.progress[card.id];
  saveProgress();
}

/* ---------- очередь ---------- */
function sortNew(list, order) {
  const a = list.slice();
  switch (order) {
    case 'random': return shuffle(a);
    case 'alpha': return a.sort((x, y) => x.w.localeCompare(y.w));
    case 'short': return a.sort((x, y) => x.w.length - y.w.length || x.ix - y.ix);
    case 'long': return a.sort((x, y) => y.w.length - x.w.length || x.ix - y.ix);
    case 'newest': return a.sort((x, y) => y.b - x.b || x.ix - y.ix);
    default: return a.sort((x, y) => x.ix - y.ix);
  }
}
function sortDue(list, order) {
  const P = state.progress;
  const a = list.slice();
  switch (order) {
    case 'random': return shuffle(a);
    case 'weak': return a.sort((x, y) => P[x.id][0] - P[y.id][0] || (P[y.id][5] || 0) - (P[x.id][5] || 0) || P[x.id][1] - P[y.id][1]);
    default: return a.sort((x, y) => P[x.id][1] - P[y.id][1]);
  }
}
function interleave(due, fresh) {
  const out = [];
  let i = 0, j = 0;
  while (i < due.length || j < fresh.length) {
    if (j >= fresh.length) out.push(due[i++]);
    else if (i >= due.length) out.push(fresh[j++]);
    else if (j / fresh.length <= i / due.length) out.push(fresh[j++]);
    else out.push(due[i++]);
  }
  return out;
}

export function inBatch(c, batch) { return batch === 'all' || String(c.b) === String(batch); }

/** Сводка для строки над карточкой. */
export function summary(deck, batch) {
  const now = Date.now(), P = state.progress;
  const cards = deck.filter((c) => inBatch(c, batch));
  const ahead = now + get('learnAhead') * MIN;
  let due = 0, fresh = 0;
  for (const c of cards) {
    const p = P[c.id];
    if (!p) fresh++;
    else if (!p[4] && p[1] <= ahead) due++;
  }
  const t = todayCounts(now);
  const newLeft = Math.max(0, get('newPerDay') - t.n);
  const revCap = get('reviewsPerDay');
  return { due, fresh, today: t, newLeft, revCap, revLeft: revCap === 0 ? Infinity : Math.max(0, revCap - t.r) };
}

export function buildQueue(deck, { batch = 'all', mode = 'smart', extraNew = 0 } = {}) {
  const now = Date.now(), P = state.progress;
  const cards = deck.filter((c) => inBatch(c, batch));
  const ahead = now + get('learnAhead') * MIN;
  const dueAll = cards.filter((c) => P[c.id] && !P[c.id][4] && P[c.id][1] <= ahead);
  const freshAll = cards.filter((c) => !P[c.id]);
  const t = todayCounts(now);
  const revCap = get('reviewsPerDay');
  let q;
  if (mode === 'smart') {
    const revLeft = revCap === 0 ? Infinity : Math.max(0, revCap - t.r);
    const newLeft = Math.max(0, get('newPerDay') - t.n) + extraNew;
    const due = sortDue(dueAll, get('reviewOrder')).slice(0, revLeft === Infinity ? undefined : revLeft);
    const fresh = sortNew(freshAll, get('newOrder')).slice(0, newLeft);
    const m = get('mixNew');
    q = m === 'before' ? fresh.concat(due) : m === 'mixed' ? interleave(due, fresh) : due.concat(fresh);
  } else if (mode === 'new') {
    const n = (get('newPerDay') || 20) + extraNew;
    q = sortNew(freshAll, get('newOrder')).slice(0, n);
  } else if (mode === 'learning') {
    q = shuffle(cards.filter((c) => P[c.id] && !P[c.id][4] && P[c.id][0] < get('masteredBox')));
  } else { // all
    q = shuffle(cards.filter((c) => !(P[c.id] && P[c.id][4])));
  }
  return q;
}

/* ---------- ввод ответа ---------- */
function norm(s) {
  return String(s).toLowerCase().replace(/[’`]/g, "'").replace(/[^\p{L}\p{N}' -]/gu, '').replace(/\s+/g, ' ').trim();
}
/** 'ok' | 'close' | 'bad' */
export function checkTyped(input, answer, mode) {
  const a = norm(input);
  if (!a) return 'bad';
  const variants = String(answer).split('/').map(norm).filter(Boolean);
  if (variants.some((b) => a === b)) return 'ok';
  if (mode === 'tolerant' && variants.some((b) => b.length >= 4 && lev(a, b) <= 1)) return 'close';
  return 'bad';
}

/* ---------- статистика ---------- */
export function streak() {
  const has = (ts) => { const e = state.log[dayKey(ts)]; return !!e && (e[0] + e[1]) > 0; };
  let k = startOfDay(Date.now()), n = 0;
  if (!has(k)) k = addDays(k, -1);
  while (has(k) && n < 3650) { n++; k = addDays(k, -1); }
  return n;
}
export function forecast(deck, days = 7) {
  const sod = startOfDay(Date.now());
  const out = Array.from({ length: days }, (_, i) => ({ ts: addDays(sod, i), n: 0 }));
  let later = 0;
  for (const c of deck) {
    const p = state.progress[c.id];
    if (!p || p[4]) continue;
    let placed = false;
    for (let i = 0; i < days; i++) {
      if (p[1] < addDays(sod, i + 1)) { out[i].n++; placed = true; break; }
    }
    if (!placed) later++;
  }
  return { days: out, later };
}
export function accuracy(daysBack = 30) {
  let total = 0, ok = 0;
  const sod = startOfDay(Date.now());
  for (let i = 0; i < daysBack; i++) {
    const e = state.log[dayKey(addDays(sod, -i))];
    if (e) { total += e[0] + e[1]; ok += e[2]; }
  }
  return { total, pct: total ? Math.round(ok / total * 100) : null };
}
export function totalReviews() {
  let n = 0;
  for (const e of Object.values(state.log)) n += e[0] + e[1];
  return n;
}
