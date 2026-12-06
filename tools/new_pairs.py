#!/usr/bin/env python3
"""Находит в выгрузке Google Translate только НОВЫЕ пары «слово-перевод» (которых ещё нет в data/deck.json).

    python3 tools/new_pairs.py путь/к/файлу.csv [--out tmp/new_pairs.json]

Ничего не меняет в данных. Результат: сводка в консоль и JSON-файл со списком новых пар.
Пара считается известной, если её ключ k есть в data/deck.json или в data/aliases.json.
Ключ k = английский|русский из CSV в нижнем регистре, БЕЗ исправления опечаток.
"""
import argparse
import difflib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('csv', help='CSV-файл из Google Translate (полная выгрузка)')
    ap.add_argument('--out', default=os.path.join(C.ROOT, 'tmp', 'new_pairs.json'), help='куда записать JSON (по умолчанию tmp/new_pairs.json)')
    args = ap.parse_args()

    pairs, problems = C.parse_csv(args.csv)
    deck = C.load_deck()
    aliases = C.load_aliases()
    known = {c['k'] for c in deck} | set(aliases)

    by_word = {}
    for c in deck:
        by_word.setdefault(c['w'].lower(), []).append(c['k'])
        if 'o' in c:
            by_word.setdefault(c['o'].lower(), []).append(c['k'])
    words = sorted(by_word)

    seen, dups, new = set(), [], []
    for p in pairs:
        if p['k'] in seen:
            dups.append(p)
            continue
        seen.add(p['k'])
        if p['k'] in known:
            continue
        hints = []
        same = [k for k in by_word.get(p['en'].lower(), []) if k != p['k']]
        if same:
            hints.append('ТО ЖЕ СЛОВО уже есть в колоде (%s): новый перевод, ИСПРАВЛЕННАЯ ОПЕЧАТКА в переводе или новое значение. Решите: добавить как отдельную карточку или пропустить (--alias).' % '; '.join(sorted(set(same))))
        else:
            close = difflib.get_close_matches(p['en'].lower(), words, n=2, cutoff=0.86)
            if close:
                hints.append('ПОХОЖЕЕ слово в колоде: %s. Возможно, опечатка исправлена в Google Translate.' % ', '.join(close))
        new.append({'k': p['k'], 'en': p['en'], 'ru': p['ru'], 'row': p['row'], 'hints': hints})

    missing = sum(1 for c in deck if c['k'] not in seen)

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, 'w', encoding='utf-8') as f:
        json.dump({'csv_pairs': len(seen), 'deck_cards': len(deck), 'new': new}, f, ensure_ascii=False, indent=1)

    print('Строк в CSV: %d, уникальных пар: %d, карточек в колоде: %d' % (len(pairs), len(seen), len(deck)))
    print('НОВЫХ пар: %d' % len(new))
    for n in new:
        print('  строка %-4d %s' % (n['row'], n['k']))
        for h in n['hints']:
            print('      ! ' + h)
    if dups:
        print('Повторов внутри CSV (пропущены): %d' % len(dups))
    if missing:
        print('В колоде есть %d карточек, которых нет в этом CSV (удалены из Google Translate?). Карточки НЕ удаляются: прогресс важнее.' % missing)
    if problems:
        print('ПРОБЛЕМНЫЕ строки CSV (%d), разберитесь вручную:' % len(problems))
        for x in problems:
            print('  ' + x)
    print('Список записан в %s' % os.path.relpath(args.out, C.ROOT))
    return 0


if __name__ == '__main__':
    sys.exit(main())
