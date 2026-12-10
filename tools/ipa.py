"""Транскрипция (IPA, американский вариант) из словаря произношений CMUdict (Carnegie Mellon University).

Транскрипция не сочиняется: берётся запись из CMUdict и переводится в IPA по таблице. Если слова в словаре нет,
порядок такой: 1) tools/ipa_manual.json (ручные записи, см. AGENTS.md); 2) слово с типичным окончанием
(-s, -ed, -ing, -ly, -er, -est, -ness) или приставкой un-, от слова, которое в словаре есть. Иначе транскрипции нет.

    lookup('firm')        -> ('fɝm', 'cmu')
    lookup('subpoenaed')  -> ('səˈpinəd', 'cmu')
    lookup('white goods') -> ('waɪt ɡʊdz', 'cmu')
    lookup('hath')        -> ('hæθ', 'cmu')

Источник данных (скачивается один раз в tools/.cache/, в git не попадает):
https://github.com/nltk/nltk_data (corpora/cmudict). Лицензия CMUdict — см. NOTICE.md.
"""
import json
import os
import re
import sys
import urllib.request
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C  # noqa: E402

CACHE = os.path.join(C.ROOT, 'tools', '.cache', 'cmudict')
URL = 'https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/corpora/cmudict.zip'
MANUAL_FILE = os.path.join(C.ROOT, 'tools', 'ipa_manual.json')

# ARPAbet -> IPA. AH и ER зависят от ударения: AH0 = ə, AH1/2 = ʌ; ER0 = ɚ, ER1/2 = ɝ.
VOWELS = {'AA': 'ɑ', 'AE': 'æ', 'AH': 'ʌ', 'AO': 'ɔ', 'AW': 'aʊ', 'AY': 'aɪ', 'EH': 'ɛ', 'ER': 'ɝ', 'EY': 'eɪ',
          'IH': 'ɪ', 'IY': 'i', 'OW': 'oʊ', 'OY': 'ɔɪ', 'UH': 'ʊ', 'UW': 'u'}
CONS = {'B': 'b', 'CH': 'tʃ', 'D': 'd', 'DH': 'ð', 'F': 'f', 'G': 'ɡ', 'HH': 'h', 'JH': 'dʒ', 'K': 'k', 'L': 'l', 'M': 'm',
        'N': 'n', 'NG': 'ŋ', 'P': 'p', 'R': 'r', 'S': 's', 'SH': 'ʃ', 'T': 't', 'TH': 'θ', 'V': 'v', 'W': 'w', 'Y': 'j',
        'Z': 'z', 'ZH': 'ʒ'}

# Допустимые начала слога (для расстановки знака ударения перед слогом, а не перед гласной)
_ON2 = {('P', 'L'), ('B', 'L'), ('K', 'L'), ('G', 'L'), ('F', 'L'), ('S', 'L'),
        ('P', 'R'), ('B', 'R'), ('T', 'R'), ('D', 'R'), ('K', 'R'), ('G', 'R'), ('F', 'R'), ('TH', 'R'), ('SH', 'R'),
        ('T', 'W'), ('D', 'W'), ('K', 'W'), ('G', 'W'), ('TH', 'W'), ('S', 'W'),
        ('S', 'P'), ('S', 'T'), ('S', 'K'), ('S', 'M'), ('S', 'N'), ('S', 'F')}
_ON2 |= {(c, 'Y') for c in ('P', 'B', 'T', 'D', 'K', 'G', 'F', 'V', 'TH', 'S', 'Z', 'M', 'N', 'L', 'HH')}
_ON3 = {('S', 'P', 'L'), ('S', 'P', 'R'), ('S', 'T', 'R'), ('S', 'K', 'R'), ('S', 'K', 'W'), ('S', 'K', 'L'),
        ('S', 'P', 'Y'), ('S', 'T', 'Y'), ('S', 'K', 'Y')}

IPA_CHARS = re.compile(r"^[a-zɑæɛɪɔʊʌəɝɚðθŋʃʒɡˈˌː ]+$")


def _download():
    print('Скачиваю словарь произношений CMUdict (один раз, ~1 МБ) ...', file=sys.stderr)
    os.makedirs(CACHE, mode=0o700, exist_ok=True)
    zpath = os.path.join(CACHE, 'cmudict.zip')
    urllib.request.urlretrieve(URL, zpath)  # учитывает HTTPS_PROXY из окружения
    with zipfile.ZipFile(zpath) as z:
        for name in ('cmudict/cmudict', 'cmudict/README'):
            with z.open(name) as src, open(os.path.join(CACHE, os.path.basename(name)), 'wb') as dst:
                dst.write(src.read())
    os.remove(zpath)


_DICT = None


def load(download=True):
    """{слово: [список вариантов; вариант — список фонем]} или None, если словарь недоступен."""
    global _DICT
    if _DICT is not None:
        return _DICT or None
    path = os.path.join(CACHE, 'cmudict')
    if not os.path.exists(path):
        if not download:
            _DICT = {}
            return None
        try:
            _download()
        except Exception as e:  # нет сети, нет доступа
            print('CMUdict недоступен: %s' % e, file=sys.stderr)
            _DICT = {}
            return None
    d = {}
    with open(path, encoding='utf-8', errors='replace') as f:
        for line in f:
            if not line.strip() or line.startswith(';;;'):
                continue
            parts = line.split()
            if len(parts) < 3:
                continue
            d.setdefault(parts[0].lower(), []).append(parts[2:])
    _DICT = d
    return d


def _split(phones):
    """Список (фонема, ударение или None) из ['F','ER1','M']."""
    out = []
    for p in phones:
        m = re.match(r'^([A-Z]+)([012])?$', p)
        out.append((m.group(1), m.group(2)))
    return out


def arpa_to_ipa(phones):
    ph = _split(phones)
    nuclei = [i for i, (p, s) in enumerate(ph) if p in VOWELS]
    onset_of = {}  # индекс гласной -> индекс начала её слога
    prev = -1
    for n, i in enumerate(nuclei):
        run = list(range(prev + 1, i))  # согласные между предыдущей гласной и этой
        k = 0  # сколько согласных слева от гласной уйдёт в начало слога
        if n == 0:
            k = len(run)
        else:
            names = [ph[j][0] for j in run]
            for size in (3, 2, 1):
                if len(names) >= size:
                    tail = tuple(names[-size:])
                    if (size == 3 and tail in _ON3) or (size == 2 and tail in _ON2) or (size == 1 and tail[0] != 'NG'):
                        k = size
                        break
        onset_of[i] = i - k
        prev = i
    out = []
    multi = len(nuclei) > 1
    for i, (p, s) in enumerate(ph):
        if i in onset_of.values() and multi:
            nuc = next(v for v, o in onset_of.items() if o == i)
            stress = ph[nuc][1]
            if stress == '1':
                out.append('ˈ')
            elif stress == '2':
                out.append('ˌ')
        if p in VOWELS:
            if p == 'AH':
                out.append('ə' if s == '0' else 'ʌ')
            elif p == 'ER':
                out.append('ɚ' if s == '0' else 'ɝ')
            else:
                out.append(VOWELS[p])
        else:
            out.append(CONS[p])
    return ''.join(out)


def _manual():
    if os.path.exists(MANUAL_FILE):
        with open(MANUAL_FILE, encoding='utf-8') as f:
            return {k.lower(): v for k, v in json.load(f).items() if not k.startswith('_')}
    return {}


def _from_dict(d, w):
    v = d.get(w)
    return [arpa_to_ipa(x) for x in v] if v else None


def _derived(d, w):
    """Слово, которого нет в словаре: основа + типичное окончание/приставка. Возвращает список вариантов или None."""
    voiceless = set('pkfθsʃ') | {'tʃ'}

    def attach(base_ipa, suf):
        last = base_ipa[-1]
        if suf == 's':
            return base_ipa + ('ɪz' if last in 'szʃʒ' or base_ipa.endswith(('tʃ', 'dʒ')) else 's' if last in voiceless else 'z')
        if suf == 'ed':
            return base_ipa + ('ɪd' if last in 'td' else 't' if last in voiceless else 'd')
        if suf == 'ing':
            return base_ipa + 'ɪŋ'
        if suf == 'ly':
            return base_ipa + 'li'
        if suf == 'er':
            return base_ipa + 'ɚ'
        if suf == 'est':
            return base_ipa + 'ɪst'
        if suf == 'ness':
            return base_ipa + 'nəs'
        return None

    cands = []
    for suf, strip in (('s', 's'), ('s', 'es'), ('ed', 'ed'), ('ed', 'd'), ('ing', 'ing'), ('ly', 'ly'), ('er', 'er'),
                       ('est', 'est'), ('ness', 'ness')):
        if w.endswith(strip) and len(w) > len(strip) + 2:
            base = w[:-len(strip)]
            for b in (base, base + 'e'):
                if b in d:
                    cands.append((b, suf))
    if w.endswith('ies') and w[:-3] + 'y' in d:
        cands.append((w[:-3] + 'y', 's'))
    for b, suf in cands:
        res = [attach(arpa_to_ipa(x), suf) for x in d[b]]
        res = [r for r in res if r]
        if res:
            return res
    if w.startswith('un') and w[2:] in d:
        res = []
        for x in d[w[2:]]:
            b = arpa_to_ipa(x)
            res.append('ʌn' + (b if 'ˈ' in b else 'ˈ' + b))
        return res
    return None


_UK_US = (('ours', 'ors'), ('oured', 'ored'), ('ouring', 'oring'), ('our', 'or'), ('isation', 'ization'), ('ising', 'izing'),
          ('ised', 'ized'), ('ise', 'ize'), ('yse', 'yze'), ('tre', 'ter'), ('ence', 'ense'), ('lling', 'ling'), ('lled', 'led'))


def _us_spelling(d, w):
    """Британское написание -> американское (behaviour -> behavior): CMUdict американский."""
    for uk, us in _UK_US:
        if w.endswith(uk):
            alt = w[:-len(uk)] + us
            if alt in d:
                return _from_dict(d, alt)
    return None


def variants(word, download=True):
    """Все допустимые транскрипции слова/выражения (словари перебора по словам) и источник: 'manual' | 'cmu' | 'derived'.

    Для выражения из нескольких слов берутся первые варианты каждого слова. None, если транскрипцию дать нельзя.
    """
    d = load(download)
    if d is None:
        return None
    man = _manual()
    w = word.strip().lower()
    if w in man:
        return [man[w]], 'manual'
    parts = [p for p in re.split(r"[\s\-]+", w) if p]
    if not parts:
        return None
    res, src = [], 'cmu'
    for p in parts:
        p = re.sub(r"^[^a-z']+|[^a-z']+$", '', p)
        if p in man:
            vs, s = [man[p]], 'manual'
        else:
            vs, s = _from_dict(d, p), 'cmu'
            if not vs:
                vs = _us_spelling(d, p)
            if not vs:
                vs, s = _derived(d, p), 'derived'
        if not vs:
            return None
        res.append(vs)
        if s != 'cmu' and src == 'cmu':
            src = s
    out = [' '.join(x[0] for x in res)]
    if len(res) == 1:
        out = res[0]
    # без повторов, порядок сохраняем
    seen, uniq = set(), []
    for v in out:
        if v not in seen:
            seen.add(v)
            uniq.append(v)
    return uniq, src


def lookup(word, download=True):
    """(транскрипция, источник) или None."""
    r = variants(word, download)
    return (r[0][0], r[1]) if r else None
