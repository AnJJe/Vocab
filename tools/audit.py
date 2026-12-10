#!/usr/bin/env python3
"""Отчёт о качестве колоды: чего не хватает карточкам и что стоит доработать.

    python3 tools/audit.py                 # сводка
    python3 tools/audit.py --list thin     # список карточек по пункту (см. ниже)

Пункты для --list:
  single     только одно значение (нет других переводов)
  thin       слово многозначное по WordNet, а в карточке мало значений этой части речи
  posgap     у слова есть заметная часть речи по WordNet, которой нет в карточке
  phrase-ex  у карточки есть выражения без примеров
  nodefs     нет определений (в WordNet нет статьи или их не добавили)
  fewphr     меньше 2 выражений/фразовых глаголов
"""
import argparse
import collections
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C  # noqa: E402
import wn_defs as W  # noqa: E402

WPOS = {'n': 'n', 'n pl': 'n', 'v': 'v', 'phr v': 'v', 'adj': 'a', 'adv': 'r'}


def wn_stats(wn, word):
    """{pos: (частота, число значений с ненулевой частотой)} для слова (с приведением формы)."""
    res = {}
    w = word.lower()
    if ' ' in w:
        return res
    for pos in ('n', 'v', 'a', 'r'):
        cnt, attested = 0, 0
        seen = set()
        for lem in {w, wn.morphy(w, pos) or w}:
            for s in wn.synsets(lem, pos):
                if s.name() in seen:
                    continue
                seen.add(s.name())
                c = sum(l.count() for l in s.lemmas() if l.name().lower() == lem)
                cnt += c
                attested += 1 if c else 0
        if cnt or seen:
            res[pos] = (cnt, attested)
    return res


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--list', choices=['single', 'thin', 'posgap', 'phrase-ex', 'nodefs', 'fewphr'])
    args = ap.parse_args()
    deck = C.load_deck()
    wn = W.wordnet()

    lists = collections.defaultdict(list)
    sens_hist = collections.Counter()
    groups_hist = collections.Counter()
    phr_total = phr_ex = 0
    for c in deck:
        toks = C.pos_tokens_of(c)
        n_senses = 1 + len(c.get('m', []))
        sens_hist[n_senses] += 1
        groups_hist[len(toks)] += 1
        if not c.get('m'):
            lists['single'].append(c['k'])
        phr_total += len(c.get('f', []))
        phr_ex += sum(1 for x in c.get('f', []) if x.get('e'))
        if any(not x.get('e') for x in c.get('f', [])):
            lists['phrase-ex'].append(c['k'])
        if len(c.get('f', [])) < 2:
            lists['fewphr'].append(c['k'])
        if not c.get('df'):
            lists['nodefs'].append(c['k'])
        if wn is not None:
            have = {WPOS.get(t) for t in toks if t in WPOS}
            st = wn_stats(wn, c['w'])
            tot = sum(v[0] for v in st.values())
            for pos, (cnt, att) in st.items():
                if tot and cnt >= 5 and cnt / tot >= 0.25 and pos not in have:
                    lists['posgap'].append(c['k'] + '   (+%s)' % pos)
                ours = sum(1 for t in [c['p']] + [x['p'] for x in c.get('m', [])] if WPOS.get(t) == pos and True)
                if pos in have and att >= 4 and ours <= 1 and cnt >= 5:
                    lists['thin'].append('%s   (%s: в словаре %d значений, у нас %d)' % (c['k'], pos, att, ours))

    if args.list:
        for x in lists[args.list]:
            print(x)
        print('Всего: %d' % len(lists[args.list]))
        return 0

    n = len(deck)
    print('Карточек: %d' % n)
    print('Значений на карточку (главное + другие): ' + ', '.join('%d: %d' % (k, v) for k, v in sorted(sens_hist.items())))
    print('Частей речи на карточку: ' + ', '.join('%d: %d' % (k, v) for k, v in sorted(groups_hist.items())))
    print('Выражений всего: %d, из них с примером: %d' % (phr_total, phr_ex))
    print('С определениями: %d из %d' % (n - len(lists['nodefs']), n))
    print('С транскрипцией: %d из %d' % (sum(1 for c in deck if c.get('ipa')), n))
    print()
    for key, title in (('single', 'только одно значение'), ('thin', 'многозначные, но значений мало'),
                       ('posgap', 'нет заметной части речи'), ('phrase-ex', 'выражения без примеров'),
                       ('fewphr', 'меньше 2 выражений'), ('nodefs', 'нет определений')):
        print('%-34s %d   (python3 tools/audit.py --list %s)' % (title, len(lists[key]), key))
    if wn is None:
        print('\nWordNet недоступен: пункты thin/posgap не посчитаны.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
