"""Поиск текстов песен в LRCLIB (бесплатная база с синхронизированными строками).

Главное правило: лучше не найти текст, чем показать чужой. Кандидат принимается, только если
совпадает название, совпадает исполнитель (или название совпадает почти дословно и длительность та же)
и длительность записи не слишком отличается от трека. Всё остальное можно выбрать вручную через candidates().
"""
import difflib
import http.client
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import json
import re
import urllib.error
import urllib.parse
import urllib.request

from . import config


class LyricsError(Exception):
    """Нет связи с сайтом текстов или он ответил ошибкой."""


_NOISE = re.compile(
    r"\b(official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|free\s*(?:dl|download)|download|out now|"
    r"prod\.?|prod by|produced by|remaster(?:ed)?|slowed|reverb|sped up|speed up|nightcore|bass boosted|"
    r"explicit|премьера|клип|текст)\b", re.I)
_FEAT = re.compile(r"\b(?:feat|ft|featuring|prod|prod by)\b\.?", re.I)

# Метки ускоренных и замедленных версий. Слово «slow» само по себе не считаем: оно бывает в названиях.
_SPEED_UP = r"(?:sped[\s\-]*up|speed[\s\-]*up|spedup|nightcore|ускорен\w*)"
_SPEED_DOWN = r"(?:slowed(?:[\s\-]*down)?|slow[\s\-]*(?:\+|&|and|n)[\s\-]*reverb|замедлен\w*)"
_REVERB = r"(?:\s*(?:\+|&|and|n)\s*reverb(?:ed)?)?"
_SPEED_ANY = re.compile(r"\b(?:%s|%s)\b%s" % (_SPEED_UP, _SPEED_DOWN, _REVERB), re.I)
_SPEED_TAIL = re.compile(r"(?:\s*[-–—|/•]\s*)?\b(?:%s|%s)\b%s(?:\s+(?:version|ver\.?|edit|remix|mix))?" %
                         (_SPEED_UP, _SPEED_DOWN, _REVERB), re.I)


def speed_kind(title):
    """'up' для sped up / nightcore, 'down' для slowed, иначе None."""
    s = title or ""
    if re.search(r"\b%s\b" % _SPEED_UP, s, re.I):
        return "up"
    if re.search(r"\b%s\b" % _SPEED_DOWN, s, re.I):
        return "down"
    return None


def clean(s):
    """Убирает мусор из названия: (Official Video), [Free DL], feat. …, prod. …, метки sped up / slowed."""
    s = s or ""

    def drop(m):
        g = m.group(0)
        return "" if (_NOISE.search(g) or _FEAT.search(g)) else g

    s = re.sub(r"[\(\[\{][^)\]\}]*[\)\]\}]", drop, s)
    s = _SPEED_TAIL.sub(" ", s)
    s = re.sub(r"\s+(?:feat|ft|featuring|prod)\b\.?\s.*$", "", s, flags=re.I)
    s = re.sub(r"\s*\b(?:prod\.?|prod by)\b.*$", "", s, flags=re.I)
    return re.sub(r"\s+", " ", s).strip(" -–—|/•*")


def auto_scale(title, track_dur, rec_dur):
    """Во сколько раз надо сжать таймкоды: у ускоренной версии трек короче, чем запись в базе.
    Растягиваем сами только когда название прямо говорит об ускорении или замедлении."""
    try:
        track_dur, rec_dur = float(track_dur or 0), float(rec_dur or 0)
    except (TypeError, ValueError):
        return 1.0
    if not (track_dur > 0 and rec_dur > 0) or not speed_kind(title):
        return 1.0
    r = track_dur / rec_dur
    if 0.5 <= r <= 2.0 and abs(r - 1) > 0.02:
        return round(r, 4)
    return 1.0


def _norm(s):
    s = re.sub(r"[^\w\s]", " ", (s or "").lower(), flags=re.U)
    return re.sub(r"\s+", " ", s).strip()


def _ratio(a, b):
    a, b = _norm(a), _norm(b)
    return difflib.SequenceMatcher(None, a, b).ratio() if a and b else 0.0


def _artist_sim(x, y):
    """Исполнители: учитываем списки «A, B & C» и частичные совпадения."""
    nx, ny = _norm(x), _norm(y)
    if not nx or not ny:
        return 0.0
    if nx == ny:
        return 1.0
    if min(len(nx), len(ny)) >= 3 and (nx in ny or ny in nx):
        return 0.9
    sx, sy = set(nx.split()), set(ny.split())
    return max(difflib.SequenceMatcher(None, nx, ny).ratio(), len(sx & sy) / len(sx | sy))


def _script(s):
    """Алфавит названия: кириллица и латиница в именах одного исполнителя часто пишутся по-разному (Кино и Kino)."""
    if re.search(r"[\u0400-\u04ff]", s or ""):
        return "cyr"
    return "lat" if re.search(r"[A-Za-z]", s or "") else "other"


BUILD = "lyrics-2026-12-16c"


def _log(msg):
    """data/lyrics-timing.log: сколько заняло каждое обращение к сайтам с текстами (для разбора задержек)."""
    try:
        import os
        path = os.path.join(config.DATA, "lyrics-timing.log")
        # не больше 512 КБ: дальше журнал начинается заново
        mode = "w" if os.path.exists(path) and os.path.getsize(path) > 512 * 1024 else "a"
        with open(path, mode, encoding="utf-8") as f:
            f.write("%s %s %s\n" % (time.strftime("%H:%M:%S"), BUILD, msg))
    except Exception:
        pass


def _get(path, params=None):
    t0 = time.time()
    try:
        return _get0(path, params)
    finally:
        _log("LRCLIB %s %.1f с" % (path, time.time() - t0))


def _get0(path, params=None):
    url = "%s%s?%s" % (config.LRC_BASE, path, urllib.parse.urlencode(params or {}))
    req = urllib.request.Request(url, headers={"User-Agent": config.UA_LRC, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        if e.code in (400, 404):
            return None
        raise LyricsError("LRCLIB ответил ошибкой %s" % e.code)
    except (urllib.error.URLError, http.client.HTTPException, OSError) as e:
        raise LyricsError("Нет связи с LRCLIB: %s" % getattr(e, "reason", e))
    except ValueError:
        return None


def _pairs(title, artist, uploader):
    """Варианты (артист, название): на SoundCloud они часто перепутаны или «грязные»."""
    out = []

    def add(a, t):
        a, t = (a or "").strip(), (t or "").strip()
        if t and (a, t) not in out:
            out.append((a, t))

    ct = clean(title)
    add(artist, ct)
    add(artist, title)
    for sep in (" - ", " – ", " — "):
        if sep in title:
            a, b = title.split(sep, 1)
            add(clean(a), clean(b))
            add(clean(b), clean(a))
    if uploader and uploader != artist:
        add(uploader, ct)
    add("", ct)
    return out[:6]


def _context(title, artist, duration, uploader):
    return {"pairs": _pairs(title or "", artist or "", uploader or ""), "speed": speed_kind(title),
            "duration": float(duration or 0), "known_artist": bool((artist or "").strip())}


def _evaluate(c, ctx):
    """Оценка кандидата: {'score', 'ok', 't', 'a', 'dd'}. ok = можно подставлять без вопросов."""
    cname, cart = c.get("trackName") or "", c.get("artistName") or ""
    best = None
    for a, t in ctx["pairs"]:
        t_sim = max(_ratio(cname, t), _ratio(clean(cname), t))
        a_sim = _artist_sim(cart, a) if a else None
        comb = t_sim * 0.6 + (a_sim if a_sim is not None else 0.45) * 0.3
        if best is None or comb > best[0]:
            best = (comb, t_sim, a_sim)
    if best is None:
        return {"score": 0.0, "ok": False, "t": 0.0, "a": None, "dd": None}
    score, t_sim, a_sim = best
    dur, cd = ctx["duration"], float(c.get("duration") or 0)
    dd = abs(cd - dur) if dur and cd else None
    if dd is not None:
        if ctx["speed"]:
            score += 0.05 if 0.5 <= dur / cd <= 2.0 else -0.25
        else:
            score += 0.2 if dd <= 2 else 0.12 if dd <= 5 else 0.0 if dd <= 10 else -0.12 if dd <= 25 else -0.3
    if c.get("syncedLyrics"):
        score += 0.08
    ok = t_sim >= 0.62
    if ok and ctx["known_artist"]:
        # исполнитель обязан совпасть; исключение — почти дословное название и та же длительность
        # (так находится «Кино» при записи в базе «Kino»)
        ok = (a_sim is not None and a_sim >= 0.5) or (
            t_sim >= 0.95 and dd is not None and dd <= 2 and _script(cart) != _script(" ".join(a for a, _ in ctx["pairs"] if a)))
    elif ok:
        ok = t_sim >= 0.85 and (dd is None or dd <= 6 or bool(ctx["speed"]))
    if ok and dd is not None and not ctx["speed"] and dd > 25:
        ok = t_sim >= 0.95 and a_sim is not None and a_sim >= 0.8
    return {"score": score, "ok": bool(ok and score >= 0.7), "t": t_sim, "a": a_sim, "dd": dd}


def _has_text(c):
    return isinstance(c, dict) and not c.get("instrumental") and bool(c.get("syncedLyrics") or c.get("plainLyrics"))


def find(title, artist="", album="", duration=0, uploader="", more=False, budget=6.0):
    """Возвращает {'kind': synced|plain|none, 'text', 'match', 'id', 'duration'}.
    more: если в LRCLIB нет текста с таймингами, искать и на других сайтах (find_more)."""
    t_start = time.time()
    _log("поиск: %s — %s" % (artist, title))
    ctx = _context(title, artist, duration, uploader)
    pairs = ctx["pairs"]
    best, best_ev = None, None
    seen = set()
    answered = 0
    last_err = None

    def consider(items):
        nonlocal best, best_ev
        for c in items or []:
            if not _has_text(c) or c.get("id") in seen:
                continue
            seen.add(c.get("id"))
            ev = _evaluate(c, ctx)
            if ev["ok"] and (best is None or ev["score"] > best_ev["score"]):
                best, best_ev = c, ev

    def call(path, params):
        nonlocal answered, last_err
        try:
            r = _get(path, params)
            answered += 1
            return r
        except LyricsError as e:
            last_err = e
            return None

    def done(threshold):
        return best is not None and bool(best.get("syncedLyrics")) and best_ev["score"] >= threshold

    # все запросы к LRCLIB уходят одновременно; результаты разбираются в прежнем порядке
    jobs = []
    for a, t in pairs[:3]:
        if not a:
            continue
        p = {"track_name": t, "artist_name": a}
        if album:
            p["album_name"] = album
        if duration and not ctx["speed"]:  # у ускоренной версии длительность другая, по ней точное совпадение не найти
            p["duration"] = int(round(duration))
        jobs.append(("get", "/api/get", p))
    for a, t in pairs:
        p = {"track_name": t}
        if a:
            p["artist_name"] = a
        jobs.append(("search", "/api/search", p))
    if pairs:
        a, t = pairs[0]
        jobs.append(("q", "/api/search", {"q": ("%s %s" % (a, t)).strip()}))
    ex = ThreadPoolExecutor(max_workers=min(8, len(jobs) + 1))
    try:
        futs = [(k, ex.submit(call, path, p)) for k, path, p in jobs]
        # NetEase и lyrics.ovh стартуют сразу, не дожидаясь LRCLIB: нужны они только если там нет текста с таймингами
        extra_f = ex.submit(find_more, title, artist, duration, False) if more else None
        for k, f in futs:
            r = f.result()
            if k == "get":
                if isinstance(r, dict):
                    consider([r])
            elif k == "search" or (k == "q" and best is None):
                consider(r)
            if done(1.0):
                break  # хороший текст с таймингами уже есть: остальные ответы не ждём
        if extra_f is not None and (best is None or not best.get("syncedLyrics")):
            try:  # другие сайты ждём не дольше budget с начала поиска; что нашёл LRCLIB, то и показываем
                extra = extra_f.result(timeout=max(0.2, budget - (time.time() - t_start)))
            except Exception:
                extra = None
            if extra and (best is None or extra["kind"] == "synced"):
                return extra
    finally:
        ex.shutdown(wait=False)
        _log("поиск закончен за %.1f с, найдено: %s" % (time.time() - t_start, best is not None))
    if not answered and last_err:
        raise last_err
    if best is None:
        return {"kind": "none", "text": "", "match": "", "id": None, "duration": 0}
    return _result(best)


def _result(c):
    match = "%s – %s" % (c.get("artistName") or "", c.get("trackName") or "")
    if c.get("source"):
        match += " (%s)" % c["source"]
    kind = "synced" if c.get("syncedLyrics") else "plain"
    return {"kind": kind, "text": c.get("syncedLyrics") or c.get("plainLyrics") or "", "match": match,
            "id": c.get("id"), "duration": float(c.get("duration") or 0)}


def candidates(title, artist="", album="", duration=0, uploader="", query=None, limit=14, more=False):
    """Список вариантов из LRCLIB для ручного выбора, лучшие первыми.
    Без query показываем только похожие на трек, с query (ручной запрос) всё, что нашлось."""
    ctx = _context(title, artist, duration, uploader)
    found, seen = [], set()
    answered, last_err = 0, None

    def add(items):
        for c in items or []:
            if _has_text(c) and c.get("id") not in seen:
                seen.add(c.get("id"))
                found.append(c)

    def call(path, params):
        nonlocal answered, last_err
        try:
            r = _get(path, params)
            answered += 1
            return r
        except LyricsError as e:
            last_err = e
            return None

    query = (query or "").strip()
    ne_ex = ThreadPoolExecutor(max_workers=1)  # NetEase отвечает около секунды: спрашиваем одновременно с LRCLIB
    ne_f = ne_ex.submit(_ne_candidates, query or ("%s %s" % ctx["pairs"][0] if ctx["pairs"] else title).strip(), ctx, not query) if more else None
    ne_ex.shutdown(wait=False)
    if query:
        add(call("/api/search", {"q": query}))
        add(call("/api/search", {"track_name": query}))
    else:
        for a, t in ctx["pairs"][:4]:
            p = {"track_name": t}
            if a:
                p["artist_name"] = a
            add(call("/api/search", p))
        a, t = ctx["pairs"][0] if ctx["pairs"] else ("", title)
        add(call("/api/search", {"q": ("%s %s" % (a, t)).strip()}))
    if ne_f is not None:
        for c in ne_f.result():
            if c["id"] not in seen:
                seen.add(c["id"])
                found.append(c)
    if not answered and last_err and not found:
        raise last_err
    return describe(found, ctx, hide_unlike=not query)[:limit]


def describe(records, ctx, hide_unlike=False):
    """Записи LRCLIB → строки списка выбора, лучшие по совпадению с треком первыми."""
    out = []
    for c in records:
        ev = _evaluate(c, ctx)
        if hide_unlike and ev["t"] < 0.4:
            continue
        out.append({"id": c.get("id"), "artist": c.get("artistName") or "", "title": c.get("trackName") or "",
                    "album": c.get("albumName") or "", "duration": float(c.get("duration") or 0),
                    "synced": None if c.get("source") == "NetEase" and not _has_text(c) else bool(c.get("syncedLyrics")), "source": c.get("source") or "LRCLIB",
                    "score": round(ev["score"], 3), "ok": ev["ok"],
                    "dd": None if ev["dd"] is None else round(ev["dd"], 1)})
    # при равной оценке сначала LRCLIB; номера NetEase — строки, с числами их не сравнить, порядок у них как в поиске
    out.sort(key=lambda x: (-x["score"], isinstance(x["id"], str), 0 if isinstance(x["id"], str) else x["id"] or 0))
    return out


def fetch(rid, meta=None):
    """Запись по номеру: число — LRCLIB, «ne:число» — NetEase (meta: исполнитель, название, длительность из списка).
    Возвращает {'kind', 'text', 'match', 'id', 'duration'} или None."""
    if isinstance(rid, str) and rid.startswith("ne:"):
        m = meta or {}
        full = _ne_full({"id": rid, "trackName": m.get("title") or "", "artistName": m.get("artist") or "",
                         "duration": float(m.get("duration") or 0), "source": "NetEase"})
        return _result(full) if full else None
    r = _get("/api/get/%d" % int(rid))
    return _result(r) if _has_text(r) else None


# ---------------------------------------------------------------- загрузка по ссылке
class LinkError(ValueError):
    """Ссылку нельзя использовать: чужой сайт, непонятный адрес, в записи нет текста."""


_LINK_START = re.compile(r"^\s*(?:https?://|(?:www\.)?lrclib\.net\b)", re.I)
_LINK_PARAMS = ("q", "track_name", "artist_name", "album_name", "duration")


def looks_like_link(s):
    """Строка похожа на адрес (в поле поиска это ссылка, а не название песни)."""
    return bool(_LINK_START.match(s or ""))


def _allowed_host(host):
    host = (host or "").lower().rstrip(".")
    own = (urllib.parse.urlsplit(config.LRC_BASE).hostname or "").lower()
    return bool(host) and (host in ("lrclib.net", "www.lrclib.net") or host == own)


def parse_link(text):
    """Ссылка (или просто номер записи) → что запрашивать у LRCLIB:
    {'kind': 'id', 'id': N} | {'kind': 'get', 'params': {...}} | {'kind': 'search', 'params': {...}}.
    Саму ссылку мы не открываем: из неё берутся только номер или параметры поиска, а запрос идёт на адрес LRCLIB
    из настроек. Поэтому через неё нельзя заставить плеер обратиться к другому серверу."""
    s = (text or "").strip().strip("\"'<>").strip()
    if not s:
        raise LinkError("Вставьте ссылку на текст из LRCLIB")
    m = re.fullmatch(r"#?(\d{1,12})", s)
    if m:
        return {"kind": "id", "id": int(m.group(1))}
    if not re.match(r"^[a-z][a-z0-9+.\-]*://", s, re.I):
        s = "https://" + s
    try:
        u = urllib.parse.urlsplit(s)
        host = u.hostname
    except ValueError:
        raise LinkError("Не получилось разобрать ссылку")
    if u.scheme.lower() not in ("http", "https") or not _allowed_host(host):
        raise LinkError("Это не ссылка на LRCLIB (lrclib.net)")
    segs = [urllib.parse.unquote(x) for x in u.path.split("/") if x]
    qs = {k: v[0].strip() for k, v in urllib.parse.parse_qs(u.query).items() if v and v[0].strip()}
    params = {k: qs[k][:200] for k in _LINK_PARAMS if k in qs}
    if segs[:2] == ["api", "get"]:
        if len(segs) > 2 and segs[2].isdigit():
            return {"kind": "id", "id": int(segs[2])}
        if params.get("track_name") and params.get("artist_name"):
            return {"kind": "get", "params": {k: v for k, v in params.items() if k != "q"}}
        raise LinkError("В ссылке /api/get нужны track_name и artist_name")
    if segs[:2] == ["api", "search"] or (segs and segs[0] == "search"):
        if segs[0] == "search" and len(segs) > 1 and "q" not in params:
            params["q"] = " ".join(segs[1:])[:200]
        if params:
            return {"kind": "search", "params": params}
        raise LinkError("В ссылке поиска нет запроса")
    if "q" in params:
        return {"kind": "search", "params": {"q": params["q"]}}
    if segs and segs[-1].isdigit():  # страница записи: номер последним в адресе
        return {"kind": "id", "id": int(segs[-1])}
    raise LinkError("Не получилось найти в ссылке номер записи или поисковый запрос")


def from_link(text, title="", artist="", duration=0):
    """Загружает текст по ссылке LRCLIB.
    Ссылка на одну запись → {'mode': 'one', 'res': {...}}, её можно сразу применять.
    Ссылка поиска → {'mode': 'list', 'items': [...]} для выбора. Ошибки: LinkError, LyricsError."""
    spec = parse_link(text)
    if spec["kind"] == "search":
        found = _get("/api/search", spec["params"])
        recs = [c for c in (found if isinstance(found, list) else []) if _has_text(c)]
        if not recs:
            raise LinkError("По этой ссылке в LRCLIB ничего не нашлось")
        return {"mode": "list", "items": describe(recs, _context(title, artist, duration, ""))[:20]}
    r = _get("/api/get/%d" % spec["id"]) if spec["kind"] == "id" else _get("/api/get", spec["params"])
    if not isinstance(r, dict) or not r.get("id"):
        raise LinkError("Такой записи в LRCLIB нет")
    if r.get("instrumental"):
        raise LinkError("Это инструментал: в записи нет слов")
    if not _has_text(r):
        raise LinkError("В этой записи нет текста")
    return {"mode": "one", "res": _result(r)}


# ---------------------------------------------------------------- другие сайты
# Если в LRCLIB не нашлось текста с таймингами, ищем в NetEase Cloud Music (большая база LRC, в том числе
# зарубежной и русской музыки), а если и там нет — простой текст в lyrics.ovh. К найденному применяются те же
# правила совпадения, что и к LRCLIB. Сбой этих сайтов не мешает основному поиску: просто нет результата.
_NE_HEAD = {"User-Agent": config.UA, "Referer": "https://music.163.com/", "Accept": "application/json"}
_CREDIT = re.compile(r"(作词|作曲|编曲|制作|混音|母带|和声|吉他|贝斯|鼓手?|录音|监制|出品|发行|统筹|企划|词|曲)\s*[:：]|^\s*(lyrics|music|composer|producer|arranged)\s*by\b", re.I)


# Вместо текста NetEase иногда пишет «инструментальная музыка, приятного прослушивания» или «текста пока нет»
_NO_WORDS = re.compile(r"^(此歌曲为)?(没有填词的)?纯音乐\s*([，,]\s*请您?欣赏)?[\s。.！!…]*$|^暂无歌词[\s。.！!…]*$")


def _get_any(url, headers, timeout=7):
    t0 = time.time()
    try:
        return _get_any0(url, headers, timeout)
    finally:
        _log("%s %.1f с" % (url.split("?")[0][:60], time.time() - t0))


def _get_any0(url, headers, timeout=7):
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError):
        return None


def ne_search(q, limit=8):
    """Песни NetEase по запросу: записи в том же виде, что у LRCLIB, но без текста (его даёт ne_text)."""
    d = _get_any("%s/api/search/get?%s" % (config.NETEASE_BASE, urllib.parse.urlencode({"s": q, "type": 1, "limit": limit, "offset": 0})), _NE_HEAD)
    songs = ((d or {}).get("result") or {}).get("songs") or [] if isinstance(d, dict) else []
    out = []
    for s in songs[:limit]:
        if not isinstance(s, dict) or not s.get("id"):
            continue
        out.append({"id": "ne:%d" % int(s["id"]), "trackName": s.get("name") or "",
                    "artistName": ", ".join(a.get("name") or "" for a in (s.get("artists") or []) if isinstance(a, dict)),
                    "albumName": ((s.get("album") or {}).get("name") or "") if isinstance(s.get("album"), dict) else "",
                    "duration": float(s.get("duration") or 0) / 1000, "source": "NetEase"})
    return out


def _clean_lrc(text):
    """Убирает служебные строки NetEase («作词 : …», «作曲 : …», «纯音乐，请欣赏») и пустые заголовки."""
    keep = []
    for line in (text or "").splitlines():
        body = re.sub(r"\[[^\]]*\]", "", line).strip()
        if body and (_CREDIT.search(body) or _NO_WORDS.match(body)):
            continue
        keep.append(line)
    return "\n".join(keep).strip()


_ne_known = OrderedDict()  # последние ответы NetEase: текст для списка вариантов не загружается второй раз при выборе
_ne_lock = threading.Lock()


def ne_text(nid, timeout=7):
    """Текст песни NetEase: ('synced'|'plain', текст) или (None, ''), если текста нет. LyricsError — сайт не ответил."""
    nid = int(nid)
    with _ne_lock:
        if nid in _ne_known:
            _ne_known.move_to_end(nid)
            return _ne_known[nid]
    d = _get_any("%s/api/song/lyric?%s" % (config.NETEASE_BASE, urllib.parse.urlencode({"id": nid, "lv": -1, "kv": -1, "tv": -1})), _NE_HEAD, timeout)
    if not isinstance(d, dict) or d.get("code", 200) != 200:
        raise LyricsError("NetEase не отвечает, попробуйте позже")
    res = _ne_parse(d)
    with _ne_lock:
        _ne_known[nid] = res
        while len(_ne_known) > 100:
            _ne_known.popitem(last=False)
    return res


def _ne_parse(d):
    if d.get("nolyric") or d.get("uncollected"):
        return None, ""
    raw = _clean_lrc(((d.get("lrc") or {}).get("lyric") or "") if isinstance(d.get("lrc"), dict) else "")
    timed = [l for l in raw.splitlines() if re.match(r"^\s*\[\d+:\d+(?:[.:]\d+)?\]\s*\S", l)]
    if len(timed) >= 2:
        return "synced", raw
    plain = "\n".join(re.sub(r"\[[^\]]*\]", "", l).strip() for l in raw.splitlines()).strip()
    return ("plain", plain) if plain else (None, "")


def ovh_text(artist, title):
    """Простой текст из lyrics.ovh по точным исполнителю и названию."""
    if not (artist or "").strip() or not (title or "").strip():
        return ""
    url = "%s/v1/%s/%s" % (config.OVH_BASE, urllib.parse.quote(artist.strip(), safe=""), urllib.parse.quote(title.strip(), safe=""))
    d = _get_any(url, {"User-Agent": config.UA_LRC, "Accept": "application/json"}, timeout=6)
    text = (d or {}).get("lyrics") if isinstance(d, dict) else ""
    text = (text or "").replace("\r\n", "\n").strip()
    text = re.sub(r"^Paroles de la chanson[^\n]*\n", "", text).strip()  # lyrics.ovh иногда добавляет такую строку
    return text if len(text) > 10 else ""


def _ne_full(c, timeout=7):
    kind, text = ne_text(int(str(c["id"]).split(":", 1)[1]), timeout)
    if not kind:
        return None
    return dict(c, syncedLyrics=text if kind == "synced" else None, plainLyrics=None if kind == "synced" else text)


def _ne_candidates(q, ctx, hide_unlike):
    """Варианты NetEase для списка. Песня там есть почти всегда, а текст к ней далеко не всегда (часто только имена
    авторов), поэтому тексты загружаются сразу и пустые записи в список не попадают."""
    rows = [c for c in ne_search(q, limit=6) if not hide_unlike or _evaluate(c, ctx)["t"] >= 0.4]
    if not rows:
        return []

    def full(c):
        try:
            return _ne_full(c, timeout=4)
        except LyricsError:
            return c  # сайт не ответил: есть ли текст, неизвестно, оставляем вариант
    with ThreadPoolExecutor(max_workers=len(rows)) as ex:
        return [c for c in ex.map(full, rows) if c]


def find_more(title, artist="", duration=0, have_plain=False):
    """Поиск на других сайтах, когда в LRCLIB нет текста с таймингами. Результат как у find() или None."""
    ctx = _context(title, artist, duration, "")
    seen, ranked = set(), []
    for a, t in ctx["pairs"][:2]:
        for c in ne_search(("%s %s" % (a, t)).strip()):
            if c["id"] in seen:
                continue
            seen.add(c["id"])
            ev = _evaluate(c, ctx)
            if ev["ok"]:
                ranked.append((ev["score"], c))
        if ranked:
            break
    ranked.sort(key=lambda x: -x[0])
    plain = None
    for _, c in ranked[:3]:
        try:
            full = _ne_full(c)
        except LyricsError:
            continue
        if full and full.get("syncedLyrics"):
            return _result(full)
        if full and plain is None:
            plain = full
    if plain is not None:
        return _result(plain)
    if not have_plain and ctx["known_artist"]:
        text = ovh_text(artist, clean(title))
        if text:
            return {"kind": "plain", "text": text, "match": "%s – %s (lyrics.ovh)" % (artist, clean(title)),
                    "id": "ovh", "duration": 0.0}
    return None
