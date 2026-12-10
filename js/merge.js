/* Слияние прогресса между устройствами. Чистые функции без доступа к DOM и localStorage.
 *
 * ВАЖНО: тот же код (mergeInto, upd, validRec) продублирован в worker/index.js — сервер и приложение
 * должны сливать одинаково. Меняйте оба места вместе; worker/test.mjs это проверяет.
 *
 * Запись прогресса карточки — массив (описание в js/store.js). Поле [7] — время последнего изменения записи (мс),
 * его ставит store.touch(). У старых записей поля [7] нет, тогда берётся [3] (время последнего ответа).
 * Удаление карточки не стирает запись молча, а оставляет «надгробие» del[id] = время удаления, иначе при слиянии
 * удалённая запись вернулась бы с другого устройства.
 *
 * Правило: для каждой карточки побеждает то, что изменено позже; при равенстве — запись с большим числом ответов;
 * надгробие побеждает запись, если оно не старее неё. */

export const upd = (r) => (Array.isArray(r) ? (r[7] || r[3] || 0) : 0);

export function validRec(r) {
  if (!Array.isArray(r) || r.length < 4 || r.length > 12) return false;
  for (let i = 0; i < r.length; i++) { const x = r[i]; if (typeof x !== 'number' || !(x > -1e16 && x < 1e16)) return false; }
  return true;
}

/** Сливает b в a. Оба вида { progress: { id: запись }, del: { id: время } }; меняет a. Возвращает число затронутых карточек. */
export function mergeInto(a, b) {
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

/** Выбрасывает старые надгробия (старше ttl мс). */
export function pruneTomb(del, now = Date.now(), ttl = 400 * 86400000) {
  for (const id of Object.keys(del)) if (now - del[id] > ttl) delete del[id];
}
