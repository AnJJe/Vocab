/* Интерфейс приложения. Данные карточек: data/deck.json, партии: data/meta.json. */
import { APP_VERSION } from './version.js';
import { $, $$, esc, escRe, hash, shuffle, plural } from './util.js';
import { GROUPS, SCHEMA, sanitize, parseIntervals } from './schema.js';
import * as store from './store.js';
import { state, get, setSetting } from './store.js';
import * as srs from './srs.js';

const DAY = 86400000;
let DECK = [], META = { batches: [] }, BY = {}, LATEST = 1;

const U = {
  tab: 'learn', batch: 'all', mode: 'smart', extraNew: 0,
  queue: [], cur: null, curDir: 'en', revealed: false, done: 0, typed: null, undo: null, cram: false,
  quiz: null, dirtyQueue: false, updateReady: false, deckNew: 0, snoozeBackup: 0,
  list: { q: '', status: 'all', sort: 'file', open: {} },
  openGroups: new Set(['sched'])
};

/* ====================== иконки ====================== */
const svg = (inner) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
const ICON = {
  learn: svg('<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>'),
  quiz: svg('<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>'),
  list: svg('<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>'),
  stats: svg('<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>'),
  settings: svg('<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>'),
  speak: svg('<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>'),
  undo: svg('<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>')
};
const TABS = [['learn', 'Учить'], ['quiz', 'Тест'], ['list', 'Список'], ['stats', 'Итоги'], ['settings', 'Настройки']];

/* ====================== озвучка ====================== */
let VOICES = [];
function loadVoices() {
  try { VOICES = (window.speechSynthesis.getVoices() || []).filter((v) => /^en/i.test(v.lang)); } catch (e) { VOICES = []; }
}
try { loadVoices(); window.speechSynthesis.addEventListener('voiceschanged', () => { loadVoices(); if (U.tab === 'settings') renderView(true); }); } catch (e) { /* нет озвучки */ }
function pickVoice() {
  const uri = get('voiceURI');
  if (uri) { const v = VOICES.find((x) => x.voiceURI === uri); if (v) return v; }
  const acc = get('accent').toLowerCase();
  const c = VOICES.filter((v) => v.lang.replace('_', '-').toLowerCase() === acc);
  return c.find((v) => /premium|enhanced|siri/i.test(v.name)) || c[0] || null;
}
function speak(text) {
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice();
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = get('accent');
    u.rate = get('speechRate');
    synth.speak(u);
  } catch (e) { /* ignore */ }
}
const speakBtn = (text, small) => '<button class="iconbtn' + (small ? ' sm' : '') + '" data-act="speak" data-arg="' + esc(text) + '" aria-label="Произнести" title="Произнести">' + ICON.speak + '</button>';

/* ====================== вспомогательное ====================== */
const POS = { n: 'сущ.', v: 'гл.', adj: 'прил.', adv: 'нареч.', prep: 'предл.', conj: 'союз', pron: 'мест.', phr: 'выражение', abbr: 'сокр.', pl: 'мн.ч.' };
/** Транскрипция: mode 'front' — видна под словом сразу, 'answer' — только когда ответ открыт. */
function ipaHTML(c, revealed) {
  const m = get('showIpa');
  if (!c.ipa || m === 'off' || (m === 'answer' && !revealed)) return '';
  return '<p class="ipa" lang="en-fonipa">/' + esc(c.ipa) + '/</p>';
}
function posRu(p) {
  if (!p) return '';
  if (p === 'phr v') return 'фраз. гл.';
  if (p === 'n pl') return 'сущ. (мн. ч.)';
  return p.split(/[\s\/]+/).map((t) => POS[t] || t).join(' / ');
}
function hl(text, w) {
  const first = (w || '').split(/[\s\/(]+/)[0] || '';
  if (first.length < 3) return esc(text);
  const stem = first.length > 5 ? first.slice(0, first.length - 2) : first.slice(0, first.length - 1);
  const re = new RegExp("(^|[^\\p{L}])(" + escRe(stem) + "[\\p{L}']*)", 'giu');
  let out = '', last = 0, m;
  while ((m = re.exec(text))) {
    const s = m.index + m[1].length;
    out += esc(text.slice(last, s)) + '<mark>' + esc(m[2]) + '</mark>';
    last = s + m[2].length;
  }
  return out + esc(text.slice(last));
}
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.hidden = true; }, ms);
}
function fmtDate(ts) {
  return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

/* ---------- диалоги ---------- */
function dialog(html) {
  const d = $('#dlg');
  d.innerHTML = html;
  d.onclose = null;
  if (!d.open) d.showModal();
  return d;
}
function closeDialog() { const d = $('#dlg'); if (d.open) d.close(); }
function confirmDialog(title, msg, okLabel = 'Да', danger = false) {
  return new Promise((resolve) => {
    const d = dialog('<h2>' + esc(title) + '</h2><p>' + esc(msg) + '</p><div class="btnrow"><button class="ghost" data-dlg="no">Отмена</button><button class="primary" ' + (danger ? 'style="background:var(--bad);color:#fff"' : '') + ' data-dlg="yes">' + esc(okLabel) + '</button></div>');
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    d.onclick = (e) => { const b = e.target.closest('[data-dlg]'); if (b) { fin(b.dataset.dlg === 'yes'); closeDialog(); } };
    d.onclose = () => fin(false);
  });
}

/* ====================== внешний вид ====================== */
function applyLook() {
  const root = document.documentElement;
  const th = get('theme');
  if (th === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', th);
  root.setAttribute('data-accent', get('accentColor'));
  root.setAttribute('data-motion', get('reduceMotion') ? 'off' : 'on');
  root.style.setProperty('--fs', String(get('fontScale') / 100));
}

/* ====================== данные ====================== */
async function fetchJSON(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(url + ': ' + r.status);
  return r.json();
}
async function loadDeck() {
  const [deck, meta] = await Promise.all([fetchJSON('data/deck.json'), fetchJSON('data/meta.json')]);
  DECK = deck; META = meta; BY = {};
  DECK.forEach((c, i) => { c.id = hash(c.k); c.ix = i; BY[c.id] = c; });
  LATEST = META.batches.reduce((m, b) => Math.max(m, b.n), 1);
  const prev = state.meta.deckCount || 0;
  if (prev && DECK.length > prev) U.deckNew = DECK.length - prev;
  store.setMeta({ deckCount: DECK.length });
}

/* ====================== шапка, баннеры, панель ====================== */
function renderTop() {
  let n = 0, l = 0, m = 0, s = 0;
  for (const c of DECK) {
    const st = srs.statusOf(c);
    if (st === 'new') n++; else if (st === 'learning') l++; else if (st === 'mastered') m++; else s++;
  }
  const t = Math.max(1, DECK.length - s);
  const last = META.batches[META.batches.length - 1];
  let h = '<div class="brand"><h1>Словарь английского</h1><p class="sub">' + DECK.length + ' ' + plural(DECK.length, 'карточка', 'карточки', 'карточек') + (last ? ' · обновлено ' + esc(last.date) : '') + '</p></div>';
  if (get('showStats')) {
    h += '<div class="stats"><div class="stat s-new"><b>' + n + '</b><span>новые</span></div><div class="stat s-learn"><b>' + l + '</b><span>учу</span></div><div class="stat s-done"><b>' + m + '</b><span>выучено</span></div></div>';
    h += '<div class="bar" aria-hidden="true"><i class="b-done" style="width:' + (m / t * 100) + '%"></i><i class="b-learn" style="width:' + (l / t * 100) + '%"></i></div>';
  }
  $('#top').innerHTML = h;
}
function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function isStandalone() { return !!navigator.standalone || window.matchMedia('(display-mode: standalone)').matches; }
function renderBanners() {
  let h = '';
  if (U.updateReady) h += '<div class="banner"><span class="txt">Вышла новая версия приложения.</span><button class="primary" data-act="reload">Обновить</button></div>';
  if (U.deckNew > 0) h += '<div class="banner"><span class="txt">Добавлено новых слов: <b>' + U.deckNew + '</b>.</span><button class="ghost" data-act="dismissnew">Ок</button></div>';
  const days = get('backupReminderDays');
  const started = Object.keys(state.progress).length > 0;
  const lastBackup = state.meta.lastExport || state.meta.installedAt || Date.now();
  if (days > 0 && started && Date.now() > U.snoozeBackup && Date.now() - lastBackup > days * DAY) {
    h += '<div class="banner warn"><span class="txt">Давно не сохраняли прогресс. Он хранится только на этом устройстве.</span><button class="primary" data-act="export">Сохранить</button><button class="ghost" data-act="snooze">Позже</button></div>';
  }
  if (isIOS() && !isStandalone() && !state.meta.hideInstall) {
    h += '<div class="banner"><span class="txt">Чтобы установить: «Поделиться» → «На экран Домой».</span><button class="ghost" data-act="hideinstall">Скрыть</button></div>';
  }
  $('#banners').innerHTML = h;
}
function renderTabbar() {
  const due = srs.summary(DECK, 'all').due;
  $('#tabbar').innerHTML = '<div class="in" role="tablist">' + TABS.map(([id, label]) =>
    '<button class="tab" role="tab" data-act="tab" data-arg="' + id + '" aria-selected="' + (U.tab === id) + '">' + ICON[id === 'learn' ? 'learn' : id] + '<span>' + label + '</span>' + (id === 'learn' && due > 0 ? '<span class="badge">' + (due > 99 ? '99+' : due) + '</span>' : '') + '</button>'
  ).join('') + '</div>';
}
function refreshChrome() { renderTop(); renderBanners(); renderTabbar(); }

/* ====================== детали карточки ====================== */
/* Структура ответа: значения по частям речи (у каждого пример) → выражения и фразовые глаголы → определения из словарей. */
function exampleList(c, items, o, word) {
  const hide = get('hideExampleTr') && !o.full;
  const sp = get('speakExamples');
  const w = word || c.w;
  return '<ul class="ex">' + items.map((x) =>
    '<li><div class="enrow"><span class="en">' + hl(x[0], w) + '</span>' + (sp ? speakBtn(x[0], true) : '') + '</div><span class="ru' + (hide ? ' blur' : '') + '">' + esc(x[1]) + '</span></li>').join('') + '</ul>';
}
function splitPos(p) { return p === 'n pl' || p === 'phr v' ? [p] : String(p || '').split(/[\s\/]+/).filter(Boolean); }
/** Значения карточки, сгруппированные по частям речи: главное значение первым в своей группе. */
function senseGroups(c, withOthers) {
  const groups = [];
  const find = (k) => groups.find((g) => g.p === k);
  const mainTokens = splitPos(c.p);
  const mainKey = c.p || '';
  groups.push({ p: mainKey, items: [{ main: true, t: c.t, e: c.e || [] }] });
  if (withOthers) {
    for (const x of (c.m || [])) {
      const k = mainTokens.includes(x.p) ? mainKey : x.p;
      let g = find(k);
      if (!g) { g = { p: k, items: [] }; groups.push(g); }
      g.items.push(x);
    }
  }
  return groups;
}
function sensesHTML(c, o) {
  const withOthers = o.full || get('showMeanings');
  const lim = o.full ? Infinity : (get('showExamples') === 'all' ? Infinity : parseInt(get('showExamples'), 10));
  const groups = senseGroups(c, withOthers);
  const multi = groups.length > 1 || (groups[0] && groups[0].items.length > 1);
  return '<div class="sec"><h3>' + (multi ? 'Значения' : 'Перевод') + '</h3>' + groups.map((g) =>
    '<div class="posgrp">' + (g.p ? '<div class="posh">' + esc(posRu(g.p)) + '</div>' : '') + '<div class="senses">' + g.items.map((x) => {
      const ex = x.main ? x.e.slice(0, lim) : (x.e || []).slice(0, o.full || get('showExamples') !== '0' ? Infinity : 0);
      return '<div class="sense' + (x.main ? ' main' : '') + '"><div class="st">' + (x.w ? '<span class="sw">' + esc(x.w) + '</span> — ' : '') + esc(x.t) + '</div>' + (ex.length ? exampleList(c, ex, o, x.w || c.w) : '') + '</div>';
    }).join('') + '</div></div>').join('') + '</div>';
}
function phrasesHTML(c, o) {
  const withEx = o.full || get('showPhraseExamples');
  return '<div class="sec"><h3>Выражения и фразовые глаголы</h3><div class="phrs">' + c.f.map((x) =>
    '<div class="phrase"><div class="pt"><b>' + esc(x.w) + '</b> — ' + esc(x.t) + '</div>' + (withEx && x.e && x.e.length ? exampleList(c, x.e, o, x.w) : '') + '</div>').join('') + '</div></div>';
}
/* Ссылки на словари: тексты Oxford/Cambridge/Merriam-Webster защищены авторским правом, поэтому приложение только ведёт на них. */
function dictLinks(w) {
  const q = encodeURIComponent(w);
  const L = [['Cambridge', 'https://dictionary.cambridge.org/search/english/direct/?q=' + q], ['Oxford', 'https://www.oxfordlearnersdictionaries.com/search/english/?q=' + q], ['Merriam-Webster', 'https://www.merriam-webster.com/dictionary/' + q], ['Wiktionary', 'https://en.wiktionary.org/wiki/' + q]];
  return '<p class="dlinks">Открыть в словаре: ' + L.map((x) => '<a href="' + x[1] + '" target="_blank" rel="noopener noreferrer">' + x[0] + '</a>').join(' · ') + '</p>';
}
const SRC_NAME = { wn: 'WordNet 3.0 (Принстонский университет)', wikt: 'Wiktionary (CC BY-SA)' };
function defsHTML(c, o) {
  const per = o.full ? 3 : (parseInt(get('defsPerPos'), 10) || 2);
  const seenPos = [], count = {};
  const rows = [];
  for (const x of (c.df || [])) {
    if ((count[x.p] = (count[x.p] || 0) + 1) > per) continue;
    if (!seenPos.includes(x.p)) seenPos.push(x.p);
    rows.push(x);
  }
  const links = (o.full || get('dictLinks')) ? dictLinks(c.w) : '';
  if (!rows.length && !links) return '';
  const body = seenPos.map((p) => '<div class="posgrp"><div class="posh">' + esc(posRu(p)) + '</div><ul class="defs">' + rows.filter((x) => x.p === p).map((x) =>
    '<li>' + (x.l ? '<i class="dl">' + esc(x.l) + ':</i> ' : '') + esc(x.d) + '</li>').join('') + '</ul></div>').join('');
  const srcs = [...new Set(rows.map((x) => x.s))].map((k) => SRC_NAME[k] || k).join(', ');
  return '<div class="sec"><h3>Определения (английский)</h3>' + body + (srcs ? '<p class="src">Источник: ' + esc(srcs) + '. Тексты даны дословно.</p>' : '') + links + '</div>';
}
/** o.head — показать шапку ответа; o.full — игнорировать настройки видимости блоков (справочный вид). */
function detail(c, dir, o = {}) {
  let h = '';
  if (o.head) {
    h += '<div class="ans-head"><div class="tr-main">' + esc(dir === 'ru' ? c.w : c.t) + '</div>';
    if (dir === 'ru') h += '<div class="ans-w">' + (c.p ? '<span class="chip">' + esc(posRu(c.p)) + '</span>' : '') + speakBtn(c.w) + '</div>' + ipaHTML(c, true);
    else if (get('showIpa') === 'answer') h += ipaHTML(c, true);
    if (o.typed) h += '<div class="typed"><span class="chip ' + o.typed.res + '">' + ({ ok: 'Верно', close: 'Почти верно', bad: 'Неверно' }[o.typed.res]) + '</span> Вы ввели: ' + esc(o.typed.val || '—') + '</div>';
    h += '</div>';
  }
  h += sensesHTML(c, o);
  let extras = '';
  if ((o.full || get('showPhrases')) && c.f && c.f.length) extras += phrasesHTML(c, o);
  const dm = o.full ? 'show' : get('showDefinitions');
  if (dm !== 'off') {
    const d = defsHTML(c, o);
    if (d) extras += dm === 'collapsed' ? '<details class="more defmore"><summary>Определения из словаря</summary><div>' + d + '</div></details>' : d;
  }
  if (extras) h += (!o.full && get('collapseExtras')) ? '<details class="more"><summary>Ещё: выражения и определения</summary><div>' + extras + '</div></details>' : extras;
  if ((o.full || get('showNotes')) && c.n) h += '<div class="note">' + esc(c.n) + '</div>';
  return h;
}

/* ====================== УЧИТЬ ====================== */
function dirChoice() {
  const d = get('direction');
  return d === 'mixed' ? (Math.random() < 0.5 ? 'en' : 'ru') : d;
}
function buildQueue() {
  U.cram = U.mode === 'learning' || U.mode === 'all';
  U.queue = srs.buildQueue(DECK, { batch: U.batch, mode: U.mode, extraNew: U.extraNew });
  U.done = 0; U.undo = null; U.dirtyQueue = false;
  next();
}
function next() {
  U.cur = U.queue.length ? U.queue[0] : null;
  U.revealed = false; U.typed = null; U.curDir = dirChoice();
  if (U.cur && get('autoSpeak') === 'front' && U.curDir === 'en') speak(U.cur.w);
}
function ctlHTML() {
  const d = get('direction');
  let h = '<div class="ctl"><div class="seg" role="group" aria-label="Направление">' +
    [['en', 'EN→RU'], ['ru', 'RU→EN'], ['mixed', 'Микс']].map(([v, l]) => '<button data-act="dir" data-arg="' + v + '" aria-pressed="' + (d === v) + '">' + l + '</button>').join('') + '</div>';
  h += '<select id="mode" aria-label="Что показывать">' + [['smart', 'Повторение и новые'], ['new', 'Только новые'], ['learning', 'Всё, что учу'], ['all', 'Все подряд']].map(([v, l]) => '<option value="' + v + '"' + (U.mode === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>';
  if (META.batches.length > 1) h += '<select id="batch" aria-label="Партия"><option value="all">Все партии</option>' + META.batches.map((b) => '<option value="' + b.n + '"' + (String(U.batch) === String(b.n) ? ' selected' : '') + '>Партия ' + b.n + ' · ' + esc(b.date) + '</option>').join('') + '</select>';
  return h + '</div>';
}
function stageHTML() {
  const c = U.cur;
  const t = srs.todayCounts();
  if (!c) {
    const sm = srs.summary(DECK, U.batch);
    const more = Math.max(get('newPerDay'), 10);
    return '<div class="empty"><h2>' + (U.done ? 'Сессия закончена' : 'На сегодня всё') + '</h2><p>' + (U.done ? 'Разобрано карточек: ' + U.done + '. ' : '') + 'Сегодня: новых ' + t.n + ', повторений ' + t.r + '.' + (sm.fresh ? ' Не виденных слов осталось: ' + sm.fresh + '.' : '') + '</p><div class="row-btns">' + (sm.fresh ? '<button class="primary" data-act="morenew">Ещё ' + Math.min(more, sm.fresh) + ' новых</button>' : '') + '<button class="ghost" data-act="allmode">Повторить всё подряд</button></div></div>';
  }
  const dir = U.curDir;
  const isNew = c.b === LATEST && META.batches.length > 1;
  const seen = !!state.progress[c.id];
  let h = '<div class="qline"><span>В очереди: ' + U.queue.length + ' · сегодня: ' + t.n + ' нов., ' + t.r + ' повт.</span>' + (U.undo ? '<button class="linkbtn" data-act="undo">↶ Отменить ответ</button>' : '') + '</div>';
  if (U.cram) h += '<p class="hint" style="margin:0">Режим повторения: расписание сдвигается только у карточек, которым уже пора.</p>';
  h += '<article class="card"><div class="card-top">' + (isNew ? '<span class="chip new">новая партия</span>' : '') + (seen ? '' : '<span class="chip">не видели</span>') + '<span class="grow"></span>' + (dir === 'en' ? speakBtn(c.w) : '') + '</div><div class="rule"></div>';
  h += '<div class="prompt"><div class="word' + (dir === 'ru' ? ' tr' : '') + '">' + esc(dir === 'en' ? c.w : c.t) + '</div>';
  if (dir === 'en') h += ipaHTML(c, false);
  if (get('showPos') && c.p) h += '<p class="hint">' + esc(posRu(c.p)) + '</p>';
  if (dir === 'en' && get('frontContext') === 'example' && c.e && c.e[0]) h += '<p class="ctxline">' + hl(c.e[0][0], c.w) + '</p>';
  h += '</div>';
  const typing = dir === 'ru' && get('typing') !== 'off';
  if (!U.revealed) {
    if (typing) {
      h += '<div class="typebox"><input id="typed" type="text" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Введите по-английски" aria-label="Ответ"><button class="primary" data-act="submit">Проверить</button></div><div class="reveal" style="padding-top:0"><button class="linkbtn" data-act="reveal">Не знаю, показать ответ</button></div>';
    } else {
      h += '<div class="reveal"><button class="primary" data-act="reveal">Показать ответ</button></div><p class="hint" style="text-align:center;margin:-.25rem 0 1rem">Пробел — показать ответ</p>';
    }
    h += '</article>';
  } else {
    h += '<div class="answer">' + detail(c, dir, { head: true, typed: U.typed }) + '<div class="miniacts"><button class="linkbtn" data-act="suspendcur">Отложить карточку</button><button class="linkbtn" data-act="knowncur">Считать выученной</button></div></div>';
    const keys = get('easyButton') ? [['again', 'Не помню', '1'], ['hard', 'С трудом', '2'], ['good', 'Знаю', '3'], ['easy', 'Легко', '4']] : [['again', 'Не помню', '1'], ['hard', 'С трудом', '2'], ['good', 'Знаю', '3']];
    h += '<div class="actions" style="--n:' + keys.length + '">' + keys.map(([g, l, k]) => '<button class="btn ' + g + '" data-act="grade" data-arg="' + g + '">' + l + '<small>' + srs.previewLabel(c, g) + ' · ' + k + '</small></button>').join('') + '</div></article>';
  }
  return h;
}
function renderLearn() {
  $('#view').innerHTML = ctlHTML() + '<div id="stage" style="display:flex;flex-direction:column;gap:.6rem;margin-top:.75rem">' + stageHTML() + '</div>';
}
function renderStage() {
  const st = $('#stage');
  if (st) st.innerHTML = stageHTML();
  refreshChrome();
  const ti = $('#typed'); if (ti) ti.focus({ preventScroll: true });
}
function reveal(typed) {
  if (!U.cur || U.revealed) return;
  U.revealed = true; U.typed = typed || null;
  if (get('autoSpeak') === 'back') speak(U.cur.w);
  renderStage();
}
function answer(g) {
  const c = U.cur;
  if (!c || !U.revealed) return;
  const u = srs.applyGrade(c, g, { cram: U.cram });
  U.undo = Object.assign(u, { queue: U.queue.slice(), done: U.done, cur: c, dir: U.curDir });
  U.queue.shift(); U.done++;
  const off = get('againOffset');
  if (g === 'again' && off > 0) { U.queue.splice(Math.min(off, U.queue.length), 0, c); U.done--; }
  next(); renderStage();
}
function undo() {
  const u = U.undo;
  if (!u) return;
  srs.revertGrade(u);
  U.queue = u.queue; U.done = u.done; U.cur = u.cur; U.curDir = u.dir; U.revealed = true; U.typed = null; U.undo = null;
  renderStage();
}
function submitTyped() {
  const inp = $('#typed');
  if (!inp || !U.cur) return;
  const val = inp.value;
  reveal({ val, res: srs.checkTyped(val, U.cur.w, get('typing')) });
}
function removeCurrent(msg) {
  U.queue.shift(); next(); U.undo = null; renderStage(); toast(msg);
}

/* ====================== ТЕСТ ====================== */
function startQuiz() {
  const now = Date.now(), src = get('quizSource');
  const cards = DECK.filter((c) => srs.inBatch(c, U.batch) && srs.statusOf(c) !== 'suspended');
  let pool;
  if (src === 'learning') pool = shuffle(cards.filter((c) => srs.statusOf(c) === 'learning'));
  else if (src === 'new') pool = shuffle(cards.filter((c) => srs.statusOf(c) === 'new'));
  else if (src === 'all') pool = shuffle(cards);
  else {
    const isDue = (c) => state.progress[c.id] && state.progress[c.id][1] <= now;
    const due = cards.filter(isDue), rest = cards.filter((c) => !isDue(c));
    pool = shuffle(due).concat(shuffle(rest.filter((c) => srs.statusOf(c) === 'learning')), shuffle(rest.filter((c) => srs.statusOf(c) === 'new')), shuffle(rest.filter((c) => srs.statusOf(c) === 'mastered')));
  }
  const items = shuffle(pool.slice(0, get('quizLength'))).map((c) => ({ c, dir: dirChoice() }));
  U.quiz = { items, i: 0, score: 0, picked: null, wrong: [], opts: null };
  makeOpts();
}
const qLabel = (c, dir) => dir === 'en' ? c.t : c.w;
function makeOpts() {
  const q = U.quiz, it = q.items[q.i];
  if (!it) { q.opts = null; return; }
  const { c, dir } = it, want = get('quizOptions') - 1;
  const same = get('quizSamePos') ? DECK.filter((x) => x.k !== c.k && x.p === c.p && qLabel(x, dir) !== qLabel(c, dir)) : [];
  const rest = DECK.filter((x) => x.k !== c.k && qLabel(x, dir) !== qLabel(c, dir));
  const picks = [], seen = new Set([qLabel(c, dir)]);
  for (const x of shuffle(same).concat(shuffle(rest))) {
    if (picks.length >= want) break;
    const l = qLabel(x, dir);
    if (!seen.has(l)) { seen.add(l); picks.push(x); }
  }
  q.opts = shuffle([c].concat(picks));
}
function quizHTML() {
  const q = U.quiz;
  if (!q) {
    const d = get('direction');
    return '<div class="empty"><h2>Тест</h2><p>Выберите правильный перевод из вариантов. Длину раунда, число вариантов и источник слов можно изменить в настройках.</p><div class="seg" role="group" aria-label="Направление">' + [['en', 'EN→RU'], ['ru', 'RU→EN'], ['mixed', 'Микс']].map(([v, l]) => '<button data-act="dir" data-arg="' + v + '" aria-pressed="' + (d === v) + '">' + l + '</button>').join('') + '</div><button class="primary" data-act="qstart">Начать тест</button></div>';
  }
  if (!q.items.length) return '<div class="empty"><h2>Нет подходящих слов</h2><p>В выбранном источнике сейчас пусто. Измените источник в настройках теста.</p><button class="ghost" data-act="qreset">Назад</button></div>';
  if (q.i >= q.items.length) {
    return '<div class="empty"><h2>Результат: ' + q.score + ' из ' + q.items.length + '</h2>' + (q.wrong.length ? '<p>Над этими словами стоит поработать:</p><ul class="result-list">' + q.wrong.map((c) => '<li><b>' + esc(c.w) + '</b> — ' + esc(c.t) + '</li>').join('') + '</ul>' : '<p>Без ошибок.</p>') + '<div class="row-btns"><button class="primary" data-act="qstart">Ещё раунд</button><button class="ghost" data-act="tocards">К карточкам</button></div></div>';
  }
  const it = q.items[q.i], c = it.c, dir = it.dir, answered = q.picked !== null;
  let h = '<div class="qline"><span>Вопрос ' + (q.i + 1) + ' из ' + q.items.length + '</span><span>Верно: ' + q.score + '</span></div><article class="card" style="margin-top:.5rem"><div class="card-top"><span class="grow"></span>' + (dir === 'en' ? speakBtn(c.w) : '') + '</div><div class="rule"></div><div class="prompt"><div class="word' + (dir === 'ru' ? ' tr' : '') + '">' + esc(dir === 'en' ? c.w : c.t) + '</div>' + (dir === 'en' ? ipaHTML(c, answered) : '') + (get('showPos') && c.p ? '<p class="hint">' + esc(posRu(c.p)) + '</p>' : '') + '</div><div class="opts">';
  q.opts.forEach((o, ix) => {
    let cls = 'opt';
    if (answered) { if (o.k === c.k) cls += ' ok'; else if (o.k === q.picked) cls += ' no'; }
    h += '<button class="' + cls + '" data-act="qpick" data-arg="' + ix + '"' + (answered ? ' disabled' : '') + '><kbd>' + (ix + 1) + '</kbd><span>' + esc(qLabel(o, dir)) + '</span></button>';
  });
  h += '</div>';
  if (answered) h += '<div class="answer">' + detail(c, dir, {}) + '</div><div class="reveal"><button class="primary" data-act="qnext">' + (q.i + 1 < q.items.length ? 'Дальше' : 'Результат') + ' · Enter</button></div>';
  return h + '</article>';
}
function qPick(ix) {
  const q = U.quiz;
  if (!q || q.picked !== null || q.i >= q.items.length) return;
  const it = q.items[q.i], o = q.opts[ix];
  if (!o) return;
  q.picked = o.k;
  const ok = o.k === it.c.k;
  if (ok) q.score++; else q.wrong.push(it.c);
  const pr = state.progress[it.c.id];
  if (get('quizAffectsSrs') && pr && !pr[4]) { srs.applyGrade(it.c, ok ? 'good' : 'again', { cram: true }); U.dirtyQueue = true; }
  renderView(); refreshChrome();
}
function qNext() {
  const q = U.quiz;
  if (!q || q.picked === null) return;
  q.i++; q.picked = null; makeOpts(); renderView();
}

/* ====================== СПИСОК ====================== */
function listCards() {
  const L = U.list, q = L.q.trim().toLowerCase();
  const r = DECK.filter((c) => {
    if (!srs.inBatch(c, U.batch)) return false;
    if (L.status !== 'all' && srs.statusOf(c) !== L.status) return false;
    if (!q) return true;
    const hay = [c.w, c.o || '', c.t, c.ot || ''].concat((c.m || []).map((x) => (x.w || '') + ' ' + x.t), (c.f || []).map((x) => x.w + ' ' + x.t), (c.e || []).map((x) => x[0])).join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  });
  if (L.sort === 'alpha') r.sort((a, b) => a.w.localeCompare(b.w));
  else if (L.sort === 'due') r.sort((a, b) => ((state.progress[a.id] || [0, 9e15])[1]) - ((state.progress[b.id] || [0, 9e15])[1]));
  else if (L.sort === 'newest') r.sort((a, b) => b.b - a.b || a.ix - b.ix);
  return r;
}
const STATUS_RU = { new: 'новая', learning: 'учу', mastered: 'выучена', suspended: 'отложена' };
function cardMeta(c) {
  const p = state.progress[c.id];
  if (!p) return 'Ещё не изучалась.';
  const parts = ['Ступень ' + p[0], 'интервал ' + srs.fmtSpan(p[6] || 0), p[1] <= Date.now() ? 'повтор: уже пора' : 'повтор: ' + fmtDate(p[1]), 'ответов: ' + p[2]];
  if (p[5]) parts.push('забыта раз: ' + p[5]);
  return parts.join(' · ');
}
function listRows() {
  const r = listCards();
  if (!r.length) return '<div class="empty"><p>Ничего не найдено.</p></div>';
  return '<p class="sub" style="margin:0 .15rem .5rem">Найдено: ' + r.length + '</p><div class="list">' + r.map((c) => {
    const open = !!U.list.open[c.id], st = srs.statusOf(c);
    let h = '<div class="lrow"><button class="lhead" data-act="row" data-arg="' + c.id + '" aria-expanded="' + open + '"><span class="dot ' + st + '" title="' + STATUS_RU[st] + '"></span><span class="w">' + esc(c.w) + '</span><span class="t">' + esc(c.t) + '</span></button>';
    if (open) {
      h += '<div class="ldetail"><div class="ans-w"><span class="chip">' + esc(posRu(c.p) || '—') + '</span><span class="chip">' + STATUS_RU[st] + '</span><span class="chip">партия ' + c.b + '</span>' + speakBtn(c.w) + '</div>' + (c.ipa && get('showIpa') !== 'off' ? '<p class="ipa left">/' + esc(c.ipa) + '/</p>' : '');
      h += detail(c, 'en', { full: true }) + '<p class="meta">' + esc(cardMeta(c)) + '</p><div class="miniacts">' +
        (st === 'suspended' ? '<button class="ghost" data-act="ca" data-arg="unsuspend:' + c.id + '">Вернуть в обучение</button>' : '<button class="ghost" data-act="ca" data-arg="suspend:' + c.id + '">Отложить</button>') +
        '<button class="ghost" data-act="ca" data-arg="known:' + c.id + '">Считать выученной</button>' +
        (state.progress[c.id] ? '<button class="ghost danger" data-act="ca" data-arg="reset:' + c.id + '">Сбросить прогресс</button>' : '') + '</div></div>';
    }
    return h + '</div>';
  }).join('') + '</div>';
}
function listHTML() {
  const L = U.list;
  return '<div class="ctl"><input type="search" id="q" placeholder="Поиск: слово, перевод, пример" value="' + esc(L.q) + '" aria-label="Поиск" autocapitalize="off" autocorrect="off"><select id="lst" aria-label="Статус">' + [['all', 'Все'], ['new', 'Новые'], ['learning', 'Учу'], ['mastered', 'Выучено'], ['suspended', 'Отложенные']].map(([v, l]) => '<option value="' + v + '"' + (L.status === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select><select id="lso" aria-label="Порядок">' + [['file', 'Как в файле'], ['alpha', 'По алфавиту'], ['due', 'По сроку повтора'], ['newest', 'Свежие партии']].map(([v, l]) => '<option value="' + v + '"' + (L.sort === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></div><div id="lres" style="margin-top:.75rem">' + listRows() + '</div>';
}
async function cardAction(spec) {
  const [act, id] = spec.split(':');
  const c = BY[id];
  if (!c) return;
  if (act === 'suspend') { srs.suspend(c); toast('Карточка отложена'); }
  else if (act === 'unsuspend') { srs.unsuspend(c); toast('Карточка вернулась в обучение'); }
  else if (act === 'known') { srs.markKnown(c); toast('Отмечена выученной'); }
  else if (act === 'reset') {
    if (!(await confirmDialog('Сбросить прогресс карточки?', 'Слово «' + c.w + '» снова станет новым.', 'Сбросить', true))) return;
    srs.resetCard(c); toast('Прогресс сброшен');
  }
  U.dirtyQueue = true; refreshChrome();
  $('#lres').innerHTML = listRows();
}

/* ====================== ИТОГИ ====================== */
function statsHTML() {
  const t = srs.todayCounts(), acc = srs.accuracy(30), fc = srs.forecast(DECK, 7), iv = srs.intervals();
  const max = Math.max(1, ...fc.days.map((d) => d.n));
  const counts = { new: 0, suspended: 0 }, boxes = {};
  for (const c of DECK) {
    const p = state.progress[c.id];
    if (!p) counts.new++; else if (p[4]) counts.suspended++; else boxes[p[0]] = (boxes[p[0]] || 0) + 1;
  }
  const rows = [['Новые', counts.new]];
  const maxBox = Math.max(iv.length, ...Object.keys(boxes).map(Number));
  for (let b = 0; b <= maxBox; b++) if (boxes[b] || b <= iv.length) rows.push([b === 0 ? 'Начало / забытые' : 'Ступень ' + b, boxes[b] || 0]);
  if (counts.suspended) rows.push(['Отложены', counts.suspended]);
  const rmax = Math.max(1, ...rows.map((r) => r[1]));
  const dn = (ts, i) => i === 0 ? 'сегодня' : i === 1 ? 'завтра' : new Date(ts).toLocaleDateString('ru-RU', { weekday: 'short' });
  const s = srs.streak();
  return '<div class="panel"><h3>Сегодня</h3><div class="kpis"><div class="kpi"><b>' + t.n + '<small style="font-size:.9rem;color:var(--muted)"> / ' + (get('newPerDay') || '—') + '</small></b><span>новых слов</span></div><div class="kpi"><b>' + t.r + '</b><span>повторений</span></div><div class="kpi"><b>' + s + '</b><span>' + plural(s, 'день подряд', 'дня подряд', 'дней подряд') + '</span></div><div class="kpi"><b>' + (acc.pct == null ? '—' : acc.pct + '%') + '</b><span>верных за 30 дней</span></div></div></div>' +
    '<div class="panel"><h3>Прогноз повторений</h3><div class="fc">' + fc.days.map((d, i) => '<div class="col"><b>' + d.n + '</b><i style="height:' + Math.max(2, d.n / max * 70) + '%"></i><span>' + dn(d.ts, i) + '</span></div>').join('') + '</div>' + (fc.later ? '<p class="meta" style="margin:0">Позже, чем через неделю: ' + fc.later + '</p>' : '') + '<p class="meta" style="margin:0">В «сегодня» входят и просроченные.</p></div>' +
    '<div class="panel"><h3>По ступеням</h3><div class="dist">' + rows.map((r) => '<div class="r"><span>' + esc(r[0]) + '</span><div class="tr"><i style="width:' + (r[1] / rmax * 100) + '%"></i></div><b>' + r[1] + '</b></div>').join('') + '</div></div>' +
    '<p class="foot">Всего ответов: ' + srs.totalReviews() + '</p>';
}

/* ====================== НАСТРОЙКИ ====================== */
function controlHTML(def) {
  const v = get(def.key), id = 'set-' + def.key;
  switch (def.type) {
    case 'toggle':
      return '<label class="sw"><input type="checkbox" id="' + id + '" data-set="' + def.key + '"' + (v ? ' checked' : '') + ' aria-label="' + esc(def.label) + '"><i></i></label>';
    case 'select':
      return '<select id="' + id + '" data-set="' + def.key + '">' + def.options.map((o) => '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(v) ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') + '</select>';
    case 'number':
      return '<input type="number" id="' + id + '" data-set="' + def.key + '" value="' + esc(v) + '" min="' + def.min + '" max="' + def.max + '" step="' + (def.step || 1) + '" inputmode="decimal">';
    case 'range':
      return '<div class="rng"><input type="range" id="' + id + '" data-set="' + def.key + '" data-fmt="1" value="' + esc(v) + '" min="' + def.min + '" max="' + def.max + '" step="' + def.step + '"><output id="' + id + '-o">' + esc(def.fmt ? def.fmt(v) : v) + '</output></div>';
    case 'text':
      return '<input type="text" id="' + id + '" data-set="' + def.key + '" value="' + esc(v) + '" autocapitalize="off" autocorrect="off" spellcheck="false"><div class="err" id="' + id + '-e" hidden></div>';
    case 'voice':
      return '<select id="' + id + '" data-set="' + def.key + '"><option value="">Авто</option>' + VOICES.map((x) => '<option value="' + esc(x.voiceURI) + '"' + (x.voiceURI === v ? ' selected' : '') + '>' + esc(x.name + ' (' + x.lang + ')') + '</option>').join('') + '</select>';
    default: return '';
  }
}
function settingHTML(def) {
  if (def.showIf && !def.showIf(state.settings)) return '';
  const inline = def.type === 'toggle' || def.type === 'number';
  const id = 'set-' + def.key;
  return '<div class="setting"><div class="' + (inline ? 'row' : '') + '"><label class="lbl" for="' + id + '">' + esc(def.label) + '</label>' + (inline ? controlHTML(def) : '') + '</div>' + (inline ? '' : controlHTML(def)) + '<p class="help">' + esc(def.help) + '</p></div>';
}
function settingsHTML() {
  let h = '';
  for (const g of GROUPS) {
    const items = SCHEMA.filter((s) => s.group === g.id);
    h += '<details class="grp" data-grp="' + g.id + '"' + (U.openGroups.has(g.id) ? ' open' : '') + '><summary><b>' + esc(g.title) + '</b><span>' + esc(g.desc) + '</span></summary>' + items.map(settingHTML).join('');
    if (g.id === 'backup') {
      h += '<div class="btnrow"><button class="primary" data-act="export">Сохранить прогресс</button><button class="ghost" data-act="import">Загрузить прогресс</button></div><div class="setting"><p class="help">Файл содержит прогресс всех карточек, журнал занятий и настройки. Перенос на другое устройство: сохраните здесь, загрузите там. Прогресс из первой версии (артефакт Claude) тоже можно загрузить сюда.</p></div>';
    }
    h += '</details>';
  }
  const last = META.batches[META.batches.length - 1];
  const persisted = state.meta.persist === 'yes' ? 'включено' : state.meta.persist === 'no' ? 'не подтверждено системой' : 'недоступно';
  h += '<details class="grp" data-grp="about"' + (U.openGroups.has('about') ? ' open' : '') + '><summary><b>О приложении и данные</b><span>Версия, обновления, сброс.</span></summary><div class="setting"><div class="about"><span>Версия приложения: ' + esc(APP_VERSION) + '</span><span>Карточек: ' + DECK.length + ' · партий: ' + META.batches.length + (last ? ' · последняя: ' + esc(last.date) : '') + '</span><span>Постоянное хранилище: ' + persisted + '</span></div><p class="help">Новые слова и новые версии приложения подтягиваются сами при открытии с интернетом. Кнопка ниже делает это сразу.</p><p class="help">Английские определения слов — из WordNet 3.0 © Princeton University (дословно). Тексты Oxford, Cambridge и Merriam-Webster не копируются, на них только ссылки. Лицензии: файл NOTICE.md в репозитории.</p></div><div class="btnrow"><button class="ghost" data-act="checkupdate">Проверить обновления</button><button class="ghost" data-act="resetsettings">Сбросить настройки</button><button class="ghost danger" data-act="resetprogress">Сбросить весь прогресс</button></div></details>';
  return h;
}
function onSettingChange(el) {
  const key = el.dataset.set;
  const def = SCHEMA.find((d) => d.key === key);
  if (!def) return;
  let val;
  if (def.type === 'toggle') val = el.checked; else val = el.value;
  if (def.type === 'text' && key === 'intervals' && !parseIntervals(val).length) {
    const e = $('#set-' + key + '-e');
    if (e) { e.hidden = false; e.textContent = 'Введите положительные числа через запятую, например: 1, 3, 7, 14.'; }
    return;
  }
  setSetting(key, val);
  if (key === 'speechRate') speak('Hello, this is a test.');
  applyLook();
  U.dirtyQueue = true;
  if (key === 'quizOptions' || key === 'quizLength' || key === 'quizSource' || key === 'quizSamePos') U.quiz = null;
  if (def.type === 'number' || def.type === 'text' || key === 'easyButton' || def.showIf) { const y = window.scrollY; renderView(true); window.scrollTo(0, y); }
  refreshChrome();
}

/* ====================== сохранение / загрузка ====================== */
function exportDialog() {
  const json = JSON.stringify(store.exportData(), null, 1);
  const d = dialog('<h2>Сохранить прогресс</h2><p>Скопируйте текст или сохраните файл. Храните его в iCloud, «Файлах» или отправьте себе.</p><textarea id="exp" readonly aria-label="Данные прогресса"></textarea><div class="btnrow"><button class="ghost" data-dlg="close">Закрыть</button><button class="ghost" data-dlg="copy">Скопировать</button><button class="ghost" data-dlg="download">Скачать файл</button>' + (navigator.canShare ? '<button class="primary" data-dlg="share">Поделиться файлом</button>' : '') + '</div>');
  $('#exp').value = json;
  const name = 'vocab-progress-' + new Date().toISOString().slice(0, 10) + '.json';
  const done = () => { store.setMeta({ lastExport: Date.now() }); renderBanners(); };
  d.onclick = async (e) => {
    const b = e.target.closest('[data-dlg]'); if (!b) return;
    const a = b.dataset.dlg;
    if (a === 'close') closeDialog();
    else if (a === 'copy') {
      try { await navigator.clipboard.writeText(json); toast('Скопировано'); done(); } catch (er) { $('#exp').select(); toast('Выделено. Нажмите «Копировать» в меню iOS.'); }
    } else if (a === 'download') {
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const l = document.createElement('a'); l.href = url; l.download = name; document.body.appendChild(l); l.click(); l.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000); done();
    } else if (a === 'share') {
      try {
        const f = new File([json], name, { type: 'application/json' });
        if (navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: 'Прогресс словаря' }); done(); }
        else toast('Это устройство не умеет делиться файлами. Используйте «Скопировать».');
      } catch (er) { /* отменено */ }
    }
  };
}
function importDialog() {
  const d = dialog('<h2>Загрузить прогресс</h2><p>Вставьте сохранённый текст или выберите файл.</p><textarea id="imp" placeholder="{ ... }" aria-label="Данные прогресса"></textarea><div style="margin:.6rem 0"><input type="file" id="impfile" accept=".json,application/json,text/plain"></div><label class="chk"><input type="checkbox" id="imprep"> Заменить текущий прогресс (иначе объединить: побеждает более свежий ответ)</label><div class="err" id="imperr" hidden></div><div class="btnrow"><button class="ghost" data-dlg="close">Отмена</button><button class="primary" data-dlg="go">Загрузить</button></div>');
  $('#impfile').onchange = async (e) => { const f = e.target.files[0]; if (f) $('#imp').value = await f.text(); };
  d.onclick = async (e) => {
    const b = e.target.closest('[data-dlg]'); if (!b) return;
    if (b.dataset.dlg === 'close') { closeDialog(); return; }
    try {
      const r = store.importData($('#imp').value, $('#imprep').checked);
      closeDialog(); applyLook(); U.dirtyQueue = true; U.quiz = null; renderView(true); refreshChrome();
      toast('Загружено карточек: ' + r.cards + (r.settings ? ', настройки применены' : ''));
    } catch (er) { const x = $('#imperr'); x.hidden = false; x.textContent = er.message; }
  };
}

/* ====================== обновления ====================== */
let swReg = null;
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  let had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (had) { U.updateReady = true; renderBanners(); }
    had = true;
  });
  navigator.serviceWorker.register('sw.js').then((reg) => { swReg = reg; }).catch(() => { /* офлайн-режим недоступен */ });
}
let lastSoft = Date.now();
async function softCheck() {
  if (Date.now() - lastSoft < 30 * 60000) return;
  lastSoft = Date.now();
  try {
    if (swReg) swReg.update();
    const deck = await fetchJSON('data/deck.json');
    if (deck.length !== DECK.length) { U.deckNew = Math.max(0, deck.length - DECK.length); U.updateReady = true; renderBanners(); }
  } catch (e) { /* нет сети */ }
}
async function checkUpdate() {
  toast('Проверяю…', 6000);
  try {
    if (swReg) await swReg.update();
    const deck = await fetchJSON('data/deck.json');
    if (deck.length !== DECK.length) { toast('Найдены обновления, перезапуск…'); setTimeout(() => location.reload(), 900); }
    else toast('Установлена последняя версия');
  } catch (e) { toast('Нет связи с сервером. Приложение работает офлайн.'); }
}

/* ====================== маршрутизация ====================== */
function renderView(keepQueue) {
  const v = $('#view');
  if (U.tab === 'learn') { if (!keepQueue && U.dirtyQueue) buildQueue(); renderLearn(); }
  else if (U.tab === 'quiz') v.innerHTML = quizHTML();
  else if (U.tab === 'list') v.innerHTML = listHTML();
  else if (U.tab === 'stats') v.innerHTML = statsHTML();
  else v.innerHTML = settingsHTML();
}
function setTab(t) {
  U.tab = t;
  if (t === 'quiz' && U.quiz && U.quiz.i >= U.quiz.items.length) U.quiz = null;
  if (t === 'learn' && U.dirtyQueue) buildQueue();
  renderView(); refreshChrome();
  window.scrollTo(0, 0);
}

/* ====================== события ====================== */
const ACT = {
  tab: (a) => setTab(a),
  dir: (a) => { setSetting('direction', a); if (U.tab === 'learn') { next(); renderView(true); } else renderView(); },
  reveal: () => reveal(),
  submit: () => submitTyped(),
  grade: (a) => answer(a),
  undo: () => undo(),
  speak: (a) => speak(a),
  suspendcur: () => { if (U.cur) { srs.suspend(U.cur); removeCurrent('Карточка отложена. Вернуть можно в разделе «Список».'); } },
  knowncur: () => { if (U.cur) { srs.markKnown(U.cur); removeCurrent('Отмечена выученной'); } },
  morenew: () => { U.extraNew += Math.max(get('newPerDay'), 10); U.mode = 'smart'; buildQueue(); renderView(true); refreshChrome(); },
  allmode: () => { U.mode = 'all'; buildQueue(); renderView(true); },
  qstart: () => { startQuiz(); renderView(); },
  qreset: () => { U.quiz = null; renderView(); },
  qpick: (a) => qPick(+a),
  qnext: () => qNext(),
  tocards: () => { U.quiz = null; setTab('learn'); },
  row: (a) => { U.list.open[a] = !U.list.open[a]; $('#lres').innerHTML = listRows(); },
  ca: (a) => cardAction(a),
  export: () => exportDialog(),
  import: () => importDialog(),
  snooze: () => { U.snoozeBackup = Date.now() + 3 * DAY; renderBanners(); },
  reload: () => location.reload(),
  dismissnew: () => { U.deckNew = 0; renderBanners(); },
  hideinstall: () => { store.setMeta({ hideInstall: true }); renderBanners(); },
  checkupdate: () => checkUpdate(),
  resetsettings: async () => { if (await confirmDialog('Сбросить настройки?', 'Все параметры вернутся к значениям по умолчанию. Прогресс карточек не изменится.', 'Сбросить')) { store.resetSettings(); applyLook(); U.dirtyQueue = true; U.quiz = null; renderView(true); refreshChrome(); toast('Настройки сброшены'); } },
  resetprogress: async () => { if (await confirmDialog('Сбросить весь прогресс?', 'Все карточки снова станут новыми, журнал занятий очистится. Сначала можно сохранить копию в разделе «Резервные копии».', 'Сбросить всё', true)) { store.resetAllProgress(); U.dirtyQueue = true; U.quiz = null; renderView(true); refreshChrome(); toast('Прогресс сброшен'); } }
};

document.addEventListener('click', (e) => {
  const blur = e.target.closest('.ru.blur');
  if (blur) { blur.classList.remove('blur'); return; }
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const fn = ACT[t.dataset.act];
  if (fn) fn(t.dataset.arg, t, e);
});
document.addEventListener('change', (e) => {
  const el = e.target, id = el.id;
  if (el.dataset && el.dataset.set) { onSettingChange(el); return; }
  if (id === 'mode') { U.mode = el.value; U.extraNew = 0; buildQueue(); renderView(true); refreshChrome(); }
  else if (id === 'batch') { U.batch = el.value; U.extraNew = 0; U.quiz = null; buildQueue(); renderView(true); refreshChrome(); }
  else if (id === 'lst') { U.list.status = el.value; $('#lres').innerHTML = listRows(); }
  else if (id === 'lso') { U.list.sort = el.value; $('#lres').innerHTML = listRows(); }
});
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'q') { U.list.q = el.value; $('#lres').innerHTML = listRows(); }
  else if (el.dataset && el.dataset.fmt) {
    const def = SCHEMA.find((d) => d.key === el.dataset.set), o = $('#' + el.id + '-o');
    if (def && o) o.textContent = def.fmt ? def.fmt(parseFloat(el.value)) : el.value;
  }
});
document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (d && d.matches && d.matches('details.grp')) { if (d.open) U.openGroups.add(d.dataset.grp); else U.openGroups.delete(d.dataset.grp); }
}, true);
document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (tag === 'input' && e.target.id === 'typed' && e.key === 'Enter') { e.preventDefault(); submitTyped(); return; }
  if (tag === 'input' || tag === 'select' || tag === 'textarea' || $('#dlg').open) return;
  if (U.tab === 'learn' && U.cur) {
    if (!U.revealed && (e.key === ' ' || e.key === 'Enter') && tag !== 'button') { e.preventDefault(); reveal(); }
    else if (U.revealed) {
      const map = get('easyButton') ? { 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' } : { 1: 'again', 2: 'hard', 3: 'good' };
      if (map[e.key]) answer(map[e.key]);
    }
  } else if (U.tab === 'quiz' && U.quiz && U.quiz.i < U.quiz.items.length) {
    if (U.quiz.picked === null && /^[1-6]$/.test(e.key)) qPick(+e.key - 1);
    else if (e.key === 'Enter' && U.quiz.picked !== null && tag !== 'button') { e.preventDefault(); qNext(); }
  }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { softCheck(); renderBanners(); renderTabbar(); } });

/* ====================== запуск ====================== */
async function boot() {
  store.load();
  applyLook();
  $('#view').innerHTML = '<div class="empty"><p>Загрузка…</p></div>';
  try { await loadDeck(); }
  catch (e) {
    $('#view').innerHTML = '<div class="empty"><h2>Не удалось загрузить колоду</h2><p>Проверьте соединение и попробуйте ещё раз. Если приложение уже открывалось раньше, оно должно запускаться и без сети.</p><button class="primary" onclick="location.reload()">Повторить</button></div>';
    return;
  }
  buildQueue();
  refreshChrome(); renderView(true);
  registerSW();
  store.requestPersist().then((r) => store.setMeta({ persist: r }));
}
boot();
// для отладки и автотестов
window.__vocab = { U, state, srs, get DECK() { return DECK; } };
