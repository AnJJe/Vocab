"""Общие функции для tools/*.py: чтение CSV из Google Translate, ключи карточек, ввод-вывод колоды, проверка карточки.

Только стандартная библиотека Python 3.8+. Запускать из корня репозитория: python3 tools/<скрипт>.py
"""
import csv
import datetime
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DECK = os.path.join(ROOT, 'data', 'deck.json')
META = os.path.join(ROOT, 'data', 'meta.json')
ALIASES = os.path.join(ROOT, 'data', 'aliases.json')

LATIN = re.compile(r'[A-Za-z]')
IPA_RE = re.compile(r'^[a-zɑæɛɪɔʊʌəɝɚðθŋʃʒɡˈˌː ]+$')  # допустимые знаки транскрипции (без слэшей)
# порядок полей карточки в data/deck.json
CARD_ORDER = ['k', 'w', 't', 'p', 'ipa', 'e', 'm', 'f', 'df', 'b', 'o', 'ot', 'n']
CYR = re.compile(r'[А-Яа-яЁё]')
POS_TOKENS = {'n', 'v', 'adj', 'adv', 'prep', 'conj', 'pron', 'phr', 'abbr', 'pl'}
SENSE_POS = {'n', 'n pl', 'v', 'phr v', 'adj', 'adv', 'prep', 'conj', 'pron', 'phr', 'abbr'}  # часть речи ОДНОГО значения
DEF_SOURCES = {'wn', 'wikt'}  # wn — WordNet 3.0 (проверяется автоматически), wikt — Wiktionary (вручную, дословно)
STRICT_FROM_BATCH = 2  # правила для новых карточек (примеры у выражений и т.п.) действуют с этой партии


def split_pos(p):
    """'n/v' -> ['n','v']; 'n pl' и 'phr v' остаются целыми."""
    if p in ('n pl', 'phr v'):
        return [p]
    return [t for t in re.split(r'[\s/]+', p) if t]


def pos_tokens_of(card):
    """Все части речи карточки по порядку: главное значение, затем значения из m. Без повторов."""
    out = []
    for t in split_pos(card.get('p', '')) + [x.get('p', '') for x in card.get('m', []) if isinstance(x, dict)]:
        for u in split_pos(t) if t else []:
            if u not in out:
                out.append(u)
    return out


# ---------------------------------------------------------------- ключ и id
def to36(n):
    digits = '0123456789abcdefghijklmnopqrstuvwxyz'
    if n == 0:
        return '0'
    out = ''
    while n:
        n, r = divmod(n, 36)
        out = digits[r] + out
    return out


def card_id(k):
    """Точная копия hash() из js/util.js. По этому id приложение хранит прогресс. Не менять."""
    a, b = 5381, 0
    data = k.encode('utf-16-le')  # JS считает по единицам UTF-16
    for i in range(0, len(data), 2):
        c = data[i] | (data[i + 1] << 8)
        a = (a * 33 + c) & 0xFFFFFFFF
        b = (b * 65599 + c) & 0xFFFFFFFF
    return to36(a) + to36(b)


def make_key(en, ru):
    """Ключ карточки: сырой английский + «|» + сырой русский из CSV, в нижнем регистре, без исправления опечаток."""
    return en.strip().lower() + '|' + ru.strip().lower()


# ---------------------------------------------------------------- CSV
def parse_csv(path):
    """Читает выгрузку Google Translate (колонки: язык1, язык2, слово, перевод; без заголовка).

    Возвращает (pairs, problems). pairs: [{'row','en','ru','k'}]; en/ru — «как в файле».
    Строка вида «русский,английский,слово,word» (обратная) разворачивается.
    """
    pairs, problems = [], []
    with open(path, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.reader(f))
    for n, r in enumerate(rows, 1):
        if not r or all(not x.strip() for x in r):
            continue
        if len(r) < 4:
            problems.append('строка %d: меньше 4 колонок: %r' % (n, r))
            continue
        a, b, c, d = [x.strip() for x in r[:4]]
        if a.lower() == 'английский':
            en, ru = c, d
        elif b.lower() == 'английский':
            en, ru = d, c
        elif b.lower() == 'русский':  # другой исходный язык (например, латинский) -> русский
            en, ru = c, d
        elif LATIN.search(c) and not LATIN.search(d) and CYR.search(d):
            en, ru = c, d
        elif LATIN.search(d) and not LATIN.search(c) and CYR.search(c):
            en, ru = d, c
        else:
            problems.append('строка %d: не удалось определить направление: %r' % (n, r))
            continue
        if not en or not ru:
            problems.append('строка %d: пустое слово или перевод: %r' % (n, r))
            continue
        pairs.append({'row': n, 'en': en, 'ru': ru, 'k': make_key(en, ru)})
    return pairs, problems


# ---------------------------------------------------------------- файлы данных
def load_deck():
    with open(DECK, encoding='utf-8') as f:
        return json.load(f)


def dump_deck(cards):
    """Одна карточка на строку, чтобы git-диффы были читаемыми."""
    lines = [json.dumps(c, ensure_ascii=False, separators=(',', ':')) for c in cards]
    return '[\n' + ',\n'.join(lines) + '\n]\n'


def load_meta():
    with open(META, encoding='utf-8') as f:
        return json.load(f)


def dump_meta(meta):
    lines = [json.dumps(b, ensure_ascii=False, separators=(',', ':')) for b in meta['batches']]
    return '{\n"version":%d,\n"batches":[\n%s\n]\n}\n' % (meta.get('version', 1), ',\n'.join(lines))


def load_aliases():
    if not os.path.exists(ALIASES):
        return {}
    with open(ALIASES, encoding='utf-8') as f:
        return json.load(f)


def dump_aliases(a):
    items = ['%s:%s' % (json.dumps(k, ensure_ascii=False), json.dumps(v, ensure_ascii=False)) for k, v in sorted(a.items())]
    return '{\n' + ',\n'.join(items) + '\n}\n' if items else '{}\n'


def write_text(path, text):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)
    os.replace(tmp, path)


def today():
    return datetime.date.today().isoformat()


# ---------------------------------------------------------------- проверка карточки
def stem(word):
    """Как в приложении (hl() в js/app.js): основа первого слова, по ней подсвечивается слово в примерах."""
    first = re.split(r'[\s/(]+', word)[0] if word else ''
    if len(first) < 3:
        return ''
    return first[:-2] if len(first) > 5 else first[:-1]


def _is_str(x):
    return isinstance(x, str) and x.strip() != ''


def check_card(c, batch_numbers=None):
    """Проверяет одну карточку. Возвращает (errors, warnings) — списки строк."""
    err, warn = [], []
    k = c.get('k') if isinstance(c, dict) else None
    tag = repr(k) if k else '<без k>'
    if not isinstance(c, dict):
        return ['карточка не объект'], []
    allowed = set(CARD_ORDER)
    for extra in sorted(set(c) - allowed):
        err.append('%s: неизвестное поле %r' % (tag, extra))
    for req in ('k', 'w', 't', 'p', 'e', 'b'):
        if req not in c:
            err.append('%s: нет обязательного поля %r' % (tag, req))
    if err:
        return err, warn

    # ключ
    if not _is_str(c['k']) or '|' not in c['k']:
        err.append('%s: k должен быть вида "english|русский"' % tag)
        return err, warn
    en_raw, ru_raw = c['k'].split('|', 1)
    if c['k'] != c['k'].lower():
        err.append('%s: k должен быть в нижнем регистре' % tag)
    if not en_raw.strip() or not ru_raw.strip() or en_raw != en_raw.strip() or ru_raw != ru_raw.strip():
        err.append('%s: в k пустая половина или лишние пробелы по краям' % tag)

    # слово, перевод, часть речи
    if not _is_str(c['w']) or not LATIN.search(c['w']):
        err.append('%s: w должно быть английским словом' % tag)
    if not _is_str(c['t']) or not CYR.search(c['t']):
        err.append('%s: t должен быть русским переводом' % tag)
    for fld in ('w', 't'):
        v = c.get(fld)
        if isinstance(v, str) and (v != v.strip() or '  ' in v):
            err.append('%s: лишние пробелы в %s' % (tag, fld))
    p = c['p']
    if not _is_str(p):
        err.append('%s: пустая часть речи p' % tag)
    else:
        toks = [t for t in re.split(r'[\s/]+', p) if t]
        if p != 'phr v' and any(t not in POS_TOKENS for t in toks):
            err.append('%s: часть речи %r вне списка %s (составные: "n/v", "n pl", "phr v")' % (tag, p, sorted(POS_TOKENS)))

    if 'ipa' in c and (not _is_str(c['ipa']) or not IPA_RE.match(c['ipa'])):
        err.append('%s: ipa — транскрипция IPA без слэшей, допустимые знаки: a-z ɑæɛɪɔʊʌəɝɚðθŋʃʒɡ ˈˌ ː (её ставит tools/fetch_ipa.py)' % tag)

    # o / ot: «как в файле», обязательны, если исправлено
    w_ok, t_ok = isinstance(c['w'], str), isinstance(c['t'], str)
    if w_ok:
        need_o = en_raw != c['w'].lower()
        if need_o and 'o' not in c:
            err.append('%s: слово исправлено (%r -> %r), но нет поля o с исходным написанием' % (tag, en_raw, c['w']))
        if 'o' in c and not need_o:
            err.append('%s: поле o лишнее: слово не менялось' % tag)
    if t_ok:
        need_ot = ru_raw != c['t'].lower()
        if need_ot and 'ot' not in c:
            err.append('%s: перевод изменён (%r -> %r), но нет поля ot с исходным текстом' % (tag, ru_raw, c['t']))
        if 'ot' in c and not need_ot:
            err.append('%s: поле ot лишнее: перевод не менялся' % tag)
    for fld in ('o', 'ot', 'n'):
        if fld in c and not _is_str(c[fld]):
            err.append('%s: поле %s должно быть непустой строкой' % (tag, fld))

    batch = c['b'] if isinstance(c['b'], int) and not isinstance(c['b'], bool) else 0
    strict = batch >= STRICT_FROM_BATCH

    def pairs(lst, path, minimum, latin_first=True):
        """Проверяет список пар [английское предложение, русский перевод]."""
        if not isinstance(lst, list) or len(lst) < minimum:
            err.append('%s: %s: нужно минимум %d пример(а) в виде [англ., русский]' % (tag, path, minimum))
            return []
        ok = []
        for i, x in enumerate(lst):
            if not (isinstance(x, list) and len(x) == 2 and _is_str(x[0]) and _is_str(x[1])):
                err.append('%s: %s[%d] должен быть [англ. предложение, русский перевод]' % (tag, path, i))
                continue
            if not LATIN.search(x[0]) or CYR.search(x[0]):
                err.append('%s: %s[%d][0] должно быть английским предложением' % (tag, path, i))
            if not CYR.search(x[1]):
                err.append('%s: %s[%d][1] должно быть русским переводом' % (tag, path, i))
            ok.append(x)
        return ok

    # примеры главного значения
    e = c['e']
    ex = pairs(e, 'e', 2)
    if isinstance(e, list) and len(e) > 4:
        warn.append('%s: больше 4 примеров в e' % tag)
    st = stem(c['w']).lower() if w_ok else ''
    if st and ex and not any(st in x[0].lower() for x in ex):
        warn.append('%s: ни в одном примере e нет основы %r — слово не подсветится' % (tag, st))

    # другие значения (переводы по частям речи): {"p":..., "w":? , "t":..., "e":[[en, ru]]}
    m = c.get('m', [])
    if not isinstance(m, list):
        err.append('%s: m должен быть списком' % tag)
        m = []
    for i, x in enumerate(m):
        pre = 'm[%d]' % i
        if not isinstance(x, dict) or set(x) - {'p', 'w', 't', 'e'}:
            err.append('%s: %s должен быть объектом {"p","t","e"} (+необязательное "w")' % (tag, pre))
            continue
        if x.get('p') not in SENSE_POS:
            err.append('%s: %s.p — часть речи этого значения, одна из %s' % (tag, pre, sorted(SENSE_POS)))
        if not _is_str(x.get('t')) or not CYR.search(x.get('t', '')):
            err.append('%s: %s.t — русский перевод этого значения' % (tag, pre))
        if 'w' in x and (not _is_str(x['w']) or not LATIN.search(x['w'])):
            err.append('%s: %s.w — английское слово (если значение относится к родственному слову)' % (tag, pre))
        pairs(x.get('e'), pre + '.e', 1)
    if len(m) > 6:
        warn.append('%s: больше 6 дополнительных значений в m' % tag)

    # выражения и фразовые глаголы: {"w":..., "t":..., "e":[[en, ru]]}
    f = c.get('f', [])
    if not isinstance(f, list):
        err.append('%s: f должен быть списком' % tag)
        f = []
    for i, x in enumerate(f):
        pre = 'f[%d]' % i
        if not isinstance(x, dict) or set(x) - {'w', 't', 'e'}:
            err.append('%s: %s должен быть объектом {"w","t","e"}' % (tag, pre))
            continue
        if not _is_str(x.get('w')) or not LATIN.search(x.get('w', '')):
            err.append('%s: %s.w — английское выражение' % (tag, pre))
        if not _is_str(x.get('t')) or not CYR.search(x.get('t', '')):
            err.append('%s: %s.t — русский перевод выражения' % (tag, pre))
        if 'e' in x:
            pairs(x['e'], pre + '.e', 1)
        elif strict:
            err.append('%s: %s: у выражения нужен пример e (для партий с %d)' % (tag, pre, STRICT_FROM_BATCH))
        else:
            warn.append('%s: %s: нет примера у выражения' % (tag, pre))
    if strict and len(f) < 2:
        warn.append('%s: меньше 2 выражений/фразовых глаголов в f' % tag)
    if not m and not f:
        warn.append('%s: нет ни других значений (m), ни выражений (f) — карточка бедная' % tag)

    # определения из словарей: {"p":..., "d":"...", "s":"wn|wikt", "l":? лемма}
    df = c.get('df', [])
    if not isinstance(df, list):
        err.append('%s: df должен быть списком' % tag)
        df = []
    for i, x in enumerate(df):
        pre = 'df[%d]' % i
        if not isinstance(x, dict) or set(x) - {'p', 'd', 's', 'l'}:
            err.append('%s: %s должен быть объектом {"p","d","s"} (+необязательное "l")' % (tag, pre))
            continue
        if x.get('p') not in SENSE_POS:
            err.append('%s: %s.p вне списка частей речи' % (tag, pre))
        if not _is_str(x.get('d')) or not LATIN.search(x.get('d', '')):
            err.append('%s: %s.d — текст определения на английском, дословно из словаря' % (tag, pre))
        if x.get('s') not in DEF_SOURCES:
            err.append('%s: %s.s — источник, один из %s' % (tag, pre, sorted(DEF_SOURCES)))

    # партия
    b = c['b']
    if not isinstance(b, int) or isinstance(b, bool) or b < 1:
        err.append('%s: b — номер партии, целое число ≥ 1' % tag)
    elif batch_numbers is not None and b not in batch_numbers:
        err.append('%s: партии %s нет в data/meta.json' % (tag, b))
    return err, warn


# ---- версия приложения: MAJOR.DICT.PATCH ----
# MAJOR — крупное обновление функционала (DICT и PATCH обнуляются);
# DICT  — обновление словаря в рамках этой большой версии (новые слова; PATCH обнуляется);
# PATCH — мелкие правки кода и исправления.
VERSION_RE = re.compile(r'^(\d+)\.(\d+)\.(\d+)$')
VERSION_FILES = (('sw.js', r"(const VERSION = ')([^']+)(')"), ('js/version.js', r"(APP_VERSION = ')([^']+)(')"))


def read_version():
    with open(os.path.join(ROOT, 'js', 'version.js'), encoding='utf-8') as f:
        m = re.search(VERSION_FILES[1][1], f.read())
    return m.group(2) if m else None


def bump_version(part):
    """part: 'major' | 'dict' | 'patch'. Меняет версию в sw.js и js/version.js одновременно, возвращает новую."""
    cur = read_version()
    m = VERSION_RE.match(cur or '')
    if not m:
        raise ValueError('версия %r не в формате MAJOR.DICT.PATCH' % cur)
    major, dic, patch = (int(x) for x in m.groups())
    if part == 'major':
        major, dic, patch = major + 1, 0, 0
    elif part == 'dict':
        dic, patch = dic + 1, 0
    elif part == 'patch':
        patch += 1
    else:
        raise ValueError(part)
    new = '%d.%d.%d' % (major, dic, patch)
    for rel, rx in VERSION_FILES:
        path = os.path.join(ROOT, rel)
        with open(path, encoding='utf-8') as f:
            text = f.read()
        text2, n = re.subn(rx, lambda mm: mm.group(1) + new + mm.group(3), text, count=1)
        if n != 1:
            raise ValueError('не нашёл версию в %s' % rel)
        write_text(path, text2)
    return new
