"""Клип на фоне экрана «Сейчас играет».

Клип ищется на YouTube через yt-dlp и скачивается без звука (звук идёт из самого трека),
в небольшом разрешении. Хранится в data/clips/<id трека>.<mp4|webm>, рядом <id>.json с тем,
какой ролик взят. <id>.none значит «искали, не нашли» — повторно сам не ищет.
"""
import glob
import json
import os
import re
import shutil

from . import config, ytdlp
from .sc import SCError

QUALITY = {"360": 360, "480": 480, "720": 720}
TRIES = 5


def _base(tid):
    return os.path.join(config.CLIPS, str(int(tid)))


def video_path(tid):
    for ext in ("mp4", "webm"):
        p = "%s.%s" % (_base(tid), ext)
        if os.path.isfile(p):
            return p
    return None


def info(tid):
    p = video_path(tid)
    if p:
        meta = {}
        try:
            with open(_base(tid) + ".json", "r", encoding="utf-8") as f:
                meta = json.load(f)
        except (OSError, ValueError):
            pass
        return {"state": "ready", "ext": p.rsplit(".", 1)[1], "title": meta.get("title", ""), "url": meta.get("url", ""),
                "index": meta.get("index", 1)}
    if os.path.isfile(_base(tid) + ".none"):
        return {"state": "none"}
    return {"state": "missing"}


def query(tr):
    title = re.sub(r"\s*[\(\[][^)\]]*(speed ?up|sped up|slowed|nightcore|reverb|remix|edit|bass ?boost)[^)\]]*[\)\]]", "", tr["title"], flags=re.I)
    return ("%s %s official video" % (tr.get("artist") or "", title)).strip()


def remove(tid, mark_none=False):
    for p in glob.glob(glob.escape(_base(tid)) + ".*"):
        try:
            os.remove(p)
        except OSError:
            pass
    if mark_none:
        open(_base(tid) + ".none", "w").close()


def find(job, tr, quality="480", next_one=False):
    """Ищет и скачивает клип. next_one: взять следующий результат поиска (кнопка «Другой клип»)."""
    if not ytdlp.available():
        raise SCError("Для клипов нужен yt-dlp. " + ytdlp.HINT)
    tid = tr["id"]
    cur = info(tid)
    index = (cur.get("index", 1) + 1) if next_one and cur["state"] == "ready" else 1
    if index > TRIES:
        index = 1
    height = QUALITY.get(str(quality), 480)
    fmt = ("bv*[height<=%d][ext=mp4][vcodec^=avc1]/bv*[height<=%d][ext=mp4]/bv*[height<=%d][ext=webm]/"
           "b[height<=%d][ext=mp4]/b[ext=mp4]" % (height, height, height, height))
    work = os.path.join(config.TMP, "clip%d" % tid)
    shutil.rmtree(work, ignore_errors=True)
    os.makedirs(work, exist_ok=True)
    job.stage = "Ищу клип"
    job.progress = None
    try:
        out = ytdlp._run(["-f", fmt, "--no-playlist", "--playlist-items", str(index), "--max-filesize", "120M",
                          "--match-filter", "duration < 1200", "-o", os.path.join(work, "clip.%(ext)s"),
                          "-j", "--no-simulate", "--", "ytsearch%d:%s" % (TRIES, query(tr))],
                         timeout=900, cancelled=job.cancelled)
        meta = {}
        for line in out.splitlines():
            line = line.strip()
            if line.startswith("{"):
                try:
                    meta = json.loads(line)
                except ValueError:
                    pass
        files = [f for f in glob.glob(os.path.join(glob.escape(work), "clip.*")) if f.rsplit(".", 1)[1] in ("mp4", "webm")]
        if not files:
            remove(tid, mark_none=True)
            job.stage = "Клип не найден"
            return None
        remove(tid)
        ext = files[0].rsplit(".", 1)[1]
        shutil.move(files[0], "%s.%s" % (_base(tid), ext))
        with open(_base(tid) + ".json", "w", encoding="utf-8") as f:
            json.dump({"title": meta.get("title") or "", "url": meta.get("webpage_url") or "", "index": index}, f, ensure_ascii=False)
        job.stage = "Клип найден"
        return tid
    finally:
        shutil.rmtree(work, ignore_errors=True)
