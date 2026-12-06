#!/usr/bin/env python3
"""Добавляет в карточки определения из WordNet 3.0 (поле df). Текст берётся из словаря дословно.

    python3 tools/fetch_defs.py                   # только карточки без df
    python3 tools/fetch_defs.py --refresh         # пересчитать df у всех (определения s="wikt", добавленные вручную, сохраняются)
    python3 tools/fetch_defs.py --key "call|звонить" --key ...   # конкретные карточки
    python3 tools/fetch_defs.py --dry-run

Определения хранятся по части речи (не больше --per-pos на каждую), в порядке частоты употребления по WordNet.
Если у слова в WordNet нет статьи (выражения, сленг, служебные слова), df не создаётся: определения не придумываются.
Первый запуск скачивает WordNet (~11 МБ) в tools/.cache/ (нужны интернет и `pip install nltk`).
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C  # noqa: E402
import wn_defs as W  # noqa: E402

ORDER = ['k', 'w', 't', 'p', 'e', 'm', 'f', 'df', 'b', 'o', 'ot', 'n']


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--refresh', action='store_true', help='пересчитать определения WordNet у всех выбранных карточек')
    ap.add_argument('--key', action='append', default=[], help='k карточки (можно несколько раз)')
    ap.add_argument('--per-pos', type=int, default=3, help='сколько определений хранить на часть речь (по умолчанию 3)')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    if W.wordnet() is None:
        print('WordNet недоступен: определения не добавлены. Установите nltk и проверьте доступ к GitHub.')
        return 1
    deck = C.load_deck()
    keys = {k.strip().lower() for k in args.key}
    changed = 0
    nothing = []
    for c in deck:
        if keys and c['k'] not in keys:
            continue
        manual = [x for x in c.get('df', []) if x.get('s') != W.SOURCE_CODE]
        if c.get('df') and not args.refresh and not keys:
            continue
        found = W.definitions_for(c['w'], C.pos_tokens_of(c), args.per_pos) or []
        new_df = found + manual
        if not new_df:
            nothing.append(c['w'])
            if 'df' in c and args.refresh:
                del c['df']
                changed += 1
            continue
        if c.get('df') != new_df:
            c['df'] = new_df
            changed += 1
    for i, c in enumerate(deck):
        deck[i] = {k: c[k] for k in ORDER if k in c}
    print('Обновлено карточек: %d. Без определений (в WordNet нет статьи): %d.' % (changed, len(nothing)))
    if nothing and len(nothing) <= 40:
        print('  ' + ', '.join(nothing))
    if args.dry_run:
        return 0
    if changed:
        C.write_text(C.DECK, C.dump_deck(deck))
    return 0


if __name__ == '__main__':
    sys.exit(main())
