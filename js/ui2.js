/* «Новый вид» (ui2). Включается настройкой newLook; стили лежат в css/ui2.css и действуют только при html[data-ui="2"].
 * Здесь то, чего нельзя сделать одними стилями: анимации смены раздела и карточки,
 * свайпы по карточке, закрытие листа жестом.
 *
 * Модуль не знает внутренностей app.js: он читает DOM (#view, #tabbar, #stage, кнопки с data-act) и сам «нажимает» на кнопки,
 * поэтому вся логика ответов остаётся в app.js. При выключенной настройке ничего не делает. */
import { get } from './store.js';

const root = document.documentElement;
const TAB_ORDER = ['learn', 'quiz', 'list', 'stats', 'settings'];
const SWIPE_AT = 96;               // сколько пикселей протянуть, чтобы свайп засчитался как ответ
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
const motionOK = () => root.getAttribute('data-motion') !== 'off' && !reduce.matches;

let on = false, started = false;
let lastTab = null, lastKey = null, lastRevealed = false, skipFx = false, slideTimer = 0;
const metaOrig = new Map();

/* ---------- включение / выключение ---------- */
export function apply(flag) {
  on = !!flag;
  if (on) root.setAttribute('data-ui', '2'); else root.removeAttribute('data-ui');
  themeColor();
  if (on) { start(); sync(); }
}
export const isOn = () => on;

/* Цвет верхней строки состояния в браузере подстраиваем под фон нового вида. */
function themeColor() {
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    if (!metaOrig.has(m)) metaOrig.set(m, m.getAttribute('content'));
    const dark = /dark/.test(m.getAttribute('media') || '');
    m.setAttribute('content', on ? (dark ? '#000000' : '#F2F2F7') : metaOrig.get(m));
  });
}

function start() {
  if (started) return;
  started = true;
  const mo = new MutationObserver(sync);
  const view = document.getElementById('view'), bar = document.getElementById('tabbar');
  if (view) mo.observe(view, { childList: true, subtree: true });
  if (bar) mo.observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });

  document.addEventListener('click', onSwallow, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('click', onRowClick, true);
  document.addEventListener('click', onSummaryClick, true);
  document.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  setupSheet();
}

/* ---------- анимации смены раздела и карточки (по изменениям DOM) ---------- */
const currentTab = () => { const b = document.querySelector('#tabbar .tab[aria-selected="true"]'); return b ? b.dataset.arg : null; };
function sync() {
  if (!on) return;
  const tab = currentTab();
  if (!tab) return;
  if (tab !== lastTab) {
    const prev = lastTab;
    lastTab = tab; lastKey = null; lastRevealed = false;
    root.setAttribute('data-tab', tab);
    if (prev) { skipFx = true; if (motionOK()) slide(TAB_ORDER.indexOf(tab) >= TAB_ORDER.indexOf(prev) ? 'fwd' : 'back'); }
  }
  if (tab === 'learn') cardFx('#stage .card');
  else if (tab === 'quiz') cardFx('#view .card');
}
function slide(dir) {
  const v = document.getElementById('view');
  if (!v) return;
  v.classList.remove('t-fwd', 't-back'); void v.offsetWidth; v.classList.add('t-' + dir);
  clearTimeout(slideTimer);
  slideTimer = setTimeout(() => v.classList.remove('t-fwd', 't-back'), 480);
}
/* «Ключ» карточки — её текст на лицевой стороне (или «Вопрос N из M» в тесте). Новый ключ — карточка сменилась,
 * тот же ключ и появился ответ — ответ открыли. */
function cardFx(cardSel) {
  const card = document.querySelector(cardSel);
  if (!card) { lastKey = null; lastRevealed = false; return; }
  const q = document.querySelector('#view .qline span');
  const key = (q ? q.textContent : '') + '|' + ((card.querySelector('.word') || {}).textContent || '');
  const rev = !!card.querySelector('.answer');
  if (skipFx) skipFx = false;
  else if (motionOK()) {
    if (key !== lastKey || (!rev && lastRevealed)) card.classList.add('fx-next');
    else if (rev && !lastRevealed) card.querySelector('.answer').classList.add('fx-reveal');
  }
  lastKey = key; lastRevealed = rev;
}

/* ---------- плавное раскрытие: блоки <details> и строки списка ----------
 * Анимируется только высота (у строк списка ещё прозрачность). Мягкая кривая без резкого старта; время зависит от пути.
 * Блок выше экрана анимируется только в пределах видимой части: всё, что ниже нижнего края экрана, меняется сразу и незаметно,
 * иначе высокий блок (около 2000 px) «пролетал» бы за пару кадров, а потом полсекунды дотягивался на 1-2 px за кадр.
 * Без движения (настройка или система) всё раскрывается сразу. */
const EASE = 'cubic-bezier(.25,.1,.25,1)';
const dur = (px) => Math.round(Math.min(440, Math.max(240, 220 + px * 0.32)));
const runs = new WeakMap();   // details -> { a, closing }

function onSummaryClick(e) {
  if (!on || !motionOK()) return;
  const sm = e.target.closest && e.target.closest('summary');
  const d = sm && sm.parentElement;
  if (!d || d.tagName !== 'DETAILS' || d.firstElementChild !== sm || !d.closest('#view')) return;
  e.preventDefault();                      // open переключаем сами, когда анимация готова
  const prev = runs.get(d);
  const rect = d.getBoundingClientRect();
  const from = rect.height;
  if (prev) prev.a.cancel();
  const opening = prev ? prev.closing : !d.open;
  d.style.overflow = 'hidden';
  if (opening) d.open = true;
  d.classList.toggle('ui2-closing', !opening);   // чтобы стрелка поворачивалась сразу, а не в конце
  // высота закрытого блока = высота заголовка (так не нужно открывать и закрывать блок только ради замера)
  const to = opening ? d.getBoundingClientRect().height : sm.getBoundingClientRect().height + (d.offsetHeight - d.clientHeight);
  const reach = Math.max(window.innerHeight - rect.top, 0) + 24;   // сколько блока вообще видно на экране
  let h0 = from, h1 = to;
  if (opening) h1 = Math.min(to, Math.max(reach, from + 120));
  else {
    const slack = Math.max(document.documentElement.scrollHeight - window.scrollY - window.innerHeight, 0);   // чтобы страница не «прыгала» у нижнего края
    h0 = Math.max(Math.min(from, Math.max(reach, to + 120)), from - slack, to);
  }
  const a = d.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: dur(Math.abs(h1 - h0)), easing: EASE, fill: 'forwards' });
  const st = { a, closing: !opening };
  runs.set(d, st);
  a.onfinish = () => {
    if (runs.get(d) !== st) return;
    runs.delete(d);
    if (!opening) d.open = false;
    d.classList.remove('ui2-closing');
    d.style.overflow = '';
    a.cancel();
  };
}

/* Список перерисовывается целиком, поэтому раскрытие строки анимируем вокруг щелчка: при закрытии сначала сворачиваем и только потом
 * отдаём щелчок приложению, при открытии играем анимацию на уже перерисованной строке. */
let rowBypass = false, rowOpenId = null;
function boxFrames(el, full) {
  const cs = getComputedStyle(el), h = el.getBoundingClientRect().height + 'px';
  const open = { height: h, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, borderTopWidth: cs.borderTopWidth, opacity: 1 };
  const shut = { height: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', opacity: 0 };
  return full ? [shut, open] : [open, shut];
}
function onRowClick(e) {
  if (!on || rowBypass) return;
  const b = e.target.closest && e.target.closest('#lres .lhead');
  if (!b) return;
  if (b._closing) { e.stopPropagation(); e.preventDefault(); return; }
  if (!motionOK()) return;
  const det = b.parentElement.querySelector('.ldetail');
  if (b.getAttribute('aria-expanded') === 'true' && det) {
    e.stopPropagation(); e.preventDefault();
    b._closing = true;
    b.setAttribute('aria-expanded', 'false');               // стрелка поворачивается сразу
    det.style.overflow = 'hidden';
    const a = det.animate(boxFrames(det, false), { duration: dur(det.getBoundingClientRect().height * 0.8), easing: EASE, fill: 'forwards' });
    a.onfinish = () => { rowBypass = true; try { b.click(); } finally { rowBypass = false; } };
  } else {
    rowOpenId = b.dataset.arg;
    requestAnimationFrame(playRowOpen);
  }
}
function playRowOpen() {
  const id = rowOpenId;
  rowOpenId = null;
  if (id == null) return;
  const b = document.querySelector('#lres .lhead[data-arg="' + CSS.escape(id) + '"]');
  const det = b && b.parentElement.querySelector('.ldetail');
  if (!det) return;
  b.classList.add('ui2-opening');                           // стрелка: поворот (см. css)
  det.style.overflow = 'hidden';
  const a = det.animate(boxFrames(det, true), { duration: dur(det.getBoundingClientRect().height), easing: EASE });
  a.onfinish = a.oncancel = () => { det.style.overflow = ''; };
}

/* ---------- касание лицевой стороны открывает ответ ---------- */
function onClick(e) {
  if (!on) return;
  const t = e.target;
  if (!t || !t.closest) return;
  const p = t.closest('#stage .card .prompt');
  if (p && !t.closest('button,a,input,select,textarea')) {
    const r = document.querySelector('#stage .reveal .primary[data-act="reveal"]');   // есть только до открытия ответа и не в режиме ввода
    if (r) r.click();
  }
}

/* ---------- свайп по карточке: вправо «Знаю», влево «Не помню» ---------- */
let drag = null, swallowUntil = 0;
function onSwallow(e) {
  if (Date.now() < swallowUntil) { e.stopPropagation(); e.preventDefault(); }
}
function onDown(e) {
  if (!on || !get('uiSwipe') || e.pointerType === 'mouse' || !e.isPrimary) return;
  const card = e.target.closest && e.target.closest('#stage .card');
  if (!card || !card.querySelector('.answer')) return;               // только когда ответ открыт
  if (e.target.closest('button,a,input,select,textarea,summary,.ru.blur')) return;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, lock: null, card, raf: 0, w: -1 };
}
function onMove(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.lock) {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
    drag.lock = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y';
    if (drag.lock === 'x') { drag.card.style.transition = 'none'; drag.card.style.willChange = 'transform'; }
  }
  if (drag.lock !== 'x') return;
  drag.dx = dx;
  if (!drag.raf) drag.raf = requestAnimationFrame(paintDrag);   // не чаще одного раза за кадр
}
function paintDrag() {
  const d = drag;
  if (!d) return;
  d.raf = 0;
  const c = d.card, dx = d.dx, good = dx > 0;
  c.style.transform = 'translate3d(' + dx + 'px,0,0) rotate(' + (dx / 30).toFixed(2) + 'deg)';
  const side = good ? 'good' : 'again';
  if (c.dataset.swipe !== side) { c.dataset.swipe = side; c.dataset.label = good ? 'Знаю' : 'Не помню'; }
  const w = Math.min(10, Math.round(Math.abs(dx) / SWIPE_AT * 10));   // 11 ступеней: не перерисовываем карточку на каждый пиксель
  if (d.w !== w) { d.w = w; c.style.setProperty('--sw', (w / 10).toString()); }
}
function onUp(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag; drag = null;
  if (d.raf) cancelAnimationFrame(d.raf);
  if (d.lock !== 'x') return;
  const c = d.card, good = d.dx > 0;
  swallowUntil = Date.now() + 120;
  if (Math.abs(d.dx) >= SWIPE_AT && e.type === 'pointerup') {
    c.style.transition = 'transform .26s cubic-bezier(.5,0,.9,.45),opacity .26s';
    c.style.transform = 'translate3d(' + (good ? 1 : -1) * window.innerWidth + 'px,0,0) rotate(' + (good ? 14 : -14) + 'deg)';
    c.style.opacity = '0';
    setTimeout(() => {
      if (!c.isConnected) return;
      const b = document.querySelector('#stage [data-act="grade"][data-arg="' + (good ? 'good' : 'again') + '"]');
      if (b) b.click();
    }, 210);
  } else {
    c.style.transition = 'transform .5s cubic-bezier(.3,1.4,.45,1),box-shadow .3s';
    c.style.transform = '';
    delete c.dataset.swipe; c.style.removeProperty('--sw');
    setTimeout(() => { c.style.transition = ''; c.style.willChange = ''; }, 520);
  }
}

/* ---------- лист снизу: закрытие касанием фона и жестом вниз за «ручку» ---------- */
function setupSheet() {
  const d = document.getElementById('dlg');
  if (!d) return;
  d.addEventListener('click', (e) => {
    if (!on || e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
  });
  let s = null;
  const narrow = window.matchMedia('(max-width:699px)');
  // touchmove с preventDefault вешаем только на время жеста за «ручку»: постоянный непассивный обработчик
  // заставлял бы браузер ждать JS при каждой прокрутке содержимого листа
  const move = (e) => {
    if (!s) return;
    s.dy = Math.max(0, e.touches[0].clientY - s.y);
    d.style.transform = 'translateY(' + s.dy + 'px)';
    if (e.cancelable) e.preventDefault();
  };
  d.addEventListener('touchstart', (e) => {
    if (!on || !narrow.matches || e.touches.length !== 1) return;
    const r = d.getBoundingClientRect(), t = e.touches[0];
    if (t.clientY - r.top > 44) return;
    s = { y: t.clientY, dy: 0 };
    d.style.transition = 'none';
    d.addEventListener('touchmove', move, { passive: false });
  }, { passive: true });
  const end = () => {
    d.removeEventListener('touchmove', move, { passive: false });
    if (!s) return;
    const dy = s.dy; s = null;
    if (dy > 90) {
      d.style.transition = 'transform .24s ease-in'; d.style.transform = 'translateY(100%)';
      setTimeout(() => { if (d.open) d.close(); d.style.transform = ''; d.style.transition = ''; }, 230);
    } else {
      d.style.transition = 'transform .45s cubic-bezier(.3,1.4,.45,1)'; d.style.transform = '';
      setTimeout(() => { d.style.transition = ''; }, 460);
    }
  };
  d.addEventListener('touchend', end);
  d.addEventListener('touchcancel', end);
}
