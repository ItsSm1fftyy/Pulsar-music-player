"""HTTP-сервер плеера: стандартная библиотека, только 127.0.0.1."""
import json
import mimetypes
import os
import re
import site
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import clips, config, core, discover, db as dbmod, ext, i18n, jobs as jobsmod, launcher, lyrics, overlay, sc, stats, tags, ytdlp

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("font/woff", ".woff")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("image/svg+xml", ".svg")

ROUTES = []
shutdown_event = threading.Event()


class ApiError(Exception):
    def __init__(self, msg, code=400):
        super().__init__(msg)
        self.code = code


def route(method, pattern):
    rx = re.compile(pattern)

    def deco(fn):
        ROUTES.append((method, rx, fn))
        return fn
    return deco


class Pulsar:
    """Общее состояние приложения."""

    def __init__(self):
        config.ensure_dirs()
        self.settings = config.Settings()
        self.db = dbmod.DB(config.DB_PATH)
        self.jobs = jobsmod.Jobs(self.concurrency)
        self.lib = core.Library(self.db, self.settings, self.jobs)
        self.lib.cleanup_leftovers()
        migrate_backgrounds()
        # файлы, где за mp3-тегом спрятан AAC/Opus, браузер не открывает, а у старых записей неполная длительность:
        # чиним в фоне при запуске
        threading.Thread(target=self.lib.repair, daemon=True, name="repair").start()
        self.port = 0

    def rev(self):
        return self.db.rev

    def concurrency(self):
        """Сколько загрузок идёт одновременно (настройка, от 1 до 4)."""
        try:
            return max(1, min(4, int(self.settings.get("concurrency", 2) or 2)))
        except (TypeError, ValueError):
            return 2


APP = None


def rss_mb():
    """Память процесса сервера в МБ (для вкладки «Система»)."""
    try:
        if sys.platform.startswith("linux"):
            with open("/proc/self/statm") as f:
                return int(f.read().split()[1]) * os.sysconf("SC_PAGE_SIZE") / 1048576
        if sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            class PMC(ctypes.Structure):
                _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                            ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                            ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                            ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                            ("QuotaNonPagedPoolUsage", ctypes.c_size_t), ("PagefileUsage", ctypes.c_size_t),
                            ("PeakPagefileUsage", ctypes.c_size_t)]
            pmc = PMC()
            pmc.cb = ctypes.sizeof(PMC)
            # без типов ctypes обрезает дескриптор до 32 бит, и память всегда показывалась как 0
            kernel = ctypes.WinDLL("kernel32")
            kernel.GetCurrentProcess.restype = wintypes.HANDLE
            info = ctypes.WinDLL("psapi").GetProcessMemoryInfo
            info.argtypes = [wintypes.HANDLE, ctypes.POINTER(PMC), wintypes.DWORD]
            info(kernel.GetCurrentProcess(), ctypes.byref(pmc), pmc.cb)
            return pmc.WorkingSetSize / 1048576
        out = subprocess.run(["ps", "-o", "rss=", "-p", str(os.getpid())], capture_output=True, text=True)
        return int(out.stdout.strip()) / 1024
    except Exception:  # noqa: BLE001
        return 0.0


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "VelvetNeedle"

    def log_message(self, *a):
        pass

    # ------------------------------------------------------------ диспетчер
    def do_GET(self):
        self.dispatch("GET")

    def do_HEAD(self):
        self.dispatch("GET", head=True)

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_PATCH(self):
        self.dispatch("PATCH")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def guard(self, method):
        host = (self.headers.get("Host") or "").lower()
        port = str(APP.port)
        if host not in ("127.0.0.1:" + port, "localhost:" + port):
            self.fail(403, "Запрещено")
            return False
        if method != "GET":
            origin = self.headers.get("Origin")
            if origin and origin.lower() not in ("http://127.0.0.1:" + port, "http://localhost:" + port):
                self.fail(403, "Запрещено")
                return False
            if self.headers.get("X-Pulsar") != "1":
                self.fail(403, "Нужен заголовок X-Pulsar")
                return False
        return True

    def dispatch(self, method, head=False):
        self.head = head
        i18n.set_lang(self.headers.get("X-Pulsar-Lang"))  # язык окна: на нём ошибки и подписи загрузок
        try:
            self.body_left = max(0, int(self.headers.get("Content-Length") or 0))
        except ValueError:
            self.body_left = 0
            self.close_connection = True  # где кончается этот запрос, неизвестно: соединение дальше не используем
        try:
            if not self.guard(method):
                return
            u = urllib.parse.urlparse(self.path)
            self.q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
            for m, rx, fn in ROUTES:
                if m == method:
                    mt = rx.fullmatch(u.path)
                    if mt:
                        return fn(self, *mt.groups())
            self.fail(404, "Не найдено")
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError):
            self.close_connection = True
        except ApiError as e:
            self.fail(e.code, str(e))
        except (sc.SCError, lyrics.LyricsError, ValueError) as e:
            self.fail(502 if not isinstance(e, ValueError) else 400, str(e))
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            try:
                self.fail(500, "%s: %s" % (type(e).__name__, e))
            except OSError:
                pass

    # ------------------------------------------------------------ ответы
    def read_body(self, limit=5_000_000):
        n = self.body_left
        if n > limit:
            raise ApiError("Слишком большой запрос", 413)
        data = self.rfile.read(n) if n else b""
        self.body_left = 0
        return data

    def json_body(self):
        raw = self.read_body()
        if not raw:
            return {}
        try:
            d = json.loads(raw.decode("utf-8"))
        except ValueError:
            raise ApiError("Неверный JSON")
        return d if isinstance(d, dict) else {}

    def drain(self, limit=400_000_000):
        """Дочитать тело запроса, который не понадобился. Если ответить и закрыть соединение раньше, Windows рвёт его,
        и вместо «формат не поддерживается» окно видит «сервер не отвечает»."""
        if self.body_left > limit:
            return
        self.connection.settimeout(10)
        try:
            while self.body_left > 0:
                chunk = self.rfile.read(min(65536, self.body_left))
                if not chunk:
                    break
                self.body_left -= len(chunk)
        except OSError:
            pass
        finally:
            self.connection.settimeout(None)

    def send_bytes(self, code, body, ctype, extra=None):
        if self.body_left:
            self.drain()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        if self.body_left:
            self.send_header("Connection", "close")
            self.close_connection = True
        self.end_headers()
        if not self.head:
            self.wfile.write(body)

    def json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_bytes(code, body, "application/json; charset=utf-8", {"Cache-Control": "no-store"})

    def fail(self, code, msg):
        self.json({"error": i18n.tr_msg(msg)}, code)

    def send_file(self, path, ctype, cache="no-cache"):
        size = os.path.getsize(path)
        start, end, code = 0, size - 1, 200
        rng = self.headers.get("Range")
        if rng and rng.startswith("bytes="):
            a, _, b = rng[6:].split(",")[0].strip().partition("-")
            try:
                if a == "":
                    start = max(0, size - int(b))
                else:
                    start = int(a)
                    end = min(int(b), size - 1) if b else size - 1
            except ValueError:
                start, end = 0, size - 1
            if start > end or start >= size:
                self.send_response(416)
                self.send_header("Content-Range", "bytes */%d" % size)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            code = 206
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", cache)
        self.send_header("Content-Length", str(end - start + 1))
        if code == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.end_headers()
        if self.head:
            return
        with open(path, "rb") as f:
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(65536, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)


# ================================================================ статика
@route("GET", r"/")
def index(h):
    h.send_file(os.path.join(config.WEB, "index.html"), "text/html; charset=utf-8")


@route("GET", r"/static/(.+)")
def static(h, rel):
    rel = urllib.parse.unquote(rel)
    full = os.path.normpath(os.path.join(config.WEB, rel))
    if not full.startswith(config.WEB + os.sep) or not os.path.isfile(full):
        raise ApiError("Не найдено", 404)
    ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
    if ctype.startswith("text/") or ctype.endswith("javascript"):
        ctype += "; charset=utf-8"
    cache = "public, max-age=31536000, immutable" if rel.startswith("fonts/") else "no-cache"
    h.send_file(full, ctype, cache)


# ================================================================ состояние
@route("GET", r"/api/ping")
def ping(h):
    h.json({"app": "pulsar", "version": config.VERSION})


@route("GET", r"/api/state")
def state(h):
    h.json({"tracks": APP.db.public_tracks(), "playlists": APP.db.playlists(),
            "settings": APP.settings.all(), "rev": APP.rev(), "overlay": overlay.SUPPORTED})


@route("GET", r"/api/jobs")
def jobs_list(h):
    h.json({"jobs": APP.jobs.views(), "rev": APP.rev(), "active": APP.jobs.active()})


@route("POST", r"/api/jobs/cancel")
def jobs_cancel(h):
    d = h.json_body()
    APP.jobs.cancel(d.get("id"))
    h.json({"ok": True})


@route("POST", r"/api/jobs/clear")
def jobs_clear(h):
    h.read_body()
    APP.jobs.clear_finished()
    h.json({"ok": True})


def _browsers():
    """Какие браузеры найдены, какой выбран в настройках и какой реально откроется при следующем запуске."""
    found = launcher.detect()
    pref = APP.settings.get("browser") or "auto"
    active, _ = launcher.choose(pref)
    return {"found": [{"id": k, "label": launcher.LABELS[k]} for k in found], "pref": pref, "active": active}


@route("GET", r"/api/status")
def status(h):
    h.json({"version": config.VERSION, "python": sys.version.split()[0], "rss_mb": round(rss_mb(), 1),
            "ytdlp": ytdlp.version() if ytdlp.available() else None, "data": config.DATA,
            "tracks": len(APP.db.public_tracks()), "threads": threading.active_count(),
            "jobs": APP.jobs.active(), "browsers": _browsers()})


@route("POST", r"/api/settings")
def settings_save(h):
    APP.settings.replace(h.json_body())
    APP.jobs.retune()  # могла измениться настройка «одновременных загрузок»
    h.json({"ok": True})


# островок поверх всех окон: страница присылает трек и вид, нажатия забирает долгим запросом (см. overlay.py)
@route("POST", r"/api/overlay")
def overlay_state(h):
    d = h.json_body()
    overlay.HUB.update(str(d.get("client") or "")[:40], d)
    h.json({"ok": overlay.SUPPORTED})


@route("GET", r"/api/overlay/events")
def overlay_events(h):
    try:
        since = int(h.q.get("v") or 0)
    except ValueError:
        since = 0
    h.json(overlay.HUB.events(h.q.get("client", "")[:40], since))


@route("POST", r"/api/shutdown")
def shutdown(h):
    h.read_body()
    h.json({"ok": True})
    shutdown_event.set()


@route("POST", r"/api/open-folder")
def open_folder(h):
    h.read_body()
    path = config.MUSIC
    try:
        if sys.platform == "win32":
            os.startfile(path)  # noqa: S606
        elif sys.platform == "darwin":
            subprocess.Popen(["open", path])
        else:
            subprocess.Popen(["xdg-open", path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        pass
    h.json({"path": path})


# ================================================================ файлы
def _track_or_404(tid):
    tr = APP.db.track(int(tid))
    if not tr:
        raise ApiError("Трек не найден", 404)
    return tr


_LY_STARTED = set()  # треки, для которых фоновый поиск текста уже запущен в этом процессе


@route("GET", r"/api/audio/(\d+)")
def audio(h, tid):
    tr = _track_or_404(tid)
    # текст ищем в фоне, пока трек играет: запуск здесь, а не в интерфейсе, поэтому отдача файла ничего не ждёт
    if not tr["lyrics"] and tr["id"] not in _LY_STARTED and APP.settings.get("auto_lyrics", True):
        _LY_STARTED.add(tr["id"])
        APP.lib.queue_lyrics(tr["id"])
    path = APP.lib.audio_path(tr)
    if not os.path.isfile(path):
        raise ApiError("Файл не найден на диске", 404)
    ext = os.path.splitext(path)[1].lower()
    h.send_file(path, config.MIME.get(ext, "application/octet-stream"), "no-store")


@route("GET", r"/api/audio/(\d+)/check")
def audio_check(h, tid):
    """Плеер не смог открыть трек: что с файлом. Если это AAC под видом mp3 — сразу чиним."""
    tr = _track_or_404(tid)
    path = APP.lib.audio_path(tr)
    if not os.path.isfile(path):
        h.json({"exists": False, "sc": bool(tr["sc_id"] or ext.key_of(tr["sc_url"]))})
        return
    if APP.lib.repair_formats([tr["id"]]):
        h.json({"exists": True, "fixed": True})
        return
    try:
        with open(path, "rb") as f:
            head = f.read(4096)
    except OSError:
        head = b""
    n = tags._id3_len(head)
    real = tags.sniff_ext(head[n:n + 256] if n and n < len(head) else head)
    h.json({"exists": True, "fixed": False, "size": os.path.getsize(path), "ext": os.path.splitext(path)[1].lstrip(".").lower(),
            "real": real, "sc": bool(tr["sc_id"] or ext.key_of(tr["sc_url"]))})


@route("POST", r"/api/tracks/(\d+)/redownload")
def track_redownload(h, tid):
    tr = _track_or_404(tid)
    try:
        job = APP.lib.redownload(tr["id"])
    except sc.SCError as e:
        raise ApiError(str(e))
    h.json({"job": job.id if hasattr(job, "id") else job})


# ================================================================ история и статистика
@route("POST", r"/api/history")
def history_add(h):
    """Плеер сообщает, что трек отзвучал: сколько секунд и откуда его включили."""
    d = h.json_body()
    try:
        secs = max(0.0, min(6 * 3600.0, float(d.get("secs") or 0)))
        dur = max(0.0, float(d.get("dur") or 0))
        now = int(time.time())
        ts = max(0, min(now, int(d.get("ts") or now)))
    except (TypeError, ValueError, OverflowError):
        raise ApiError("Неверные данные")
    if secs < 5:
        h.json({"ok": False})
        return
    tid = d.get("tid")
    tid = int(tid) if isinstance(tid, (int, float)) and APP.db.track(int(tid)) else None
    APP.db.add_history(ts=ts, tid=tid, sc_id=str(d.get("sc_id") or "")[:40] or None,
                       title=str(d.get("title") or "")[:300], artist=str(d.get("artist") or "")[:200],
                       cover=str(d.get("cover") or "")[:500], secs=round(secs, 1), dur=round(dur, 1), ctx=str(d.get("ctx") or "")[:40])
    h.json({"ok": True})


@route("GET", r"/api/stats")
def stats_get(h):
    rng = h.q.get("range", "month")
    h.json(stats.compute(APP.db, rng if rng in stats.RANGES else "month"))


# Журнал ошибок воспроизведения: что именно сказал браузер. Пригодится, если ошибка повторится.
@route("POST", r"/api/log/playback")
def log_playback(h):
    d = h.json_body()
    line = "%s\t%s\t%s\t%s\t%s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), str(d.get("id"))[:40], str(d.get("code"))[:4],
                                       str(d.get("msg") or "")[:300].replace("\n", " "), str(d.get("what") or "")[:80])
    p = os.path.join(config.DATA, "playback-errors.log")
    try:
        if os.path.isfile(p) and os.path.getsize(p) > 200_000:
            with open(p, "r", encoding="utf-8", errors="replace") as f:
                keep = f.readlines()[-300:]
            with open(p, "w", encoding="utf-8") as f:
                f.writelines(keep)
        with open(p, "a", encoding="utf-8") as f:
            f.write(line)
    except OSError:
        pass
    h.json({"ok": True})


def _sniff(data_head):
    return "image/png" if data_head[:4] == b"\x89PNG" else "image/jpeg"


@route("GET", r"/api/cover/(\d+)")
def cover_get(h, tid):
    tid = int(tid)
    small = h.q.get("s") == "1"
    p = APP.lib.cover_path(tid, small and not h.q.get("raw"))
    if not p:
        raise ApiError("Нет обложки", 404)
    with open(p, "rb") as f:
        head = f.read(4)
    h.send_file(p, _sniff(head), "public, max-age=86400")


@route("PUT", r"/api/cover/(\d+)")
def cover_put(h, tid):
    """Интерфейс присылает ужатые обложки: сначала маленькую (?s=1), затем крупную с ?final=1."""
    tid = int(tid)
    _track_or_404(tid)
    data = h.read_body(8_000_000)
    if len(data) < 100:
        raise ApiError("Пустая обложка")
    name = "%d_s.jpg" % tid if h.q.get("s") == "1" else "%d.jpg" % tid
    with open(os.path.join(config.COVERS, name), "wb") as f:
        f.write(data)
    if h.q.get("final") == "1":
        APP.db.update_track(tid, cover=2)
    h.json({"ok": True})


# ---------------------------------------------------------------- галерея обоев: все загруженные фото и GIF хранятся
# в data/wallpapers/<вид>-<номер>.<расширение>; вид (photo или gif) определяется по самому файлу.
BG_MIME = {"gif": "image/gif", "png": "image/png", "webp": "image/webp", "jpg": "image/jpeg"}
WP_ID = re.compile(r"(photo|gif)-[a-z0-9]{1,24}")


def _wp_dir():
    d = os.path.join(config.DATA, "wallpapers")
    os.makedirs(d, exist_ok=True)
    return d


def _wp_sniff(data):
    head = data[:4]
    if head == b"GIF8":
        return "gif", "gif"
    if head == b"\x89PNG":
        return "png", "photo"
    if head[:3] == b"\xff\xd8\xff":
        return "jpg", "photo"
    if head == b"RIFF" and data[8:12] == b"WEBP":
        return "webp", "gif" if b"ANIM" in data[12:4096] else "photo"
    return None, None


def _wp_items():
    out = []
    for name in os.listdir(_wp_dir()):
        stem, _, ext = name.rpartition(".")
        if WP_ID.fullmatch(stem) and ext in BG_MIME:
            full = os.path.join(_wp_dir(), name)
            out.append({"id": stem, "kind": stem.split("-")[0], "ext": ext, "size": os.path.getsize(full), "ts": int(os.path.getmtime(full)),
                        "thumb": os.path.isfile(os.path.join(_wp_dir(), "thumbs", stem + ".jpg"))})
    def when(x):  # время загрузки зашито в номер (миллисекунды), у перенесённых из старых версий его нет
        try:
            return int(x["id"].split("-", 1)[1][:-4], 16)
        except ValueError:  # legacy или файл, который положили в папку руками
            return x["ts"] * 1000
    out.sort(key=when, reverse=True)
    return out


def _wp_path(wid):
    if not WP_ID.fullmatch(wid or ""):
        raise ApiError("Нет таких обоев", 404)
    for ext in BG_MIME:
        p = os.path.join(_wp_dir(), "%s.%s" % (wid, ext))
        if os.path.isfile(p):
            return p, ext
    raise ApiError("Нет таких обоев", 404)


def migrate_backgrounds():
    """Фон прежних версий (одно место или места «фото» и «GIF») переезжает в галерею."""
    for name in ("background-photo", "background-gif", "background"):
        for ext in BG_MIME:
            old = os.path.join(config.DATA, "%s.%s" % (name, ext))
            if not os.path.isfile(old):
                continue
            kind = "gif" if (name.endswith("gif") or (name == "background" and ext == "gif")) else "photo"
            new = os.path.join(_wp_dir(), "%s-legacy.%s" % (kind, ext))
            if os.path.exists(new):
                continue
            try:
                os.replace(old, new)
            except OSError:
                pass


@route("GET", r"/api/wallpapers")
def wp_list(h):
    h.json({"items": _wp_items()})


@route("PUT", r"/api/wallpapers")
def wp_add(h):
    data = h.read_body(40_000_000)
    ext, kind = _wp_sniff(data)
    if not ext:
        raise ApiError("Нужна картинка: GIF, PNG, JPG или WebP")
    wid = "%s-%x%s" % (kind, int(time.time() * 1000), os.urandom(2).hex())
    with open(os.path.join(_wp_dir(), "%s.%s" % (wid, ext)), "wb") as f:
        f.write(data)
    h.json({"id": wid, "kind": kind, "ext": ext, "size": len(data)})


@route("GET", r"/api/wallpapers/([a-z0-9-]+)")
def wp_get(h, wid):
    p, ext = _wp_path(wid)
    h.send_file(p, BG_MIME[ext], "public, max-age=31536000, immutable")


@route("DELETE", r"/api/wallpapers/([a-z0-9-]+)")
def wp_del(h, wid):
    p, _ = _wp_path(wid)
    os.remove(p)
    try:
        os.remove(_thumb_path(wid))
    except OSError:
        pass
    h.json({"ok": True})


# миниатюры для галереи: маленький JPEG первого кадра (его делает интерфейс). Без них большой GIF в галерее
# раскодировался бы целиком, кадр за кадром, и занимал бы десятки мегабайт памяти.
def _thumb_path(wid):
    d = os.path.join(_wp_dir(), "thumbs")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, wid + ".jpg")


@route("GET", r"/api/wallpapers/([a-z0-9-]+)/thumb")
def wp_thumb(h, wid):
    _wp_path(wid)
    p = _thumb_path(wid)
    if not os.path.isfile(p):
        raise ApiError("Миниатюры ещё нет", 404)
    h.send_file(p, "image/jpeg", "no-cache")


@route("PUT", r"/api/wallpapers/([a-z0-9-]+)/thumb")
def wp_thumb_put(h, wid):
    _wp_path(wid)
    data = h.read_body(600_000)
    if data[:3] != b"\xff\xd8\xff":
        raise ApiError("Нужен JPEG")
    with open(_thumb_path(wid), "wb") as f:
        f.write(data)
    h.json({"ok": True})


_UPLOAD_LOCK = threading.Lock()


@route("POST", r"/api/upload")
def upload(h):
    name = os.path.basename(urllib.parse.unquote(h.q.get("name", "track.mp3")))
    ext = os.path.splitext(name)[1].lower()
    if ext not in config.AUDIO_EXT:
        raise ApiError("Формат %s не поддерживается" % (ext or "без расширения"), 415)
    n = h.body_left
    if n <= 0:
        raise ApiError("Пустой файл")
    with _UPLOAD_LOCK:  # два файла с одним именем загружаются сразу: имя занимаем до начала записи
        dest = core.unique_path(config.MUSIC, core.sanitize(os.path.splitext(name)[0], 140) + ext)
        part = dest + ".part"
        open(part, "wb").close()
    try:
        with open(part, "wb") as out:
            left = n
            while left > 0:
                chunk = h.rfile.read(min(65536, left))
                if not chunk:
                    raise ConnectionResetError()
                out.write(chunk)
                left -= len(chunk)
        h.body_left = 0
        dest = core.move_into(part, dest)
    except BaseException:
        try:
            os.remove(part)
        except OSError:
            pass
        raise
    tr, _ = APP.lib.import_file(dest, managed=True)
    if APP.settings.get("auto_lyrics", True):
        APP.lib.queue_lyrics(tr["id"])
    h.json({"track": APP.db.public_track(tr["id"])})


@route("POST", r"/api/scan")
def scan(h):
    d = h.json_body()
    path = (d.get("path") or "").strip().strip('"')
    if not path:
        raise ApiError("Укажите путь к папке")
    if not os.path.isdir(os.path.expanduser(path)):
        raise ApiError("Папка не найдена: %s" % path)
    job = APP.jobs.add("scan", "Папка: %s" % path[-50:], lambda j: APP.lib.scan_folder(j, path))
    h.json({"job": job.id})


# ================================================================ треки
@route("PATCH", r"/api/tracks/(\d+)")
@route("POST", r"/api/tracks/(\d+)")
def track_patch(h, tid):
    tr = _track_or_404(tid)
    d = h.json_body()
    fields = {}
    for k in ("title", "artist", "album"):
        if isinstance(d.get(k), str):
            fields[k] = d[k].strip()
    if "title" in fields and not fields["title"]:
        fields.pop("title")
    if "fav" in d:
        fields["fav"] = 1 if d["fav"] else 0
    if isinstance(d.get("lyr_off"), (int, float)):
        fields["lyr_off"] = max(-30.0, min(30.0, float(d["lyr_off"])))
    if isinstance(d.get("duration"), (int, float)) and d["duration"] > 0:
        fields["duration"] = float(d["duration"])
    if isinstance(d.get("lyr_scale"), (int, float)):
        fields["lyr_scale"] = round(max(0.5, min(2.0, float(d["lyr_scale"]))), 4)
    if "fx" in d:  # скорость и реверберация хранятся у каждого трека отдельно
        fx = dbmod.normalize_fx(d["fx"])
        fields["fx"] = json.dumps(fx, separators=(",", ":")) if fx else ""
    if "vol" in d:  # своя громкость трека; null — вернуть общую
        v = d["vol"]
        fields["vol"] = round(max(0.0, min(1.0, float(v))), 4) if isinstance(v, (int, float)) and not isinstance(v, bool) else None
    if d.get("played"):
        fields["plays"] = tr["plays"] + 1
    APP.db.update_track(tr["id"], **fields)
    h.json({"ok": True})


@route("DELETE", r"/api/tracks/(\d+)")
def track_delete(h, tid):
    _track_or_404(tid)
    APP.lib.delete_track(int(tid), delete_file=h.q.get("files", "1") == "1")
    h.json({"ok": True})


# ================================================================ тексты
@route("GET", r"/api/lyrics/(\d+)")
def lyrics_get(h, tid):
    _track_or_404(tid)
    h.json(APP.lib.read_lyrics(int(tid)))


@route("PUT", r"/api/lyrics/(\d+)")
def lyrics_put(h, tid):
    _track_or_404(tid)
    d = h.json_body()
    kind = APP.lib.save_lyrics(int(tid), d.get("text") or "")
    h.json({"kind": kind})


@route("POST", r"/api/lyrics/(\d+)/find")
def lyrics_find(h, tid):
    h.read_body()
    h.json(APP.lib.find_lyrics(int(tid), force=True))


@route("GET", r"/api/lyrics/(\d+)/candidates")
def lyrics_candidates(h, tid):
    tr = _track_or_404(tid)
    items = lyrics.candidates(tr["title"], tr["artist"], tr["album"], tr["duration"], query=h.q.get("q"),
                              more=bool(APP.lib.settings.get("lyrics_more", True)))
    h.json({"items": items, "current": tr["lyr_match"]})


@route("POST", r"/api/lyrics/(\d+)/use")
def lyrics_use(h, tid):
    _track_or_404(tid)
    d = h.json_body()
    raw = d.get("id")
    if isinstance(raw, str) and re.fullmatch(r"ne:\d{1,15}", raw):
        rid = raw
    else:
        try:
            rid = int(raw)
        except (TypeError, ValueError):
            raise ApiError("Не указан текст")
    meta = {k: d.get(k) for k in ("artist", "title", "duration") if isinstance(d.get(k), (str, int, float))}
    res = APP.lib.use_lyrics(int(tid), rid, meta)
    h.json({"kind": res["kind"], "match": res["match"]})


@route("POST", r"/api/lyrics/(\d+)/link")
def lyrics_link(h, tid):
    _track_or_404(tid)
    d = h.json_body()
    h.json(APP.lib.link_lyrics(int(tid), d.get("url") or ""))


@route("POST", r"/api/lyrics/find-missing")
def lyrics_missing(h):
    d = h.json_body()
    states = ("", "none") if d.get("retry") else ("",)
    rows = APP.db.q("SELECT id FROM tracks WHERE lyrics IN (%s)" % ",".join("?" * len(states)), states)
    for r in rows:
        APP.lib.queue_lyrics(r["id"])
    h.json({"queued": len(rows)})


# ================================================================ SoundCloud
@route("GET", r"/api/sc/search")
def sc_search(h):
    q = (h.q.get("q") or "").strip()
    if not q:
        raise ApiError("Пустой запрос")
    limit = max(1, min(50, int(h.q.get("limit", 24))))
    offset = max(0, int(h.q.get("offset", 0)))
    if h.q.get("src") == "yt":
        rows, more = ext.yt_search(q, limit, offset)
        return h.json({"results": APP.lib.view_all(rows), "more": more})
    rows = APP.lib.sc_search(q, limit, offset)
    h.json({"results": rows, "more": len(rows) >= limit})


@route("GET", r"/api/yt/playlists")
def yt_playlists(h):
    q = (h.q.get("q") or "").strip()
    if not q:
        raise ApiError("Пустой запрос")
    h.json({"results": ext.yt_playlists(q)})


@route("POST", r"/api/sc/check")
def sc_check(h):
    """Для треков YouTube Music и Spotify: найдётся ли звук. Интерфейс спрашивает пачками, пока показывает список."""
    keys = [k for k in h.json_body().get("ids") or [] if ext.is_key(k)][:25]
    h.json({"items": APP.lib.ext_check(keys), "ytdlp": ytdlp.available()})


@route("GET", r"/api/sc/lookup")
def sc_lookup(h):
    url = (h.q.get("url") or "").strip()
    if not url:
        raise ApiError("Вставьте ссылку")
    res = APP.lib.sc_expand(url)
    items = APP.lib.view_all(res["tracks"])
    cover = ext.small_cover((res.get("cover") or "").replace("-large.", "-t200x200."))
    h.json({"kind": res["kind"], "src": ext.source_of(url) or "sc", "note": res.get("note") or "", "title": res["title"], "cover": cover, "count": len(items),
            "known": sum(1 for i in items if i["lib"]), "tracks": items[:200]})


@route("POST", r"/api/sc/add")
def sc_add(h):
    d = h.json_body()
    sc_id = str(d.get("sc_id") or "")
    url = d.get("url") or ""
    if not sc_id and not url:
        raise ApiError("Не указан трек")
    info = {"sc_id": sc_id, "title": d.get("title") or i18n.tr("Без названия"), "artist": d.get("artist") or "",
            "album": "", "duration": float(d.get("duration") or 0), "cover_url": d.get("cover") or "",
            "url": url, "policy": "SNIP" if d.get("snip") else "", "auth": "", "transcodings": []}
    if d.get("cover"):
        info["cover_url"] = ext.big_cover(d["cover"].replace("-t200x200.", "-large."))
    job = APP.lib.enqueue_sc(info)
    h.json({"job": job.id})


@route("POST", r"/api/sc/quickadd")
def sc_quickadd(h):
    d = h.json_body()
    q = (d.get("q") or "").strip()
    if not q:
        raise ApiError("Пустой запрос")
    yt = d.get("src") == "yt"
    rows = ext.yt_search(q, 5)[0] if yt else APP.lib.sc_search_raw(q, 5)
    if not rows:
        raise ApiError(("В YouTube Music ничего не найдено по запросу «%s»" if yt else "На SoundCloud ничего не найдено по запросу «%s»") % q, 404)
    n = rows[0]
    job = APP.lib.enqueue_sc(n)
    h.json({"job": job.id, "title": n["title"], "artist": n["artist"]})


@route("POST", r"/api/sc/import")
def sc_import(h):
    d = h.json_body()
    url = (d.get("url") or "").strip()
    if not url:
        raise ApiError("Вставьте ссылку на плейлист")
    pid = d.get("playlist_id")
    job = APP.lib.enqueue_import(url, d.get("name"), int(pid) if pid is not None else None)
    h.json({"job": job.id})


@route("GET", r"/api/sc/stream/(\d+|(?:yt|sp)\.[\w-]+)")
def sc_stream(h, sc_id):
    discover.stream(h, sc_id)


@route("GET", r"/api/sc/users")
def sc_users(h):
    q = (h.q.get("q") or "").strip()
    if not q:
        raise ApiError("Пустой запрос")
    h.json({"results": sc.search_users(q, max(1, min(30, int(h.q.get("limit", 12)))))})


@route("GET", r"/api/sc/user/(\d+)")
def sc_user(h, uid):
    kind = "tracks" if h.q.get("kind") == "tracks" else "toptracks"
    try:
        u = sc.user_full(uid)
    except sc.SCError:
        u = sc.user(uid)
    rows = sc.user_tracks(uid, kind)
    if not rows and kind == "toptracks":
        rows = sc.user_tracks(uid, "tracks")
    h.json({"user": u, "tracks": discover.tracks_view(APP.db, rows)})


@route("GET", r"/api/sc/user/(\d+)/(tracks|popular|albums|playlists|reposts|likes|related)")
def sc_user_tab(h, uid, tab):
    """Вкладки профиля. Ошибка одной вкладки (например, скрытые лайки) не ломает страницу."""
    out = {"tracks": [], "sets": [], "users": [], "error": ""}
    try:
        if tab in ("tracks", "popular"):
            out["tracks"] = discover.tracks_view(APP.db, sc.user_tracks(uid, "toptracks" if tab == "popular" else "tracks"))
        elif tab in ("albums", "playlists"):
            out["sets"] = sc.user_sets(uid, tab)
        elif tab in ("reposts", "likes"):
            tr, sets = sc.user_mixed(uid, tab)
            out["tracks"], out["sets"] = discover.tracks_view(APP.db, tr), sets
        else:
            out["users"] = sc.related_users(uid)
    except sc.SCError as e:
        out["error"] = str(e)
    h.json(out)


@route("GET", r"/api/sc/playlist/(\d+)")
def sc_playlist(h, pid):
    info, tracks = sc.playlist(pid)
    h.json({"set": info, "tracks": discover.tracks_view(APP.db, tracks)})


@route("GET", r"/api/wave")
def wave(h):
    n = max(1, min(40, int(h.q.get("n", 20))))
    h.json({"tracks": discover.wave(APP.db, n)})


@route("POST", r"/api/wave/heard")
def wave_heard(h):
    d = h.json_body()
    sc_id = str(d.get("sc_id") or "")
    if not sc_id.isdigit():
        raise ApiError("Не указан трек")
    discover.mark(APP.db, sc_id, d.get("artist") or "", -1 if d.get("dislike") else 0)
    h.json({"ok": True})


@route("POST", r"/api/wave/reset")
def wave_reset(h):
    d = h.json_body()
    n = APP.db.one("SELECT COUNT(*) AS n FROM heard WHERE verdict %s 0" % ("<" if d.get("dislikes") else "="))["n"]
    APP.db.x("DELETE FROM heard WHERE verdict %s 0" % ("<" if d.get("dislikes") else "="))
    h.json({"cleared": n})


# ---------------------------------------------------------------- текст для трека, которого нет в библиотеке
_LY_CACHE = {}


@route("GET", r"/api/lyrics/lookup")
def lyrics_lookup(h):
    title = (h.q.get("title") or "").strip()
    if not title:
        raise ApiError("Нет названия")
    artist = (h.q.get("artist") or "").strip()
    dur = float(h.q.get("duration") or 0)
    key = (title.lower(), artist.lower(), round(dur))
    if key not in _LY_CACHE:
        res = lyrics.find(title, artist, "", dur, more=bool(APP.settings.get("lyrics_more", True)))
        scale = lyrics.auto_scale(title, dur, res.get("duration")) if res["kind"] in ("synced", "plain") else 1
        _LY_CACHE[key] = {"kind": res["kind"], "text": res.get("text") or "", "match": res.get("match") or "",
                          "rec_dur": res.get("duration") or 0, "scale": scale}
        while len(_LY_CACHE) > 40:
            _LY_CACHE.pop(next(iter(_LY_CACHE)))
    h.json(_LY_CACHE[key])


# ---------------------------------------------------------------- клипы
@route("GET", r"/api/clip/(\d+)/info")
def clip_info(h, tid):
    _track_or_404(tid)
    d = clips.info(tid)
    d["ytdlp"] = ytdlp.available()
    if APP.jobs.find("clip", int(tid)):
        d["state"] = "busy"
    h.json(d)


@route("GET", r"/api/clip/(\d+)")
def clip_get(h, tid):
    p = clips.video_path(tid)
    if not p:
        raise ApiError("Клипа нет", 404)
    h.send_file(p, "video/webm" if p.endswith(".webm") else "video/mp4", "no-cache")


@route("POST", r"/api/clip/(\d+)/find")
def clip_find(h, tid):
    tr = _track_or_404(tid)
    d = h.json_body()
    if not ytdlp.available():
        raise ApiError("Для клипов нужен yt-dlp. Его можно установить в «Настройки → Сейчас играет»", 409)
    busy = APP.jobs.find("clip", tr["id"])
    if busy:
        return h.json({"job": busy.id})
    q = str(d.get("quality") or APP.settings.get("clipQuality") or "480")
    nxt = bool(d.get("next"))
    job = APP.jobs.add("clip", "Клип: %s" % tr["title"], lambda job: clips.find(job, tr, q, nxt), track=tr["id"])
    h.json({"job": job.id})


@route("DELETE", r"/api/clip/(\d+)")
def clip_delete(h, tid):
    _track_or_404(tid)
    clips.remove(tid, mark_none=h.q.get("forget") != "1")
    h.json({"ok": True})


@route("POST", r"/api/ytdlp/install")
def ytdlp_install(h):
    if ytdlp.available():
        return h.json({"ok": True, "already": True})

    def run(job):
        job.stage = "Устанавливаю yt-dlp"
        job.progress = None
        kw = {"creationflags": 0x08000000} if os.name == "nt" else {}
        r = subprocess.run([sys.executable, "-m", "pip", "install", "--user", "-U", "yt-dlp"],
                           capture_output=True, text=True, timeout=600, **kw)
        if r.returncode != 0:
            raise ValueError("pip: " + ((r.stderr or r.stdout).strip().splitlines() or ["ошибка"])[-1])
        try:
            site.addsitedir(site.getusersitepackages())
        except Exception:  # noqa: BLE001
            pass
        import importlib
        importlib.invalidate_caches()
        if not ytdlp.available():
            raise ValueError("yt-dlp установлен, но не найден. Перезапустите Velvet Needle")
        job.stage = "yt-dlp установлен"
    job = APP.jobs.add("install", "Установка yt-dlp", run)
    h.json({"job": job.id})


# ================================================================ плейлисты
def _pl_or_404(pid):
    r = APP.db.one("SELECT * FROM playlists WHERE id=?", (int(pid),))
    if not r:
        raise ApiError("Плейлист не найден", 404)
    return r


@route("POST", r"/api/playlists")
def pl_create(h):
    d = h.json_body()
    name = (d.get("name") or "").strip() or i18n.tr("Новый плейлист")
    pid = APP.db.add_playlist(name)
    for i, tid in enumerate(d.get("ids") or []):
        APP.db.playlist_add(pid, int(tid), i)
    h.json({"id": pid})


@route("PATCH", r"/api/playlists/(\d+)")
def pl_rename(h, pid):
    _pl_or_404(pid)
    name = (h.json_body().get("name") or "").strip()
    if not name:
        raise ApiError("Пустое название")
    APP.db.x("UPDATE playlists SET name=? WHERE id=?", (name, int(pid)))
    h.json({"ok": True})


@route("DELETE", r"/api/playlists/(\d+)")
def pl_delete(h, pid):
    _pl_or_404(pid)
    APP.db.x("DELETE FROM playlist_tracks WHERE playlist_id=?", (int(pid),))
    APP.db.x("DELETE FROM playlists WHERE id=?", (int(pid),))
    h.json({"ok": True})


@route("POST", r"/api/playlists/(\d+)/add")
def pl_add(h, pid):
    _pl_or_404(pid)
    for tid in h.json_body().get("ids") or []:
        APP.db.playlist_add(int(pid), int(tid))
    h.json({"ok": True})


@route("POST", r"/api/playlists/(\d+)/remove")
def pl_remove(h, pid):
    _pl_or_404(pid)
    for tid in h.json_body().get("ids") or []:
        APP.db.x("DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?", (int(pid), int(tid)))
    h.json({"ok": True})


@route("POST", r"/api/playlists/(\d+)/order")
def pl_order(h, pid):
    _pl_or_404(pid)
    APP.db.playlist_reorder(int(pid), [int(x) for x in h.json_body().get("ids") or []])
    h.json({"ok": True})


# ================================================================ запуск
class Server(ThreadingHTTPServer):
    daemon_threads = True
    # на Windows этот флаг разрешает двум программам занять один порт; сразу после выхода он там и так свободен
    allow_reuse_address = sys.platform != "win32"
    request_queue_size = 16

    def handle_error(self, request, client_address):
        # окно закрыли или перезагрузили: браузер сам рвёт соединения, это не ошибка и журнал ею засорять незачем
        if not isinstance(sys.exc_info()[1], ConnectionError):
            super().handle_error(request, client_address)


def create_server(port):
    global APP
    threading.stack_size(2 * 1024 * 1024)  # потоки обработчиков легче по памяти
    APP = Pulsar()
    try:
        srv = Server(("127.0.0.1", port), Handler)
    except OSError:  # порт занят или зарезервирован системой: берём любой свободный
        if not port:
            raise
        srv = Server(("127.0.0.1", 0), Handler)
    APP.port = srv.server_address[1]
    return srv
