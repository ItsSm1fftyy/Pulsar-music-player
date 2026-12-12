"""Язык сообщений сервера.

Ключ перевода — русская строка, как она написана в коде. Окно присылает язык в заголовке
X-Pulsar-Lang с каждым запросом. Ошибки и подписи загрузок переводятся в момент ответа
(tr_msg), строки-данные вроде «Без названия» — в момент создания (tr).
"""
import re
import threading

from .i18n_dict import DICT

LANGS = ("ru", "uk", "en", "de", "es")
_COL = {"uk": 0, "en": 1, "de": 2, "es": 3}

_local = threading.local()
_last = "ru"  # язык последнего запроса: им пользуются фоновые потоки загрузок


def set_lang(code):
    """Запомнить язык окна для текущего потока запроса."""
    global _last
    code = (code or "").strip().lower()[:2]
    if code in LANGS:
        _local.lang = code
        _last = code
    else:
        _local.lang = _last


def lang():
    return getattr(_local, "lang", _last)


def tr(s):
    """Перевести строку целиком; если перевода нет, вернуть как есть."""
    col = _COL.get(lang())
    if col is None or not isinstance(s, str):
        return s
    v = DICT.get(s)
    return v[col] if v else s


def _pattern(key):
    rx = re.escape(key).replace("%s", "(.+?)").replace("%d", r"(\d+)")
    return re.compile(rx + r"\Z", re.S)


# Шаблоны с %s и %d: длинные проверяются первыми, чтобы «%s. Установите…» не съел короткий.
_PATTERNS = [(_pattern(k), k) for k in sorted((k for k in DICT if "%s" in k or "%d" in k), key=len, reverse=True)]
_CYR = re.compile("[А-Яа-яЁё]")


def tr_msg(s, depth=0):
    """Перевести сообщение, собранное из шаблона: «Папка не найдена: %s» и т. п."""
    col = _COL.get(lang())
    if col is None or not isinstance(s, str) or not s or not _CYR.search(s):
        return s
    v = DICT.get(s)
    if v:
        return v[col]
    if depth > 3:
        return s
    for rx, key in _PATTERNS:
        m = rx.match(s)
        if not m:
            continue
        out = DICT[key][col]
        for g in m.groups():
            out = re.sub("%[sd]", lambda _m, g=g: tr_msg(g, depth + 1), out, count=1)
        return out
    head, sep, tail = s.partition(": ")
    if sep and not _CYR.search(head):  # «yt-dlp: ошибка 1»: перевести часть после префикса
        return head + sep + tr_msg(tail, depth + 1)
    return s
