"""Запасной путь через yt-dlp. Нужен, только если встроенный клиент SoundCloud сломался.

yt-dlp запускается отдельным процессом на время операции и сразу выгружается из памяти.
"""
import glob
import importlib.util
import json
import os
import shlex
import shutil
import subprocess
import sys
import time

from . import i18n
from .sc import Cancelled, SCError

HINT = "Установите запасной загрузчик: pip install -U yt-dlp"


def command():
    env = os.environ.get("PULSAR_YTDLP")
    if env:
        # в Windows обратная черта — часть пути, а не экранирование
        return [x.strip('"') for x in shlex.split(env, posix=False)] if os.name == "nt" else shlex.split(env)
    if importlib.util.find_spec("yt_dlp"):
        return [sys.executable, "-m", "yt_dlp"]
    exe = shutil.which("yt-dlp")
    return [exe] if exe else None


def available():
    return command() is not None


def version():
    cmd = command()
    if not cmd:
        return None
    try:
        r = subprocess.run(cmd + ["--version"], capture_output=True, text=True, timeout=20)
        return r.stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        return None


def _run(args, timeout=180, cancelled=None):
    cmd = command()
    if not cmd:
        raise SCError(HINT)
    kw = {}
    if os.name == "nt":
        kw["creationflags"] = 0x08000000  # CREATE_NO_WINDOW
    p = subprocess.Popen(cmd + ["--no-warnings", "--no-color"] + args, stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", **kw)
    start = time.time()
    while True:
        try:
            out, err = p.communicate(timeout=0.4)
            break
        except subprocess.TimeoutExpired:
            if cancelled and cancelled():
                p.kill()
                p.communicate()
                raise Cancelled()
            if time.time() - start > timeout:
                p.kill()
                p.communicate()
                raise SCError("yt-dlp не ответил вовремя")
    if p.returncode != 0:
        msg = (err or "").strip().splitlines()
        raise SCError("yt-dlp: " + (msg[-1] if msg else "ошибка %s" % p.returncode))
    return out


def _lines(out):
    for line in out.splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                yield json.loads(line)
            except ValueError:
                pass


def _entry(e):
    url = e.get("webpage_url") or e.get("url") or ""
    thumb = e.get("thumbnail") or ""
    if not thumb and e.get("thumbnails"):
        thumb = (e["thumbnails"][-1] or {}).get("url", "")
    return {
        "sc_id": str(e["id"]) if e.get("id") else "",
        "title": e.get("title") or i18n.tr("Без названия"),
        "artist": e.get("uploader") or "",
        "uploader": e.get("uploader") or "",
        "album": "",
        "duration": float(e.get("duration") or 0),
        "cover_url": thumb,
        "url": url,
        "plays": e.get("view_count") or 0,
        "policy": "",
        "auth": "",
        "transcodings": [],
    }


def search(q, limit=24, offset=0):
    out = _run(["--flat-playlist", "-j", "--", "scsearch%d:%s" % (limit + offset, q)], timeout=90)
    return [_entry(e) for e in list(_lines(out))[offset:]]


def expand(url):
    out = _run(["--flat-playlist", "-j", "--", url], timeout=300)
    rows = list(_lines(out))
    if not rows:
        raise SCError("yt-dlp ничего не нашёл по ссылке")
    title = rows[0].get("playlist_title") or rows[0].get("title") or i18n.tr("Плейлист SoundCloud")
    kind = "playlist" if len(rows) > 1 or rows[0].get("playlist_title") else "track"
    return {"kind": kind, "title": title, "cover": "", "tracks": [_entry(e) for e in rows]}


def download(url, workdir, cancelled=None):
    """Скачивает аудио в workdir. Возвращает dict с путём файла и метаданными."""
    os.makedirs(workdir, exist_ok=True)
    out = _run(["-f", "http_mp3_128/bestaudio[ext=mp3]/bestaudio", "--no-playlist", "-o",
                os.path.join(workdir, "%(id)s.%(ext)s"), "-j", "--no-simulate", "--", url],
               timeout=900, cancelled=cancelled)
    rows = list(_lines(out))
    info = rows[-1] if rows else {}
    path = None
    for rd in info.get("requested_downloads") or []:
        if rd.get("filepath") and os.path.exists(rd["filepath"]):
            path = rd["filepath"]
    if not path:
        files = [f for f in glob.glob(os.path.join(glob.escape(workdir), "*")) if not f.endswith((".part", ".json"))]
        path = files[0] if files else None
    if not path:
        raise SCError("yt-dlp не создал файл")
    meta = _entry(info) if info else {}
    meta["path"] = path
    return meta
