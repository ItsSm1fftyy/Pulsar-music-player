"""Новая музыка без скачивания: прослушивание потоком, «Моя волна» и страницы исполнителей.

Трек, который слушают «на пробу», скачивается в кэш data/preview и сразу отдаётся плееру,
пока докачивается. Если потом нажать «Скачать», файл берётся из кэша, второй раз сеть не нужна.
"""
import os
import random
import shutil
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

from . import config, ext, i18n, sc, tags, ytdlp

KEEP_FILES = 40
KEEP_BYTES = 300 * 1024 * 1024


class _Load:
    def __init__(self):
        self.done = threading.Event()
        self.error = ""
        self.total = 0  # полный размер файла: известен сразу у цельного mp3, у HLS — когда все куски скачаны


class Previews:
    def __init__(self):
        self.lock = threading.Lock()
        self.active = {}

    @staticmethod
    def path(sc_id):
        return os.path.join(config.PREVIEW, "%s.mp3" % sc_id)

    def kind(self, sc_id):
        """Настоящий формат скачанного файла. Запасной способ (yt-dlp) часто приносит не mp3, а AAC или Opus:
        имя файла остаётся .mp3, а формат записан в отметке .done."""
        p = self.path(sc_id)
        try:
            with open(p + ".done") as f:
                k = f.read().strip()
            if k:
                return k
            with open(p, "rb") as f:
                return tags.sniff_ext(f.read(256)) or "mp3"
        except OSError:
            return "mp3"

    def ready(self, sc_id):
        """Файл скачан целиком. Отметка .done, а не переименование: на Windows открытый файл не переименовать."""
        return os.path.isfile(self.path(sc_id) + ".done") and os.path.isfile(self.path(sc_id))

    def start(self, sc_id):
        sc_id = str(sc_id)
        with self.lock:
            if self.ready(sc_id):
                return None
            st = self.active.get(sc_id)
            if st and not (st.done.is_set() and st.error):
                return st
            st = _Load()
            self.active[sc_id] = st
        threading.Thread(target=self._run, args=(sc_id, st), daemon=True).start()
        return st

    def _run(self, sc_id, st):
        dest = self.path(sc_id)
        t0, via = time.time(), "напрямую"
        try:
            if ext.is_key(sc_id):  # трек из YouTube Music или Spotify: играет то, что нашлось на SoundCloud или YouTube
                found = ext.source(sc_id)
                info = sc.fresh(found["info"]["sc_id"]) if found["via"] == "sc" else {"url": found["url"]}
            else:
                info = sc.fresh(sc_id)
            if info.get("policy") == "BLOCK":
                raise sc.SCError("Трек недоступен для прослушивания")
            try:
                _fetch(info, dest, st)
            except sc.SCError as e:
                if not ytdlp.available() or not info.get("url"):
                    raise
                work = os.path.join(config.TMP, "pv%s" % sc_id)
                via = "через yt-dlp (у трека нет mp3-потока, файл качается целиком)"
                try:
                    res = ytdlp.download(info["url"], work)
                    with open(res["path"], "rb") as src, open(dest, "wb") as out:
                        shutil.copyfileobj(src, out)
                except sc.SCError:
                    raise e
                finally:
                    shutil.rmtree(work, ignore_errors=True)
            with open(dest, "rb") as f:
                real = tags.sniff_ext(f.read(256)) or "mp3"
            with open(dest + ".done", "w") as f:
                f.write(real)
            from . import lyrics as _ly
            _ly._log("ПОТОК sc:%s готов к игре %s за %.1f с" % (sc_id, via, time.time() - t0))
        except Exception as e:  # noqa: BLE001
            st.error = str(e) or "Не удалось загрузить трек"
            try:
                os.remove(dest)
            except OSError:
                pass
        finally:
            st.done.set()
            with self.lock:
                if self.active.get(sc_id) is st and not st.error:
                    self.active.pop(sc_id, None)
            self.prune()

    def prune(self):
        try:
            files = [os.path.join(config.PREVIEW, f) for f in os.listdir(config.PREVIEW) if f.endswith(".mp3")]
        except OSError:
            return
        rows = []
        for p in files:
            try:
                st = os.stat(p)
            except OSError:
                continue  # файл только что удалила другая загрузка
            rows.append((st.st_mtime, st.st_size, p))
        rows.sort(reverse=True)
        total = 0
        for i, (_, size, p) in enumerate(rows):
            total += size
            if i >= KEEP_FILES or total > KEEP_BYTES:
                for x in (p, p + ".done"):
                    try:
                        os.remove(x)
                    except OSError:
                        pass  # файл сейчас играет (Windows не даёт удалить открытый) — уберётся в следующий раз


PREVIEWS = Previews()


def stream(h, sc_id):
    """Отдаёт трек плееру. Готовый файл — как обычный. Недокачанный — с полным размером в заголовках
    (плеер сразу знает длительность) и с перемоткой: запрошенный кусок отдаётся, как только докачается."""
    from .app import ApiError
    p = PREVIEWS.path(sc_id)
    def whole():
        return h.send_file(p, config.MIME.get("." + PREVIEWS.kind(sc_id), "audio/mpeg"), "no-store")
    if PREVIEWS.ready(sc_id):
        try:
            os.utime(p)
        except OSError:
            pass
        return whole()
    st = PREVIEWS.start(sc_id)
    if st is None:
        return whole()
    deadline = time.time() + 45
    while True:
        if st.done.is_set():
            if st.error:
                raise ApiError(st.error, 502)
            return whole()
        if st.total and os.path.isfile(p) and os.path.getsize(p) > 0:
            break
        if time.time() > deadline:
            raise ApiError("SoundCloud не отдаёт поток", 504)
        time.sleep(0.03)
    total = st.total
    start, end, code = 0, total - 1, 200
    rng = h.headers.get("Range")
    if rng and rng.startswith("bytes="):
        a_, _, b_ = rng[6:].split(",")[0].strip().partition("-")
        try:
            if a_ == "":
                start = max(0, total - int(b_))
            else:
                start = int(a_)
                end = min(int(b_), total - 1) if b_ else total - 1
            code = 206
        except ValueError:
            start, end = 0, total - 1
        if start >= total or start > end:
            h.send_response(416)
            h.send_header("Content-Range", "bytes */%d" % total)
            h.send_header("Content-Length", "0")
            h.end_headers()
            return
    h.send_response(code)
    try:
        with open(p, "rb") as f0:
            ext = tags.sniff_ext(f0.read(256)) or "mp3"
    except OSError:
        ext = "mp3"
    h.send_header("Content-Type", config.MIME.get("." + ext, "audio/mpeg"))
    h.send_header("Accept-Ranges", "bytes")
    h.send_header("Cache-Control", "no-store")
    h.send_header("Content-Length", str(end - start + 1))
    if code == 206:
        h.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, total))
    h.end_headers()
    if h.head:
        return
    pos, idle = start, time.time()
    with open(p, "rb") as f:
        f.seek(start)
        while pos <= end:
            avail = os.path.getsize(p)
            if avail > pos:
                chunk = f.read(min(65536, end + 1 - pos, avail - pos))
                if chunk:
                    h.wfile.write(chunk)
                    pos += len(chunk)
                    idle = time.time()
                    continue
            if st.done.is_set() and (st.error or os.path.getsize(p) <= pos):
                h.close_connection = True
                return
            if time.time() - idle > 30:
                h.close_connection = True
                return
            time.sleep(0.03)


def preview_kind(sc_id):
    """Формат трека в кэше прослушанного или None, если его там нет."""
    return PREVIEWS.kind(sc_id) if sc_id and PREVIEWS.ready(sc_id) else None


def take_preview(sc_id, out):
    """Скачать трек, который уже слушали: копия из кэша. True, если получилось."""
    if not sc_id or not PREVIEWS.ready(sc_id):
        return False
    with open(PREVIEWS.path(sc_id), "rb") as src:
        shutil.copyfileobj(src, out)
    return True


def _fetch(info, dest, st):
    """Скачивает трек для прослушивания. Цельный mp3 сразу сообщает размер (плеер знает длительность и может
    перематывать), HLS-куски качаются параллельно, чтобы трек был готов за секунду-две."""
    plan = sc._plan(info.get("transcodings") or []) + sc._plan_opus(info.get("transcodings") or [])
    if not plan:
        raise sc.SCError("У трека нет mp3-потока (возможно, он доступен только по подписке)")
    last = None
    for tc in plan:
        try:
            url = sc._stream_url(tc, info.get("auth"))
            if tc["protocol"] == "progressive":
                got = 0
                with sc._open(url, timeout=30) as r, open(dest, "wb") as out:
                    total = st.total = sc._length(r)
                    read = getattr(r, "read1", r.read)  # read1 отдаёт то, что уже пришло, а не ждёт полные 64 КБ
                    while True:
                        chunk = read(65536)
                        if chunk:
                            out.write(chunk)
                            out.flush()
                            got += len(chunk)
                            continue
                        break
                sc.check_size(got, total)
                st.total = got
            else:
                pl = sc.fetch_text(url)
                if "#EXT-X-KEY" in pl and "METHOD=NONE" not in pl:
                    raise sc.SCError("Поток зашифрован")
                segs = [urllib.parse.urljoin(url, x.strip()) for x in pl.splitlines() if x.strip() and not x.startswith("#")]
                if not segs:
                    raise sc.SCError("Пустой плейлист HLS")
                with ThreadPoolExecutor(max_workers=6) as ex:
                    parts = list(ex.map(lambda u: sc.fetch_bytes(u, limit=20_000_000), segs))
                data = b"".join(parts)
                with open(dest, "wb") as out:
                    out.write(data)
                st.total = len(data)
            return
        except (sc.SCError,) + sc.NET_ERRORS as e:
            st.total = 0
            last = e
    raise sc.SCError("Не удалось загрузить поток: %s" % last)


# ---------------------------------------------------------------- «Моя волна»
GENERIC = ["chill", "lofi hip hop", "indie", "electronic", "phonk"]


def _view(n, reason=""):
    v = sc.public_view(n)
    v["reason"] = reason
    return v


def wave(db, n=20):
    """Похожие треки, которых нет в библиотеке и которые ещё не слушали. Порядок случайный, не больше двух треков одного автора."""
    heard = {r["sc_id"] for r in db.q("SELECT sc_id FROM heard")}
    banned = {r["artist"].lower() for r in db.q("SELECT artist FROM heard WHERE verdict < 0 AND artist != ''")}
    lib = db.q("SELECT sc_id, title, artist, plays, fav, added FROM tracks")
    have = {r["sc_id"] for r in lib if r["sc_id"]}
    now = time.time()
    seeds = [r for r in lib if r["sc_id"]]
    weights = [1 + r["fav"] * 4 + min(r["plays"] or 0, 20) + (3 if now - (r["added"] or 0) < 14 * 86400 else 0) for r in seeds]
    picked = []
    while seeds and len(picked) < 4:
        i = random.choices(range(len(seeds)), weights)[0]
        picked.append(seeds.pop(i))
        weights.pop(i)
    pool = []
    for s in picked:
        try:
            pool += [(x, i18n.tr("Похоже на «%s»") % s["title"]) for x in sc.related(s["sc_id"], 25)]
        except sc.SCError:
            continue
    if len(pool) < n:
        count = {}
        for r in lib:
            if r["artist"]:
                count[r["artist"]] = count.get(r["artist"], 0) + 1 + r["fav"] * 2 + min(r["plays"] or 0, 10)
        artists = sorted(count, key=count.get, reverse=True)[:8]
        random.shuffle(artists)
        for a in artists[:3]:
            try:
                pool += [(x, i18n.tr("Для тех, кто слушает %s") % a) for x in sc.search(a, 15)]
            except sc.SCError:
                continue
    if not pool:
        for q in random.sample(GENERIC, 2):
            try:
                pool += [(x, i18n.tr("Популярное")) for x in sc.search(q, 15)]
            except sc.SCError:
                continue
    random.shuffle(pool)
    out, seen, per = [], set(), {}
    for x, why in pool:
        sid, art = x.get("sc_id"), (x.get("artist") or "").lower()
        if not sid or sid in seen or sid in have or sid in heard or art in banned or not sc.streamable(x):
            continue
        if per.get(art, 0) >= 2:
            continue
        seen.add(sid)
        per[art] = per.get(art, 0) + 1
        out.append(_view(x, why))
        if len(out) >= n:
            break
    return out


def mark(db, sc_id, artist="", verdict=0):
    db.x("INSERT INTO heard(sc_id, artist, verdict, ts) VALUES(?,?,?,?) "
         "ON CONFLICT(sc_id) DO UPDATE SET verdict=MIN(verdict, excluded.verdict), ts=excluded.ts, artist=excluded.artist",
         (str(sc_id), artist or "", int(verdict), int(time.time())))


_yt = {"t": 0, "ok": False}


def _ytdlp_ok():
    """Есть ли yt-dlp: проверка раз в минуту, а не на каждый трек."""
    if time.time() - _yt["t"] > 60:
        _yt["t"], _yt["ok"] = time.time(), ytdlp.available()
    return _yt["ok"]


def tracks_view(db, rows):
    out = []
    for n in rows:
        # без mp3-потока трек всё равно играет через yt-dlp (AAC/Opus), если он установлен
        if not sc.streamable(n) and n.get("policy") != "SNIP" and not (n.get("policy") != "BLOCK" and (sc._plan_opus(n.get("transcodings") or []) or (n.get("transcodings") and _ytdlp_ok()))):
            continue
        v = sc.public_view(n)
        d = db.find_dupe(n.get("sc_id") or None, n.get("url") or None)
        v["lib"] = d["id"] if d else None
        out.append(v)
    return out
