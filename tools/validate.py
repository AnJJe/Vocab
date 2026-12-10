#!/usr/bin/env python3
"""Проверяет целостность данных и файлов приложения. Запускайте перед каждым коммитом.

    python3 tools/validate.py [--warnings]

Код возврата 0 — всё в порядке (предупреждения не считаются ошибкой), 1 — есть ошибки.
"""
import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C  # noqa: E402
import wn_defs as W  # noqa: E402
import ipa as I  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--warnings', action='store_true', help='печатать все предупреждения')
    ap.add_argument('--no-wn', action='store_true', help='не сверять определения с WordNet и транскрипцию с CMUdict (без интернета и nltk)')
    args = ap.parse_args()
    errors, warnings = [], []

    try:
        deck = C.load_deck()
        meta = C.load_meta()
    except (OSError, ValueError) as e:
        print('ОШИБКА: не удалось прочитать data/deck.json или data/meta.json: %s' % e)
        return 1
    if not isinstance(deck, list):
        print('ОШИБКА: data/deck.json должен быть списком')
        return 1

    batches = meta.get('batches', [])
    nums = [b.get('n') for b in batches]
    if len(set(nums)) != len(nums) or nums != sorted(nums):
        errors.append('data/meta.json: номера партий должны быть уникальными и по возрастанию')
    counts = {}
    seen_k, seen_id = {}, {}
    for c in deck:
        e, w = C.check_card(c, set(nums))
        errors += e
        warnings += w
        if isinstance(c, dict) and isinstance(c.get('k'), str):
            if c['k'] in seen_k:
                errors.append('повтор ключа k: %r' % c['k'])
            seen_k[c['k']] = 1
            i = C.card_id(c['k'])
            if i in seen_id and seen_id[i] != c['k']:
                errors.append('коллизия id %s: %r и %r' % (i, c['k'], seen_id[i]))
            seen_id[i] = c['k']
            counts[c.get('b')] = counts.get(c.get('b'), 0) + 1
    for b in batches:
        if counts.get(b.get('n'), 0) != b.get('count'):
            errors.append('партия %s: в meta.json count=%s, а карточек с b=%s в колоде %d' % (b.get('n'), b.get('count'), b.get('n'), counts.get(b.get('n'), 0)))

    # определения из WordNet должны совпадать со словарём дословно
    if not args.no_wn:
        wn_items = [(c, x) for c in deck if isinstance(c, dict) for x in c.get('df', []) if isinstance(x, dict) and x.get('s') == 'wn']
        if wn_items:
            if W.wordnet() is None:
                warnings.append('WordNet недоступен: определения df не сверены (установите nltk или запустите с --no-wn)')
            else:
                for c, x in wn_items:
                    if W.verify_item(c, x) is False:
                        errors.append('%r: определение не совпадает со словарём WordNet: %r' % (c.get('k'), x.get('d')))

    # транскрипция должна совпадать со словарём CMUdict
    if not args.no_wn:
        if I.load() is None:
            warnings.append('CMUdict недоступен: транскрипция не сверена (установите доступ в интернет или запустите с --no-wn)')
        else:
            no_ipa = []
            for c in deck:
                if not isinstance(c, dict) or not isinstance(c.get('w'), str):
                    continue
                r = I.variants(c['w'])
                if 'ipa' not in c:
                    if r:
                        errors.append('%r: нет транскрипции, а словарь её даёт: python3 tools/fetch_ipa.py' % c.get('k'))
                    else:
                        no_ipa.append(c['w'])
                elif not r:
                    warnings.append('%r: ipa задана, но слова нет ни в CMUdict, ни в tools/ipa_manual.json (добавьте в ipa_manual.json)' % c.get('k'))
                elif c['ipa'] not in r[0]:
                    errors.append('%r: ipa %r не совпадает со словарём (%s). Не правьте её вручную: python3 tools/fetch_ipa.py --key "%s" или tools/ipa_manual.json' % (c.get('k'), c['ipa'], ', '.join(r[0]), c.get('k')))
            if no_ipa:
                warnings.append('нет транскрипции (слов нет в CMUdict): ' + ', '.join(no_ipa[:20]))

    # алиасы
    for k, v in C.load_aliases().items():
        if k in seen_k:
            errors.append('data/aliases.json: %r есть и в колоде, и в алиасах' % k)
        if v is not None and v not in seen_k:
            errors.append('data/aliases.json: %r ссылается на несуществующую карточку %r' % (k, v))

    # файлы приложения
    def read(rel):
        with open(os.path.join(C.ROOT, rel), encoding='utf-8') as f:
            return f.read()
    try:
        sw = read('sw.js')
        ver_sw = re.search(r"const VERSION = '([^']+)'", sw)
        ver_js = re.search(r"APP_VERSION = '([^']+)'", read('js/version.js'))
        if not ver_sw or not ver_js:
            errors.append('не найдена версия в sw.js или js/version.js')
        elif not C.VERSION_RE.match(ver_js.group(1)):
            errors.append('версия %r должна быть в формате MAJOR.DICT.PATCH (три числа через точку)' % ver_js.group(1))
        elif ver_sw.group(1) != ver_js.group(1):
            errors.append('версии не совпадают: sw.js=%s, js/version.js=%s' % (ver_sw.group(1), ver_js.group(1)))
        shell = re.search(r'const SHELL = \[(.*?)\];', sw, re.S)
        if shell:
            for f in re.findall(r"'([^']+)'", shell.group(1)):
                if f != './' and not os.path.exists(os.path.join(C.ROOT, f)):
                    errors.append('sw.js: файл из SHELL не существует: %s' % f)
        mf = json.loads(read('manifest.webmanifest'))
        for ic in mf.get('icons', []):
            if not os.path.exists(os.path.join(C.ROOT, ic['src'])):
                errors.append('manifest: нет иконки %s' % ic['src'])
    except (OSError, ValueError) as e:
        errors.append('файлы приложения: %s' % e)

    print('Карточек: %d, партий: %d' % (len(deck), len(batches)))
    if warnings:
        print('Предупреждений: %d%s' % (len(warnings), '' if args.warnings else ' (--warnings, чтобы показать)'))
        if args.warnings:
            for w in warnings:
                print('  ! ' + w)
    if errors:
        print('ОШИБОК: %d' % len(errors))
        for e in errors[:60]:
            print('  ✗ ' + e)
        if len(errors) > 60:
            print('  ... и ещё %d' % (len(errors) - 60))
        return 1
    print('OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
