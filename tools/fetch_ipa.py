#!/usr/bin/env python3
"""Добавляет в карточки транскрипцию (поле ipa, IPA, американский вариант) из словаря CMUdict.

    python3 tools/fetch_ipa.py                   # только карточки без ipa
    python3 tools/fetch_ipa.py --refresh         # пересчитать у всех (после правки tools/ipa_manual.json или w)
    python3 tools/fetch_ipa.py --key "firm|твердый" --key ...
    python3 tools/fetch_ipa.py --dry-run

Транскрипция не сочиняется: запись берётся из CMUdict и переводится в IPA (tools/ipa.py). Для слов, которых там нет,
сначала смотрится tools/ipa_manual.json, затем слово с обычным окончанием (-s, -ed, -ing ...) от слова из словаря.
Если ничего не нашлось, поля ipa не будет: добавьте слово в tools/ipa_manual.json и запустите команду снова.
Первый запуск скачивает словарь (~1 МБ) в tools/.cache/ (нужен интернет).
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C  # noqa: E402
import ipa as I  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--refresh', action='store_true')
    ap.add_argument('--key', action='append', default=[])
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    if I.load() is None:
        print('Словарь CMUdict недоступен: транскрипция не добавлена.')
        return 1
    deck = C.load_deck()
    keys = {k.strip().lower() for k in args.key}
    changed, missing, derived = 0, [], []
    for c in deck:
        if keys and c['k'] not in keys:
            continue
        if 'ipa' in c and not args.refresh and not keys:
            continue
        r = I.variants(c['w'])
        if not r:
            missing.append(c['w'])
            if 'ipa' in c and args.refresh:
                del c['ipa']
                changed += 1
            continue
        if r[1] == 'derived':
            derived.append('%s [%s]' % (c['w'], r[0][0]))
        if c.get('ipa') != r[0][0]:
            c['ipa'] = r[0][0]
            changed += 1
    for i, c in enumerate(deck):
        deck[i] = {k: c[k] for k in C.CARD_ORDER if k in c}
    print('Обновлено карточек: %d. Нет транскрипции: %d.' % (changed, len(missing)))
    if missing:
        print('  нет в словаре (добавьте в tools/ipa_manual.json): ' + ', '.join(missing))
    if derived:
        print('  получены по основе слова (стоит бегло проверить): ' + ', '.join(derived))
    if not args.dry_run and changed:
        C.write_text(C.DECK, C.dump_deck(deck))
    return 0


if __name__ == '__main__':
    sys.exit(main())
