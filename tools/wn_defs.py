"""Определения из WordNet 3.0 (Princeton University). Текст берётся из словаря дословно и НЕ генерируется.

Данные скачиваются один раз в tools/.cache/ (в git не попадают). Нужны: pip install nltk, доступ к GitHub.
Если данных нет и скачать не удалось, функции возвращают None, а скрипты печатают предупреждение.
"""
import os
import re
import sys
import urllib.request
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C  # noqa: E402

CACHE = os.path.join(C.ROOT, 'tools', '.cache', 'nltk_data')
URL = 'https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/corpora/wordnet.zip'
SOURCE_CODE = 'wn'

# наша часть речи -> часть речи WordNet (None: определяется поиском по всем)
POS_MAP = {'n': 'n', 'n pl': 'n', 'v': 'v', 'phr v': 'v', 'adj': 'a', 'adv': 'r', 'phr': None, 'abbr': 'skip',
           'prep': 'skip', 'conj': 'skip', 'pron': 'skip'}
# как часть речи записывается в определениях (df.p)
DEF_POS = {'n pl': 'n', 'phr v': 'v'}

_wn = None


def _download():
    print('Скачиваю WordNet 3.0 (один раз, ~11 МБ) ...', file=sys.stderr)
    os.makedirs(CACHE, mode=0o700, exist_ok=True)
    zpath = os.path.join(CACHE, 'wordnet.zip')
    urllib.request.urlretrieve(URL, zpath)  # учитывает HTTPS_PROXY из окружения
    old = os.umask(0o077)  # NLTK не читает данные из каталогов, доступных на запись другим
    try:
        os.makedirs(os.path.join(CACHE, 'corpora'), exist_ok=True)
        with zipfile.ZipFile(zpath) as z:
            z.extractall(os.path.join(CACHE, 'corpora'))
    finally:
        os.umask(old)
    os.remove(zpath)
    for d, ds, fs in os.walk(CACHE):
        os.chmod(d, 0o700)
        for f in fs:
            os.chmod(os.path.join(d, f), 0o600)


def wordnet(download=True):
    """Возвращает модуль nltk.corpus.wordnet или None, если WordNet недоступен."""
    global _wn
    if _wn is not None:
        return _wn or None
    try:
        import nltk  # noqa: F401
    except ImportError:
        print('Нет пакета nltk: pip install nltk', file=sys.stderr)
        _wn = False
        return None
    if not os.path.isdir(os.path.join(CACHE, 'corpora', 'wordnet')):
        if not download:
            _wn = False
            return None
        try:
            _download()
        except Exception as e:  # noqa: BLE001
            print('Не удалось скачать WordNet: %s' % e, file=sys.stderr)
            _wn = False
            return None
    import nltk
    nltk.data.path.insert(0, CACHE)
    try:
        from nltk.corpus import wordnet as wn
        wn.ensure_loaded()
    except Exception as e:  # noqa: BLE001
        print('WordNet не загрузился: %s' % e, file=sys.stderr)
        _wn = False
        return None
    _wn = wn
    return wn


def clean_def(s):
    """Убирает служебные хвосты WordNet («; ;», ссылки на авторов) и приводит обратные кавычки к обычным."""
    parts = [p.strip() for p in s.split(';')]
    parts = [p for p in parts if p and not p.startswith('-')]
    t = '; '.join(parts)
    return re.sub(r"`([^`']*)'", r'‘\1’', t)


def _lemmas(wn, word, wpos):
    forms = []
    base = word.strip().lower()
    forms.append(base.replace(' ', '_'))
    if ' ' not in base and wpos:
        m = wn.morphy(base, wpos)
        if m and m not in forms:
            forms.append(m)
    return forms


def _synsets(wn, word, wpos):
    seen, out = set(), []
    for lem in _lemmas(wn, word, wpos):
        for s in wn.synsets(lem, pos=wpos):
            if s.name() not in seen:
                seen.add(s.name())
                out.append((lem, s))
    return out


def all_definitions(word, pos_token):
    """Множество всех определений WordNet (очищенных) для слова и части речи. None, если WordNet недоступен."""
    wn = wordnet()
    if wn is None:
        return None
    wpos = POS_MAP.get(pos_token, 'skip')
    if wpos == 'skip':
        return set()
    res = set()
    for p in ([wpos] if wpos else ['n', 'v', 'a', 'r']):
        for _, s in _synsets(wn, word, p):
            res.add(clean_def(s.definition()))
    return res


def definitions_for(word, pos_tokens, per_pos=3):
    """Определения для слова по частям речи карточки. Возвращает список {p, d, s[, l]} или None, если WordNet недоступен."""
    wn = wordnet()
    if wn is None:
        return None
    out, done = [], set()
    for tok in pos_tokens:
        wpos = POS_MAP.get(tok, 'skip')
        if wpos == 'skip':
            continue
        for p in ([wpos] if wpos else ['n', 'v', 'a', 'r']):
            shown = DEF_POS.get(tok, tok) if wpos else {'n': 'n', 'v': 'v', 'a': 'adj', 'r': 'adv'}[p]
            if (shown, p) in done:
                continue
            done.add((shown, p))
            n = 0
            for lem, s in _synsets(wn, word, p):
                if n >= per_pos:
                    break
                d = clean_def(s.definition())
                if not d:
                    continue
                item = {'p': shown, 'd': d, 's': SOURCE_CODE}
                if lem != word.strip().lower().replace(' ', '_'):
                    item['l'] = lem.replace('_', ' ')
                if item not in out:
                    out.append(item)
                    n += 1
    if not out:  # форма слова не нашлась в своей части речи (igniting, subpoenaed...): ищем базовое слово в других
        for p, shown in (('v', 'v'), ('n', 'n'), ('a', 'adj'), ('r', 'adv')):
            if POS_MAP.get(pos_tokens[0] if pos_tokens else '', None) == 'skip':
                break
            found = _synsets(wn, word, p)
            for lem, s in found[:per_pos]:
                d = clean_def(s.definition())
                if d:
                    item = {'p': shown, 'd': d, 's': SOURCE_CODE}
                    if lem != word.strip().lower().replace(' ', '_'):
                        item['l'] = lem.replace('_', ' ')
                    out.append(item)
            if out:
                break
    return out


def verify_item(card, item):
    """Проверка, что определение из WordNet записано дословно. True/False, None если WordNet недоступен."""
    if item.get('s') != SOURCE_CODE:
        return True
    wn = wordnet()
    if wn is None:
        return None
    for word in {card['w'], item.get('l') or card['w']}:
        for tok in {item['p'], 'phr'}:
            defs = all_definitions(word, tok)
            if defs and item['d'] in defs:
                return True
    # запасной поиск: слово другой части речи (форма слова найдена как другая часть речи)
    for word in {card['w'], item.get('l') or card['w']}:
        for tok in ('n', 'v', 'adj', 'adv'):
            if item['d'] in (all_definitions(word, tok) or set()):
                return True
    return False
