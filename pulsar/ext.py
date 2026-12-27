"""Другие каталоги: YouTube Music и Spotify.

Отсюда берутся названия, исполнители, длина и состав плейлистов. Звук плеер находит сам: тот же трек
на SoundCloud, а если целиком его там нет, то на YouTube через yt-dlp. Поток Spotify защищён, его не трогаем.

У такого трека вместо номера SoundCloud свой ключ: «yt.<видео>» или «sp.<трек>». Аккаунт и ключи доступа
не нужны: YouTube Music отвечает как своему сайту, а Spotify отдаёт состав плейлиста во встраиваемом виджете.
"""
import collections
import json
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

from . import config, i18n, sc, ytdlp
from .sc import SCError

NAMES = {"yt": "YouTube Music", "sp": "Spotify"}
SP_LIMIT = 100  # больше виджет Spotify не показывает
_KEY = re.compile(r"(yt|sp)\.[\w-]{6,40}\Z")


class Missing(SCError):
    """Трека нет там, откуда плеер берёт звук."""


def is_key(k):
    return bool(_KEY.match(str(k or "")))


def _host(url):
    try:
        return (urllib.parse.urlparse(url if "://" in url else "https://" + url).hostname or "").lower()
    except ValueError:
        return ""


def source_of(url):
    """Чья это ссылка: 'yt', 'sp' или None."""
    url = (url or "").strip()
    if re.match(r"spotify:(track|album|playlist):", url):
        return "sp"
    host = _host(url)
    if host in ("youtu.be", "youtube.com") or host.endswith(".youtube.com"):
        return "yt"
    if host in ("spotify.com", "spotify.link", "spotify.app.link") or host.endswith(".spotify.com"):
        return "sp"
    return None


def page_url(key):
    kind, _, xid = key.partition(".")
    return ("https://music.youtube.com/watch?v=" if kind == "yt" else "https://open.spotify.com/track/") + xid


def key_of(url):
    """Ключ трека по его адресу (так он записан в библиотеке) или None."""
    m = re.search(r"music\.youtube\.com/watch\?v=([\w-]{6,})\Z", url or "")
    if m:
        return "yt." + m.group(1)
    m = re.search(r"open\.spotify\.com/track/(\w{6,})\Z", url or "")
    return "sp." + m.group(1) if m else None


def _item(key, title, artist, duration, cover="", album=""):
    return {"sc_id": key, "title": title.strip() or i18n.tr("Без названия"), "artist": artist.strip(), "uploader": artist.strip(),
            "album": album.strip(), "duration": float(duration or 0), "cover_url": cover or "", "url": page_url(key),
            "plays": 0, "policy": "", "auth": "", "transcodings": []}


# что известно о показанных треках: плеер потом просит поток только по ключу
_meta = collections.OrderedDict()
_meta_lock = threading.Lock()


def remember(rows):
    with _meta_lock:
        for n in rows:
            _meta[n["sc_id"]] = n
            _meta.move_to_end(n["sc_id"])
        while len(_meta) > 6000:
            _meta.popitem(last=False)
    return rows


def meta(key):
    with _meta_lock:
        n = _meta.get(key)
    if n:
        return n
    kind, _, xid = key.partition(".")  # плеер перезапускали, а трек остался в очереди или в истории
    return remember([_yt_video(xid) if kind == "yt" else _sp_expand("track", xid)["tracks"][0]])[0]


def _guard(name, fn):
    try:
        return fn()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise SCError("Не найдено: проверьте ссылку")
        raise SCError("%s вернул ошибку %s" % (name, e.code))
    except sc.NET_ERRORS as e:
        raise SCError("Нет связи с %s: %s" % (name, e))
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        raise SCError("%s вернул неожиданный ответ" % name)


# ---------------------------------------------------------------- YouTube Music
_SONGS = "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D"       # фильтр сайта «Композиции»
_LISTS = "EgeKAQQoAEABagoQCRAFEAoQAxAE"            # «Плейлисты сообщества»
_ID = r"[\w-]{11}"


def _yt(endpoint, **body):
    body["context"] = {"client": {"clientName": "WEB_REMIX", "clientVersion": time.strftime("1.%Y%m%d.01.00"), "hl": "en"}}

    def go():
        def ask():
            with sc._open(config.YTM + "/youtubei/v1/%s?prettyPrint=false" % endpoint,
                          {"Content-Type": "application/json", "Origin": config.YTM, "Referer": config.YTM + "/"},
                          data=json.dumps(body).encode()) as r:
                return json.loads(r.read().decode("utf-8", "replace"))
        return sc._retry(ask, name=NAMES["yt"])
    return _guard(NAMES["yt"], go)


def _find(o, name):
    """Все блоки с этим именем, в порядке появления."""
    if isinstance(o, dict):
        for k, v in o.items():
            if k == name:
                yield v
            else:
                yield from _find(v, name)
    elif isinstance(o, list):
        for v in o:
            yield from _find(v, name)


def _text(o):
    return "".join(r.get("text") or "" for r in (o or {}).get("runs") or [])


def _seconds(s):
    m = re.fullmatch(r"(?:(\d+):)?(\d{1,2}):(\d\d)", (s or "").strip())
    return int(m[1] or 0) * 3600 + int(m[2]) * 60 + int(m[3]) if m else 0


def _thumb(o):
    best = max((t for block in _find(o, "thumbnails") for t in block if isinstance(t, dict) and t.get("url")),
               key=lambda t: t.get("width") or 0, default=None)
    return re.sub(r"=w\d+-h\d+", "=w544-h544", best["url"]) if best else ""


def _yt_row(r, album="", artist="", cover=""):
    """Строка поиска или плейлиста. Без номера видео (трек удалён или закрыт) вернёт None."""
    cols = [next(iter(c.values()), {}).get("text") for c in r.get("flexColumns") or []]
    vid = (r.get("playlistItemData") or {}).get("videoId") or next(_find(r.get("overlay"), "videoId"), None) or next(_find(cols, "videoId"), None)
    title = _text(cols[0]) if cols else ""
    if not vid or not title:
        return None
    parts = [p.strip() for c in cols[1:] for p in _text(c).split(" • ")]
    fixed = [_text(next(iter(c.values()), {}).get("text")) for c in r.get("fixedColumns") or []]
    dur = next((_seconds(p) for p in fixed + parts if _seconds(p)), 0)
    words = [p for p in parts if p and not _seconds(p) and not re.fullmatch(r"[\d.,]+[KMB]? (plays|views)|Song|Video", p)]
    who = words[0] if words else artist
    kind = next(_find(cols[:1], "musicVideoType"), "")
    if kind and kind != "MUSIC_VIDEO_TYPE_ATV":  # обычное видео: исполнитель чаще всего в названии, а не в имени канала
        who, title = sc._split_title(title, who)
    return _item("yt." + vid, title, who, dur, _thumb(r.get("thumbnail")) or cover, album or (words[1] if len(words) > 1 else ""))


def _yt_rows(o, **kw):
    return [n for n in (_yt_row(r, **kw) for r in _find(o, "musicResponsiveListItemRenderer")) if n]


def _yt_next(o):
    for t in _find(o, "continuationCommand"):
        if t.get("token"):
            return t["token"]
    return next((t.get("continuation") for t in _find(o, "nextContinuationData")), None)


_pages = collections.OrderedDict()  # запрос → найденное и метка следующей страницы


def yt_search(q, limit=24, offset=0):
    """(треки, есть ли ещё)."""
    st = _pages.get(q) if offset else None
    if not st:
        d = _yt("search", query=q, params=urllib.parse.unquote(_SONGS))
        st = _pages[q] = {"rows": _yt_rows(d), "next": _yt_next(d)}
        while len(_pages) > 8:
            _pages.popitem(last=False)
    while len(st["rows"]) < offset + limit and st["next"]:
        d = _yt("search", continuation=st["next"])
        more = _yt_rows(d)
        st["next"] = _yt_next(d) if more else None
        have = {n["sc_id"] for n in st["rows"]}
        st["rows"] += [n for n in more if n["sc_id"] not in have]
    return remember(st["rows"][offset:offset + limit]), bool(st["next"]) or len(st["rows"]) > offset + limit


def yt_playlists(q):
    out = []
    d = _yt("search", query=q, params=urllib.parse.unquote(_LISTS))
    for r in _find(d, "musicResponsiveListItemRenderer"):
        pid = next((b for b in _find(r, "browseId") if b.startswith("VL")), None)
        cols = [_text(next(iter(c.values()), {}).get("text")) for c in r.get("flexColumns") or []]
        if pid and cols and cols[0]:
            out.append({"title": cols[0], "sub": cols[1] if len(cols) > 1 else "", "cover": small_cover(_thumb(r.get("thumbnail"))),
                        "url": "https://music.youtube.com/playlist?list=" + pid[2:]})
    return out


def _yt_list(browse_id):
    d = _yt("browse", browseId=browse_id)
    if "OLAK5uy_" in browse_id:  # так выглядит ссылка «Поделиться» у альбома: название и обложка есть только на его странице
        page = next((b for b in _find(d, "browseId") if isinstance(b, str) and b.startswith("MPRE")), None)
        if page:
            browse_id, d = page, _yt("browse", browseId=page)
    head = next((h for name in ("musicResponsiveHeaderRenderer", "musicDetailHeaderRenderer") for h in _find(d, name)), {})
    title = _text(head.get("title")) or i18n.tr("Плейлист")
    cover = _thumb(head)
    album = browse_id.startswith("MPRE")
    kw = {"album": title, "artist": _text(head.get("straplineTextOne")), "cover": cover} if album else {}
    shelf = next((s for name in ("musicPlaylistShelfRenderer", "musicShelfRenderer") for s in _find(d, name)), {})
    rows, token = _yt_rows(shelf, **kw), _yt_next(shelf)
    while token and len(rows) < 3000:
        d = _yt("browse", continuation=token)
        more = _yt_rows(d, **kw)
        rows += more
        token = _yt_next(d) if more else None
    seen = set()
    rows = [n for n in rows if not (n["sc_id"] in seen or seen.add(n["sc_id"]))]
    if not rows:
        raise SCError("Плейлист пуст, закрыт или удалён")
    return {"kind": "playlist", "title": title, "cover": cover or (rows[0]["cover_url"] if rows else ""), "tracks": rows}


def _yt_video(vid):
    d = _yt("next", videoId=vid, isAudioOnly=True)
    r = next((x for x in _find(d, "playlistPanelVideoRenderer") if x.get("videoId") == vid), None)
    if not r:
        raise SCError("Не найдено: проверьте ссылку")
    parts = _text(r.get("longBylineText")).split(" • ")
    title, who = _text(r.get("title")), parts[0]
    kind = next(_find(r.get("navigationEndpoint"), "musicVideoType"), "")
    song = not kind or kind == "MUSIC_VIDEO_TYPE_ATV"
    if not song:
        who, title = sc._split_title(title, who)
    return _item("yt." + vid, title, who, _seconds(_text(r.get("lengthText"))), _thumb(r.get("thumbnail")), parts[1] if song and len(parts) > 2 else "")


def _yt_expand(url):
    pu = urllib.parse.urlparse(url if "://" in url else "https://" + url)
    q = urllib.parse.parse_qs(pu.query)
    parts = [p for p in pu.path.split("/") if p]
    lst, vid = (q.get("list") or [""])[0], (q.get("v") or [""])[0]
    if _host(url) == "youtu.be" and parts:
        vid = parts[0]
    elif len(parts) == 2 and parts[0] in ("shorts", "embed", "live"):
        vid = parts[1]
    elif len(parts) == 2 and parts[0] == "browse" and re.match(r"(VL|MPRE)", parts[1]):
        return _yt_list(parts[1])
    if lst in ("LM", "LL", "WL") and not vid:
        raise SCError("Это личный плейлист, его видно только из аккаунта. Откройте к нему доступ по ссылке")
    # в адресе открытого трека часто есть и плейлист; «RD…» — бесконечное радио от этого трека, а не плейлист
    if re.fullmatch(r"[\w-]+", lst) and not (vid and (lst in ("LM", "LL", "WL") or re.match(r"RD(?!CLAK)", lst))):
        return _yt_list("VL" + lst)
    if re.fullmatch(_ID, vid or ""):
        n = _yt_video(vid)
        return {"kind": "track", "title": n["title"], "cover": n["cover_url"], "tracks": [n]}
    raise SCError("Эта ссылка не похожа на трек или плейлист YouTube Music")


# ---------------------------------------------------------------- Spotify
def _sp_expand(kind, xid):
    def go():
        page = sc.fetch_text("%s/embed/%s/%s" % (config.SPOTIFY, kind, xid), name=NAMES["sp"])
        m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', page, re.S)
        return (json.loads(m.group(1))["props"]["pageProps"].get("state") or {}).get("data", {}).get("entity") if m else None
    e = _guard(NAMES["sp"], go)
    if not e:
        raise SCError("Не найдено: проверьте ссылку")
    images = [i for i in ((e.get("visualIdentity") or {}).get("image") or []) if i.get("url")] or ((e.get("coverArt") or {}).get("sources") or [])
    cover = max(images, key=lambda i: i.get("maxWidth") or i.get("width") or 0, default={}).get("url") or ""
    title = e.get("name") or e.get("title") or i18n.tr("Без названия")
    if kind == "track":
        who = ", ".join(a.get("name") or "" for a in e.get("artists") or [])
        rows = [_item("sp." + xid, title, who, (e.get("duration") or 0) / 1000.0, cover)]
        return {"kind": "track", "title": title, "cover": cover, "tracks": rows}
    rows, seen = [], set()
    for t in e.get("trackList") or []:
        tid = (t.get("uri") or "").split(":")
        if len(tid) != 3 or tid[1] != "track" or tid[2] in seen:  # подкасты и файлы с компьютера
            continue
        seen.add(tid[2])
        rows.append(_item("sp." + tid[2], t.get("title") or "", (t.get("subtitle") or "").replace("\xa0", " "), (t.get("duration") or 0) / 1000.0,
                          cover if kind == "album" else "", title if kind == "album" else ""))
    res = {"kind": "playlist", "title": title, "cover": cover, "tracks": rows}
    if kind == "playlist" and len(e.get("trackList") or []) >= SP_LIMIT:
        res["note"] = i18n.tr("Spotify показывает без входа только первые 100 треков плейлиста.")
    return res


def _sp_link(url):
    m = re.match(r"spotify:(track|album|playlist):(\w+)", url.strip())
    if m:
        return m.groups()
    if _host(url) in ("spotify.link", "spotify.app.link"):
        def go():
            with sc._open(url if "://" in url else "https://" + url) as r:
                return r.geturl()
        url = _guard(NAMES["sp"], go)
    m = re.search(r"/(track|album|playlist)/(\w+)", urllib.parse.urlparse(url if "://" in url else "https://" + url).path)
    if not m:
        raise SCError("Эта ссылка не похожа на трек, альбом или плейлист Spotify")
    return m.groups()


def expand(url):
    """Ссылка на трек, альбом или плейлист → {'kind','title','cover','tracks', 'note'?}."""
    url = url.strip()
    res = _yt_expand(url) if source_of(url) == "yt" else _sp_expand(*_sp_link(url))
    remember(res["tracks"])
    return res


# ---------------------------------------------------------------- тот же трек в другом месте
# пометки, которые не делают трек другим, и слова, после которых это уже другая версия
_JUNK = re.compile(r"\b(official|audio|video|lyrics?|visuali[sz]er|remaster(ed)?|explicit|clean|hd|hq|4k|prod|produced|radio edit|(single|album|original) version|original mix|mono|stereo|bonus track|from|клип|премьера|текст)\b")
_GUEST = re.compile(r"\b(feat|ft|featuring|with|при уч(астии)?)\b")
_VERSION = re.compile(r"\b(remix|rmx|cover|slowed|sped up|speed up|nightcore|karaoke|instrumental|live|8d|reverb|mashup|bootleg|acapella|acoustic|orchestral|extended|flip|edit|demo|ремикс|кавер|минус|караоке|концерт)\b")
_SMALL = set("the a an and feat ft featuring x vs и mp3 m4a wav".split())


def _fold(s):
    s = unicodedata.normalize("NFKD", (s or "").lower().replace("ё", "е").replace("й", "и"))
    return "".join(c for c in s if not unicodedata.combining(c)).replace("'", "").replace("’", "")


def _words(s):
    return re.findall(r"\w+", _fold(s))


def _is_junk(s):
    return bool(_JUNK.search(s)) and not _VERSION.search(s.replace("radio edit", ""))


def _clean(title, guests=True):
    """Название без «[Official Video]», «(prod. …)», «- Remastered 2011»; guests=False убирает и «(feat. …)»."""
    def group(m):
        junk = _is_junk(m.group(1)) or (not guests and _GUEST.search(m.group(1)) and not _VERSION.search(m.group(1)))
        return " " if junk else " %s " % m.group(1)
    s = re.sub(r"[(\[]([^)\]]*)[)\]]", group, _fold(title))
    head, sep, tail = s.rpartition(" - ")
    if sep and head.strip() and _is_junk(tail):
        s = head
    return s if guests else re.sub(r"\b(feat|ft|featuring)\b.*", " ", s)


def _core(title):
    """Слова, которые обязаны быть в названии того же трека."""
    return re.findall(r"\w+", _clean(title, False)) or _words(title)


def _versions(title):
    return set(m.group(1) for m in _VERSION.finditer(" ".join(_words(title)).replace("radio edit", "")))


def _artists(s):
    return [a.strip() for a in re.split(r",|&|\bfeat\b\.?|\bft\b\.?|\bx\b| и ", s or "", flags=re.I) if a.strip()]


def score(want, got, strict=False):
    """Насколько got похож на want: число (больше — лучше) или None, если это другой трек или другая его версия.
    strict — для SoundCloud: там под тем же названием лежат каверы и ремиксы, поэтому лишних слов быть не должно."""
    title = set(_words(got["title"]) + _words(got["artist"]))
    core = _core(want["title"])
    if not all(w in title for w in core) or _versions(want["title"]) != _versions(got["title"]):
        return None
    names = [n for n in (_words(a) for a in _artists(want["artist"])) if n]
    own = set(_words(got.get("uploader")))
    who = own | set(_words(got["artist"]))
    if any(all(w in who for w in n) for n in names):
        points = 20
    elif any(all(w in title for w in n) for n in names):
        points = 10
    else:
        return None
    official = any(all(w in own for w in n) for n in names)
    known = set(core) | set(_words(want["title"])) | set(_words(want["artist"])) | _SMALL
    extra = [w for w in re.findall(r"\w+", _clean(got["title"])) + _words(got["artist"])
             if w not in known and not re.fullmatch(r"(19|20)\d\d", w)]
    if strict and extra:
        return None
    if want["duration"] and got["duration"]:
        diff = abs(want["duration"] - got["duration"])
        if diff > (max(5, want["duration"] * 0.03) if official or not strict else 3):
            return None
        points -= diff
    return points + (10 if official else 0) - 2 * len(extra)


def _best(want, rows, strict=False):
    top, best = None, None
    for r in rows:
        p = score(want, r, strict)
        if p is not None and (top is None or p > top):
            top, best = p, r
    return best


def _query(n):
    return " ".join((_artists(n["artist"])[:1] or [""]) + _core(n["title"])).strip()


def _on_sc(n):
    direct, spare = [], []
    fallback = ytdlp.available()
    for r in sc.search(_query(n), 30):
        if r["policy"] in ("SNIP", "BLOCK"):
            continue
        if sc.streamable(r):
            direct.append(r)
        elif r["transcodings"] and (fallback or sc._plan_opus(r["transcodings"])):
            spare.append(r)
    return _best(n, direct, True) or _best(n, spare, True)


_hits = collections.OrderedDict()  # ключ → (когда, где нашёлся звук)


def resolve(n):
    """Где взять звук трека из каталога: {'via': 'sc', 'info': …} или {'via': 'yt', 'url': …}. Missing, если нигде."""
    key = n["sc_id"]
    hit = _hits.get(key)
    if not hit or time.time() - hit[0] > 1800:
        info = _on_sc(n)
        if info:
            res = {"via": "sc", "info": info}
        else:
            res = None
            if ytdlp.available():
                other = n if key.startswith("yt.") else _best(n, yt_search(_query(n), 20)[0])
                if other:
                    res = {"via": "yt", "url": "https://www.youtube.com/watch?v=" + other["sc_id"][3:], "cover": other["cover_url"], "to": other}
        hit = _hits[key] = (time.time(), res)
        while len(_hits) > 4000:
            _hits.popitem(last=False)
    if not hit[1]:
        raise Missing("Трека нет на SoundCloud" if ytdlp.available() else "Трека нет на SoundCloud. С yt-dlp плеер возьмёт его с YouTube")
    return hit[1]


def resolve_all(rows, step=None, stop=None):
    """Ищет звук для многих треков сразу: {ключ: где нашёлся или None, если нигде}. Ошибка сети — ещё не «нет»: такого ключа нет в ответе."""
    out, done = {}, [0]

    def one(n):
        if stop and stop():
            return
        try:
            out[n["sc_id"]] = resolve(n)
        except Missing:
            out[n["sc_id"]] = None
        except SCError:
            pass
        done[0] += 1
        if step:
            step(done[0])
    with ThreadPoolExecutor(max_workers=5) as ex:
        list(ex.map(one, rows))
    return out


def source(key):
    """Где звук трека по одному ключу (для прослушивания без скачивания)."""
    return resolve(meta(key))


def small_cover(url):
    return (url or "").replace("=w544-h544", "=w226-h226")


def big_cover(url):
    return (url or "").replace("=w226-h226", "=w544-h544")


def audio_info(info):
    """Данные для загрузки: название и обложка из каталога, поток оттуда, где он нашёлся."""
    key = info["sc_id"]
    with _meta_lock:
        n = _meta.get(key)
    n = dict(n or (info if info.get("duration") else meta(key)))
    res = resolve(n)
    if not n.get("cover_url") and key.startswith("sp."):  # в плейлисте Spotify обложек треков нет, только на странице трека
        try:
            n["cover_url"] = _sp_expand("track", key[3:])["cover"]
        except SCError:
            pass
    n.update(title=info.get("title") or n["title"], artist=info.get("artist") or n["artist"], url=page_url(key), via=res["via"])
    if res["via"] == "sc":
        f = res["info"]
        n.update(sc_id=f["sc_id"], auth=f["auth"], policy=f["policy"], transcodings=f["transcodings"], dl_url=f["url"],
                 duration=f["duration"], cover_url=n.get("cover_url") or f["cover_url"])
    else:
        n.update(sc_id=None, dl_url=res["url"], transcodings=[], cover_url=n.get("cover_url") or res["cover"])
    return n
