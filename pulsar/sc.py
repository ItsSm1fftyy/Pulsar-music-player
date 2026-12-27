"""Лёгкий клиент SoundCloud на стандартной библиотеке.

Работает так же, как веб-плеер: берёт публичный client_id со страницы сайта,
ходит в api-v2 и скачивает mp3-поток. Если что-то сломается, ytdlp.py подстрахует.
"""
import http.client
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from . import config, i18n


class SCError(Exception):
    pass


class Cancelled(Exception):
    pass


# всё, чем может закончиться обрыв связи: HTTPException (например, IncompleteRead) не входит в OSError
NET_ERRORS = (urllib.error.URLError, http.client.HTTPException, OSError)


_HEADERS = {
    "User-Agent": config.UA,
    "Accept-Language": "en-US,en;q=0.9",
}
_cid_lock = threading.Lock()
_cid = {"v": None}
_CID_FILE = os.path.join(config.DATA, "sc_client_id.txt")

USER_SUB = {"tracks": "tracks", "likes": "likes", "popular-tracks": "toptracks", "reposts": "reposts"}


def _open(url, headers=None, timeout=25, data=None):
    h = dict(_HEADERS)
    if headers:
        h.update(headers)
    return urllib.request.urlopen(urllib.request.Request(url, data=data, headers=h), timeout=timeout)


def _retry(fn, tries=3, name="SoundCloud"):
    last = None
    for i in range(tries):
        try:
            return fn()
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (401, 403, 404, 400):
                raise
        except NET_ERRORS as e:
            last = e
        if i + 1 < tries:
            time.sleep(0.6 * (i + 1))
    raise SCError("Нет связи с %s: %s" % (name, last))


def fetch_text(url, headers=None, limit=6_000_000, name="SoundCloud"):
    def go():
        with _open(url, headers) as r:
            return r.read(limit).decode("utf-8", "replace")
    return _retry(go, name=name)


def fetch_bytes(url, limit=8_000_000):
    def go():
        with _open(url) as r:
            data = r.read(limit)
            # read(limit) при обрыве молча отдаёт то, что успело прийти: сверяем с обещанным размером
            if len(data) < min(limit, _length(r)):
                raise ConnectionError("загрузка оборвалась")
            return data
    return _retry(go)


def _length(r):
    """Размер ответа из заголовка или 0, если сервер его не сообщил."""
    try:
        return int(r.headers.get("Content-Length") or 0)
    except ValueError:
        return 0


# ---------------------------------------------------------------- client_id
def _discover_client_id():
    try:
        html = fetch_text(config.SC_SITE + "/")
    except urllib.error.HTTPError as e:
        raise SCError("SoundCloud вернул ошибку %s" % e.code)
    srcs = re.findall(r'<script[^>]+src="([^"]+\.js[^"]*)"', html)
    for src in reversed(srcs):
        src = urllib.parse.urljoin(config.SC_SITE + "/", src)
        try:
            js = fetch_text(src)
        except (SCError, urllib.error.HTTPError):
            continue
        m = re.search(r'client_id\s*:\s*"([0-9a-zA-Z]{32})"', js)
        if m:
            return m.group(1)
    raise SCError("Не удалось получить доступ к SoundCloud (client_id). Обновите Velvet Needle или установите yt-dlp.")


def client_id(force=False):
    with _cid_lock:
        if not force and _cid["v"]:
            return _cid["v"]
        if not force:
            try:
                with open(_CID_FILE, "r") as f:
                    v = f.read().strip()
                if re.fullmatch(r"[0-9a-zA-Z]{32}", v):
                    _cid["v"] = v
                    return v
            except OSError:
                pass
        v = _discover_client_id()
        _cid["v"] = v
        try:
            with open(_CID_FILE, "w") as f:
                f.write(v)
        except OSError:
            pass
        return v


def api(path, **params):
    """GET к api-v2. При 401/403 один раз обновляет client_id."""
    for attempt in (0, 1):
        q = {k: v for k, v in params.items() if v is not None}
        q["client_id"] = client_id(force=attempt == 1)
        url = path if path.startswith("http") else config.SC_API + path
        url = re.sub(r"([?&])client_id=[^&]*&?", r"\1", url).rstrip("?&")
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(q)
        try:
            def go():
                with _open(url, {"Accept": "application/json", "Referer": config.SC_SITE + "/"}) as r:
                    return json.loads(r.read().decode("utf-8", "replace"))
            return _retry(go)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403) and attempt == 0:
                continue
            if e.code == 404:
                raise SCError("Не найдено на SoundCloud (404)")
            raise SCError("SoundCloud вернул ошибку %s" % e.code)
        except ValueError:
            raise SCError("SoundCloud вернул неожиданный ответ")
    raise SCError("SoundCloud недоступен")


# ---------------------------------------------------------------- модель трека
def _split_title(title, uploader, meta_artist=""):
    """«Артист - Трек» из названия, иначе артист из метаданных или автор загрузки."""
    for sep in (" - ", " – ", " — "):
        if sep in title:
            a, b = title.split(sep, 1)
            if a.strip() and b.strip() and len(a) <= 60:
                return a.strip(), b.strip()
    return (meta_artist or uploader or "").strip(), title


def norm_track(t):
    user = t.get("user") or {}
    pm = t.get("publisher_metadata") or {}
    uploader = user.get("username") or ""
    raw_title = (t.get("title") or "").strip() or i18n.tr("Без названия")
    artist, title = _split_title(raw_title, uploader, pm.get("artist") or "")
    tcs = []
    for tc in ((t.get("media") or {}).get("transcodings") or []):
        fmt = tc.get("format") or {}
        tcs.append({"url": tc.get("url"), "protocol": fmt.get("protocol"),
                    "mime": fmt.get("mime_type") or "", "preset": tc.get("preset") or ""})
    return {
        "sc_id": str(t["id"]) if t.get("id") is not None else None,
        "title": title,
        "artist": artist,
        "uploader": uploader,
        "album": pm.get("album_title") or "",
        "duration": (t.get("full_duration") or t.get("duration") or 0) / 1000.0,
        "cover_url": t.get("artwork_url") or user.get("avatar_url") or "",
        "url": t.get("permalink_url") or "",
        "plays": t.get("playback_count") or 0,
        "policy": t.get("policy") or "",
        "auth": t.get("track_authorization") or "",
        "transcodings": tcs,
    }


def public_view(n):
    """Что отдаём интерфейсу: без служебных ссылок на потоки."""
    cover = n.get("cover_url") or ""
    if cover:
        cover = cover.replace("-large.", "-t200x200.").replace("=w544-h544", "=w226-h226")
    return {"sc_id": n.get("sc_id"), "title": n["title"], "artist": n.get("artist", ""),
            "duration": n.get("duration", 0), "cover": cover, "url": n.get("url", ""),
            "plays": n.get("plays", 0), "snip": n.get("policy") == "SNIP"}


def _is_track(t):
    return isinstance(t, dict) and t.get("kind", "track") == "track" and t.get("policy") != "BLOCK" \
        and bool(t.get("title"))


def search(q, limit=24, offset=0):
    d = api("/search/tracks", q=q, limit=limit, offset=offset, linked_partitioning=1)
    return [norm_track(t) for t in d.get("collection") or [] if _is_track(t)]


def hydrate(items):
    """Плейлисты содержат «заглушки» только с id: добираем метаданные пачками по 50."""
    need = [str(i["id"]) for i in items if isinstance(i, dict) and not i.get("title") and i.get("id") is not None]
    got = {}
    for k in range(0, len(need), 50):
        chunk = need[k:k + 50]
        try:
            for t in api("/tracks", ids=",".join(chunk)) or []:
                got[str(t.get("id"))] = t
        except SCError:
            continue
    res = []
    for i in items:
        if not isinstance(i, dict):
            continue
        if not i.get("title"):
            i = got.get(str(i.get("id")))
        if i and i.get("title"):
            res.append(i)
    return res


def follow_short(url):
    if urllib.parse.urlparse(url).netloc.lower() in ("on.soundcloud.com", "soundcloud.app.goo.gl"):
        try:
            with _open(url) as r:
                url = r.geturl()
        except NET_ERRORS:
            return url
    # ссылка из мобильной версии сайта: те же страницы, но API знает только основной адрес
    return re.sub(r"(?i)^(https?://)m\.soundcloud\.com(?=[/?#]|$)", r"\1soundcloud.com", url)


def _paged(path):
    items, next_url, n = [], None, 0
    first = True
    while n < 40:
        n += 1
        d = api(path, limit=200, linked_partitioning=1) if first else api(next_url)
        first = False
        for it in d.get("collection") or []:
            if not isinstance(it, dict):
                continue
            t = it if it.get("kind") == "track" else (it.get("track") if isinstance(it.get("track"), dict) else None)
            if t:
                items.append(t)
        next_url = d.get("next_href")
        if not next_url or len(items) >= 1500:
            break
    return items


_cache = {}


def expand(url):
    """Ссылка на трек, плейлист или профиль → {'kind','title','cover','tracks':[norm]}."""
    url = url.strip()
    if "://" not in url:
        url = "https://" + url
    url = follow_short(url)
    hit = _cache.get(url)
    if hit and time.time() - hit[0] < 600:
        return hit[1]
    pu = urllib.parse.urlparse(url)
    site_host = urllib.parse.urlparse(config.SC_SITE).netloc
    if not (pu.netloc.endswith("soundcloud.com") or pu.netloc == site_host):
        raise SCError("Это не ссылка на SoundCloud")
    parts = [p for p in pu.path.split("/") if p]
    sub = None
    target = url
    if len(parts) == 2 and parts[1] in USER_SUB:
        sub = parts[1]
        target = "%s://%s/%s" % (pu.scheme, pu.netloc, parts[0])
    obj = api("/resolve", url=target)
    kind = obj.get("kind")
    if kind == "track":
        tracks = [obj]
        res = {"kind": "track", "title": obj.get("title") or "", "cover": obj.get("artwork_url") or ""}
    elif kind in ("playlist", "system-playlist"):
        tracks = hydrate(obj.get("tracks") or [])
        res = {"kind": "playlist", "title": obj.get("title") or i18n.tr("Плейлист"),
               "cover": obj.get("artwork_url") or (tracks[0].get("artwork_url") if tracks else "") or ""}
    elif kind == "user":
        ep = USER_SUB.get(sub or "tracks")
        tracks = hydrate(_paged("/users/%s/%s" % (obj["id"], ep)))
        label = i18n.tr({"tracks": "треки", "likes": "понравившиеся", "toptracks": "популярное", "reposts": "репосты"}[ep])
        res = {"kind": "user", "title": "%s: %s" % (obj.get("username") or "SoundCloud", label),
               "cover": obj.get("avatar_url") or ""}
    else:
        raise SCError("Эта ссылка не похожа на трек или плейлист SoundCloud")
    res["tracks"] = [norm_track(t) for t in tracks if _is_track(t)]
    _cache[url] = (time.time(), res)
    while len(_cache) > 3:
        _cache.pop(next(iter(_cache)))
    return res


def fresh(sc_id):
    """Свежие данные трека: токены потоков живут недолго."""
    t = api("/tracks/%s" % sc_id)
    return norm_track(t)


# ---------------------------------------------------------------- скачивание
def cover_variants(cover_url):
    """(крупная, маленькая) — у SoundCloud размер задаётся суффиксом в имени."""
    if not cover_url:
        return None, None
    if "-large." in cover_url:
        return cover_url.replace("-large.", "-t500x500."), cover_url
    if "-t500x500." in cover_url:
        return cover_url, cover_url.replace("-t500x500.", "-large.")
    return cover_url, cover_url


def _stream_url(tc, auth):
    if not tc.get("url"):
        raise SCError("Пустая ссылка на поток")
    d = api(tc["url"], track_authorization=auth or None)
    u = d.get("url")
    if not u:
        raise SCError("Пустая ссылка на поток")
    return u


def _plan(tcs):
    prog = [t for t in tcs if t.get("protocol") == "progressive" and "mpeg" in t.get("mime", "")]
    hls = [t for t in tcs if t.get("protocol") == "hls" and "mpeg" in t.get("mime", "")]
    return prog + hls


def _plan_opus(tcs):
    """Opus по HLS: куски Ogg склеиваются байтами, и Chromium играет результат. Нужен для треков без mp3-потока."""
    return [t for t in tcs if t.get("protocol") == "hls" and "ogg" in t.get("mime", "") and "opus" in t.get("mime", "").lower()]


def download(info, dest, header=b"", progress=None, cancelled=None):
    """Скачивает mp3 в dest. Сначала прямой поток, затем HLS-сегменты (mp3 склеиваются байтами)."""
    plan = _plan(info.get("transcodings") or [])
    if not plan:
        raise SCError("У трека нет mp3-потока (возможно, он доступен только по подписке)")
    last = None
    for tc in plan:
        try:
            url = _stream_url(tc, info.get("auth"))
            with open(dest, "wb") as out:
                out.write(header)
                if tc["protocol"] == "progressive":
                    _copy_progressive(url, out, progress, cancelled)
                else:
                    _copy_hls(url, out, progress, cancelled)
            return
        except Cancelled:
            raise
        except (SCError,) + NET_ERRORS as e:
            last = e
    raise SCError("Не удалось скачать поток: %s" % last)


def _copy_progressive(url, out, progress, cancelled):
    with _open(url, timeout=30) as r:
        total = _length(r)
        got = 0
        while True:
            if cancelled and cancelled():
                raise Cancelled()
            chunk = r.read(65536)
            if not chunk:
                break
            out.write(chunk)
            got += len(chunk)
            if progress and total:
                progress(min(0.99, got / total))
        check_size(got, total)


def check_size(got, total):
    """Обрыв связи посреди файла выглядит как обычный конец: без этой проверки в библиотеку попадал трек без хвоста."""
    if got < 1024:
        raise SCError("Слишком короткий файл")
    if got < total:
        raise SCError("Загрузка оборвалась")


def _copy_hls(url, out, progress, cancelled):
    pl = fetch_text(url)
    if "#EXT-X-KEY" in pl and "METHOD=NONE" not in pl:
        raise SCError("Поток зашифрован")
    segs = [urllib.parse.urljoin(url, l.strip()) for l in pl.splitlines() if l.strip() and not l.startswith("#")]
    if not segs:
        raise SCError("Пустой плейлист HLS")
    for i, s in enumerate(segs):
        if cancelled and cancelled():
            raise Cancelled()
        out.write(fetch_bytes(s, limit=20_000_000))
        if progress:
            progress(min(0.99, (i + 1) / len(segs)))


# ---------------------------------------------------------------- открытие новой музыки
def related(sc_id, limit=20):
    """Похожие треки, как в блоке «Related tracks» на сайте."""
    d = api("/tracks/%s/related" % sc_id, limit=limit)
    return [norm_track(t) for t in d.get("collection") or [] if _is_track(t)]


def _small(url):
    return (url or "").replace("-large.", "-t200x200.")


def norm_user(u):
    return {"id": str(u.get("id")), "name": u.get("username") or u.get("full_name") or "SoundCloud",
            "avatar": _small(u.get("avatar_url")), "followers": u.get("followers_count") or 0,
            "tracks": u.get("track_count") or 0, "url": u.get("permalink_url") or "", "city": u.get("city") or ""}


def search_users(q, limit=12):
    d = api("/search/users", q=q, limit=limit)
    return [norm_user(u) for u in d.get("collection") or [] if isinstance(u, dict) and u.get("id") is not None]


def user(uid):
    return norm_user(api("/users/%s" % uid))


def _big(url, size="t500x500"):
    return (url or "").replace("-large.", "-%s." % size).replace("-t200x200.", "-%s." % size)


def user_full(uid):
    """Профиль целиком: шапка-баннер, описание, счётчики. Для страницы исполнителя."""
    u = api("/users/%s" % uid)
    v = norm_user(u)
    visuals = ((u.get("visuals") or {}).get("visuals") or [])
    badges = u.get("badges") or {}
    v.update({
        "username": u.get("username") or "", "full_name": (u.get("full_name") or "").strip(),
        "avatar_big": _big(u.get("avatar_url")), "banner": visuals[0].get("visual_url") if visuals else "",
        "bio": (u.get("description") or "").strip()[:4000], "country": u.get("country_code") or "",
        "followings": u.get("followings_count") or 0, "playlists": u.get("playlist_count") or 0,
        "likes": u.get("likes_count") or u.get("public_favorites_count") or 0, "reposts": u.get("reposts_count") or 0,
        "verified": bool(u.get("verified") or badges.get("verified")), "pro": bool(badges.get("pro") or badges.get("pro_unlimited")),
        "since": (u.get("created_at") or "")[:4],
    })
    return v


SET_TYPE = {"album": "Альбом", "ep": "EP", "single": "Сингл", "compilation": "Сборник"}


def norm_set(p):
    """Альбом или плейлист SoundCloud: для полок и страницы плейлиста."""
    user = p.get("user") or {}
    st = (p.get("set_type") or ("album" if p.get("is_album") else "")).lower()
    date = p.get("release_date") or p.get("published_at") or p.get("display_date") or p.get("created_at") or ""
    tracks = p.get("tracks") or []
    cover = p.get("artwork_url") or next((t.get("artwork_url") for t in tracks if isinstance(t, dict) and t.get("artwork_url")), "") or user.get("avatar_url") or ""
    return {"id": str(p.get("id")), "title": (p.get("title") or i18n.tr("Без названия")).strip(), "cover": _small(cover), "cover_big": _big(cover),
            "count": p.get("track_count") or len(tracks), "duration": (p.get("duration") or 0) / 1000.0, "year": date[:4],
            "likes": p.get("likes_count") or 0, "url": p.get("permalink_url") or "", "type": i18n.tr(SET_TYPE.get(st, "Плейлист")),
            "album": st in SET_TYPE, "artist": user.get("username") or "", "artist_id": str(user.get("id") or ""),
            "desc": (p.get("description") or "").strip()[:2000]}


def _coll(path, limit=40, **kw):
    d = api(path, limit=limit, linked_partitioning=1, **kw)
    return [x for x in (d.get("collection") or []) if isinstance(x, dict)]


def user_sets(uid, kind):
    """Альбомы (albums) или плейлисты без альбомов (playlists)."""
    ep = "albums" if kind == "albums" else "playlists_without_albums"
    return [norm_set(p) for p in _coll("/users/%s/%s" % (uid, ep))]


def user_mixed(uid, kind):
    """Репосты или лайки: вперемешку треки и плейлисты. Возвращает (треки, плейлисты)."""
    path = "/stream/users/%s/reposts" % uid if kind == "reposts" else "/users/%s/likes" % uid
    tracks, sets = [], []
    for it in _coll(path, limit=60):
        t, pl = it.get("track"), it.get("playlist")
        if _is_track(t):
            tracks.append(norm_track(t))
        elif isinstance(pl, dict) and pl.get("id") is not None:
            sets.append(norm_set(pl))
    return tracks, sets


def related_users(uid):
    try:
        rows = _coll("/users/%s/relatedartists" % uid, limit=20)
    except SCError:
        return []
    return [norm_user(u) for u in rows if u.get("id") is not None]


def playlist(pid):
    """Плейлист или альбом SoundCloud целиком, с треками."""
    p = api("/playlists/%s" % pid, representation="full")
    info = norm_set(p)
    tracks = [norm_track(t) for t in hydrate(p.get("tracks") or []) if _is_track(t)]
    return info, tracks


def user_tracks(uid, kind="toptracks", limit=50):
    """Треки исполнителя: популярные (toptracks) или все по дате (tracks)."""
    d = api("/users/%s/%s" % (uid, kind), limit=limit, linked_partitioning=1)
    out = []
    for it in d.get("collection") or []:
        t = it if isinstance(it, dict) and it.get("kind", "track") == "track" else (it.get("track") if isinstance(it, dict) else None)
        if _is_track(t):
            out.append(norm_track(t))
    return out


def streamable(n):
    """Есть ли у трека поток, который Velvet Needle умеет проиграть (mp3 целиком или кусками)."""
    return bool(_plan(n.get("transcodings") or [])) and n.get("policy") not in ("SNIP", "BLOCK")
