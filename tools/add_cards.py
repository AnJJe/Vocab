#!/usr/bin/env python3
"""Добавляет новые карточки в data/deck.json и создаёт запись партии в data/meta.json.

    python3 tools/add_cards.py cards.json --csv выгрузка.csv [--note "..."] [--date ГГГГ-ММ-ДД] [--dry-run]
    python3 tools/add_cards.py --alias "новый_k=>существующий_k" [--alias ...] [--ignore k]

cards.json — список карточек (формат в AGENTS.md) БЕЗ поля b. Поле k берётся из tmp/new_pairs.json дословно.
Поля o и ot (исходное написание «как в файле») добавляются автоматически, если слово или перевод вы исправили.
Всё или ничего: при любой ошибке файлы не меняются. Версию приложения (sw.js) менять НЕ нужно.

--alias "новый=>старый"  пара считается дубликатом существующей карточки и больше не будет предлагаться как новая.
--ignore k               пара сознательно пропущена (мусор), больше не предлагается.
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C  # noqa: E402
import wn_defs as W  # noqa: E402
import ipa as I  # noqa: E402


def fail(msgs):
    for m in msgs:
        print('ОШИБКА: ' + m)
    print('Ничего не записано.')
    sys.exit(1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('cards', nargs='?', help='JSON-файл с новыми карточками')
    ap.add_argument('--csv', help='исходный CSV: проверить, что каждый k действительно есть в выгрузке')
    ap.add_argument('--note', default='', help='заметка к партии (попадёт в data/meta.json)')
    ap.add_argument('--date', default=None, help='дата партии, по умолчанию сегодня')
    ap.add_argument('--alias', action='append', default=[], help='"новый_k=>существующий_k"')
    ap.add_argument('--ignore', action='append', default=[], help='k, который нужно пропускать')
    ap.add_argument('--no-defs', action='store_true', help='не добавлять определения из WordNet автоматически')
    ap.add_argument('--no-ipa', action='store_true', help='не добавлять транскрипцию из CMUdict автоматически')
    ap.add_argument('--no-version-bump', action='store_true', help='не поднимать вторую цифру версии приложения (по умолчанию после добавления карточек она растёт)')
    ap.add_argument('--dry-run', action='store_true', help='только проверить, ничего не писать')
    args = ap.parse_args()
    if not args.cards and not args.alias and not args.ignore:
        ap.error('нужен файл с карточками или --alias / --ignore')

    deck = C.load_deck()
    meta = C.load_meta()
    aliases = C.load_aliases()
    deck_keys = {c['k'] for c in deck}
    errors = []

    # --- алиасы
    for a in args.alias:
        if '=>' not in a:
            errors.append('--alias ожидает "новый=>старый": %r' % a)
            continue
        new_k, old_k = [x.strip().lower() for x in a.split('=>', 1)]
        if old_k not in deck_keys:
            errors.append('--alias: существующего k нет в колоде: %r' % old_k)
        elif new_k in deck_keys:
            errors.append('--alias: %r уже есть в колоде как карточка' % new_k)
        else:
            aliases[new_k] = old_k
    for k in args.ignore:
        k = k.strip().lower()
        if k in deck_keys:
            errors.append('--ignore: %r уже есть в колоде как карточка' % k)
        else:
            aliases[k] = None

    # --- карточки
    new_cards = []
    csv_keys = None
    if args.csv:
        pairs, _ = C.parse_csv(args.csv)
        csv_keys = {p['k'] for p in pairs}
    if args.cards:
        with open(args.cards, encoding='utf-8') as f:
            data = json.load(f)
        if isinstance(data, dict):
            data = data.get('cards', [])
        if not isinstance(data, list) or not data:
            fail(['в файле карточек нужен непустой список'])
        batch = max([b['n'] for b in meta['batches']] + [0]) + 1
        nums = {b['n'] for b in meta['batches']} | {batch}
        seen = set()
        for c in data:
            if not isinstance(c, dict):
                errors.append('элемент списка не объект: %r' % (c,))
                continue
            c = dict(c)
            k = c.get('k')
            if not isinstance(k, str):
                errors.append('у карточки нет k: %r' % (c.get('w'),))
                continue
            if k in deck_keys:
                errors.append('%r уже есть в колоде' % k)
                continue
            if k in aliases:
                errors.append('%r помечен как алиас/игнор в data/aliases.json' % k)
                continue
            if k in seen:
                errors.append('%r повторяется в файле карточек' % k)
                continue
            if csv_keys is not None and k not in csv_keys:
                errors.append('%r не найден в CSV: k нужно копировать из tmp/new_pairs.json без изменений' % k)
                continue
            seen.add(k)
            c.pop('b', None)
            c['b'] = batch
            en_raw, ru_raw = k.split('|', 1) if '|' in k else (k, '')
            if 'o' not in c and isinstance(c.get('w'), str) and en_raw != c['w'].lower():
                c['o'] = en_raw
            if 'ot' not in c and isinstance(c.get('t'), str) and ru_raw != c['t'].lower():
                c['ot'] = ru_raw
            # единый порядок полей, как в существующих карточках
            if 'df' not in c and not args.no_defs:
                got = W.definitions_for(c['w'], C.pos_tokens_of(c), 3) if isinstance(c.get('w'), str) and isinstance(c.get('p'), str) else None
                if got:
                    c['df'] = got
                elif got is None:
                    print('предупреждение: WordNet недоступен, определения для %r не добавлены (python3 tools/fetch_defs.py)' % k)
            if 'ipa' not in c and not args.no_ipa and isinstance(c.get('w'), str):
                got_ipa = I.variants(c['w'])
                if got_ipa:
                    c['ipa'] = got_ipa[0][0]
                else:
                    print('предупреждение: для %r нет транскрипции в CMUdict; добавьте слово в tools/ipa_manual.json (если уверены в произношении)' % c['w'])
            c = {key: c[key] for key in C.CARD_ORDER if key in c}
            err, warn = C.check_card(c, nums)
            errors.extend(err)
            for item in c.get('df', []) if isinstance(c.get('df'), list) else []:
                if isinstance(item, dict) and item.get('s') == 'wn' and W.verify_item(c, item) is False:
                    errors.append('%r: определение не найдено в WordNet дословно: %r (не печатайте определения сами: python3 tools/fetch_defs.py)' % (k, item.get('d')))
            for w in warn:
                print('предупреждение: ' + w)
            new_cards.append(c)
        ids = {C.card_id(x['k']): x['k'] for x in deck}
        for c in new_cards:
            i = C.card_id(c['k'])
            if i in ids:
                errors.append('коллизия id %s: %r и %r' % (i, c['k'], ids[i]))
            ids[i] = c['k']
    if errors:
        fail(errors)

    if new_cards:
        meta['batches'].append({'n': batch, 'date': args.date or C.today(), 'count': len(new_cards), 'note': args.note or 'Импорт из Google Translate'})
        deck = deck + new_cards

    if args.dry_run:
        print('Проверка пройдена. Было бы добавлено карточек: %d, записей в алиасах: %d.' % (len(new_cards), len(args.alias) + len(args.ignore)))
        return 0
    if new_cards:
        C.write_text(C.DECK, C.dump_deck(deck))
        C.write_text(C.META, C.dump_meta(meta))
        if not args.no_version_bump:
            print('Версия приложения: %s -> %s' % (C.read_version(), C.bump_version('dict')))
    if args.alias or args.ignore:
        C.write_text(C.ALIASES, C.dump_aliases(aliases))
    print('Готово. Добавлено карточек: %d%s. Всего в колоде: %d.' % (len(new_cards), ' (партия %d)' % batch if new_cards else '', len(deck)))
    print('Дальше: python3 tools/validate.py, затем git add -A && git commit && git push.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
