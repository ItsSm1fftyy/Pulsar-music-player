"""Библиотека в SQLite: открывается один раз, в памяти не держит ничего лишнего."""
import json
import sqlite3
import threading
import time

SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  duration REAL NOT NULL DEFAULT 0,
  file TEXT NOT NULL,
  cover INTEGER NOT NULL DEFAULT 0,      -- 0 нет, 1 оригинал (нужно ужать), 2 готово
  source TEXT NOT NULL DEFAULT 'local',
  sc_id TEXT,
  sc_url TEXT,
  added INTEGER NOT NULL DEFAULT 0,
  plays INTEGER NOT NULL DEFAULT 0,
  fav INTEGER NOT NULL DEFAULT 0,
  lyrics TEXT NOT NULL DEFAULT '',       -- '' не искали, synced, plain, none
  lyr_off REAL NOT NULL DEFAULT 0,
  lyr_scale REAL NOT NULL DEFAULT 1,     -- во сколько раз растянуты таймкоды текста (speed up / slowed версии)
  lyr_match TEXT NOT NULL DEFAULT '',    -- какой трек из LRCLIB подошёл, «Артист – Название»
  lyr_dur REAL NOT NULL DEFAULT 0,       -- длительность той записи в LRCLIB
  fx TEXT NOT NULL DEFAULT '',           -- JSON: скорость, тон и реверберация только для этого трека
  vol REAL                               -- своя громкость трека (0…1); NULL — общая громкость
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_tracks_sc ON tracks(sc_id) WHERE sc_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_tracks_url ON tracks(sc_url);
CREATE TABLE IF NOT EXISTS playlists(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  sc_url TEXT,
  created INTEGER NOT NULL DEFAULT 0,
  missing TEXT NOT NULL DEFAULT ''       -- JSON: треки импорта из другого каталога, которых нигде не нашлось
);
CREATE TABLE IF NOT EXISTS heard(            -- «Моя волна»: что уже слушали или отклонили (verdict -1)
  sc_id TEXT PRIMARY KEY,
  artist TEXT NOT NULL DEFAULT '',
  verdict INTEGER NOT NULL DEFAULT 0,
  ts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS history(          -- история прослушиваний для раздела «Статистика»
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,                       -- когда начали слушать (unix, секунды)
  tid INTEGER,                               -- трек библиотеки; NULL — слушали без скачивания
  sc_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  artist TEXT NOT NULL DEFAULT '',
  cover TEXT NOT NULL DEFAULT '',            -- обложка трека без скачивания (ссылка SoundCloud)
  secs REAL NOT NULL DEFAULT 0,              -- сколько реально звучало
  dur REAL NOT NULL DEFAULT 0,               -- длительность трека
  ctx TEXT NOT NULL DEFAULT ''               -- откуда включили: lib, favs, wave, pl:<id>, artist, search, home
);
CREATE INDEX IF NOT EXISTS ix_history_ts ON history(ts);
CREATE TABLE IF NOT EXISTS playlist_tracks(
  playlist_id INTEGER NOT NULL,
  track_id INTEGER NOT NULL,
  pos INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(playlist_id, track_id)
);
"""

TRACK_COLS = ("title", "artist", "album", "duration", "file", "cover", "source",
              "sc_id", "sc_url", "added", "plays", "fav", "lyrics", "lyr_off", "lyr_scale", "lyr_match", "lyr_dur", "fx", "vol")
PUBLIC = "id,title,artist,album,duration,cover,source,sc_id,sc_url,added,plays,fav,lyrics,lyr_off,lyr_scale,lyr_match,lyr_dur,fx,vol"
# столбцы, которых нет в базе, созданной старой версией
MIGRATE = {
    "lyr_scale": "REAL NOT NULL DEFAULT 1", "lyr_match": "TEXT NOT NULL DEFAULT ''",
    "lyr_dur": "REAL NOT NULL DEFAULT 0", "fx": "TEXT NOT NULL DEFAULT ''", "vol": "REAL",
}


def normalize_fx(d):
    """Приводит настройки эффектов трека к допустимым значениям. None, если это обычное воспроизведение."""
    if not isinstance(d, dict):
        return None
    try:
        rate = max(0.5, min(2.0, float(d.get("rate", 1))))
        reverb = max(0.0, min(1.0, float(d.get("reverb", 0))))
    except (TypeError, ValueError):
        return None
    rate = round(rate, 3)
    reverb = round(reverb, 2)
    eq = _normalize_eq(d.get("eq"))
    space = normalize_space(d.get("space"))
    if abs(rate - 1) < 0.005 and reverb < 0.01 and not eq and not space:
        return None
    out = {"rate": rate, "pitch": bool(d.get("pitch", True)), "reverb": reverb}
    if eq:
        out["eq"] = eq
    if space:
        out["space"] = space
    return out


def normalize_space(s):
    """Пространство трека: ширина стерео, эхо, звук по кругу (8D). None, если всё выключено."""
    if not isinstance(s, dict):
        return None
    def num(k, lo, hi, default):
        try:
            return round(max(lo, min(hi, float(s.get(k, default)))), 3)
        except (TypeError, ValueError):
            return default
    out = {"width": num("width", 0, 1, 0), "echo": num("echo", 0, 1, 0), "echoTime": num("echoTime", 0.05, 1.0, 0.32),
           "orbit": num("orbit", 0, 1, 0), "orbitSec": num("orbitSec", 2, 30, 8),
           # положение источника звука вокруг головы: x — лево/право, z — спереди (минус) или сзади (плюс)
           "place": bool(s.get("place", False)), "x": num("x", -1, 1, 0), "z": num("z", -1, 1, -0.7)}
    return out if (out["width"] > 0.005 or out["echo"] > 0.005 or out["orbit"] > 0.005 or out["place"]) else None


def _normalize_eq(e):
    """Свой эквалайзер трека: 10 полос в дБ, предусилитель, включён ли, имя пресета. None, если его нет."""
    if not isinstance(e, dict) or not isinstance(e.get("gains"), list) or len(e["gains"]) != 10:
        return None
    try:
        gains = [round(max(-12.0, min(12.0, float(v))), 2) for v in e["gains"]]
        pre = round(max(-12.0, min(12.0, float(e.get("pre", 0) or 0))), 2)
        bass = round(max(0.0, min(30.0, float(e.get("bass", 0) or 0))), 1)
    except (TypeError, ValueError):
        return None
    preset = str(e.get("preset") or "custom")[:24]
    return {"on": bool(e.get("on", True)), "gains": gains, "pre": pre, "bass": bass, "preset": preset}


def public_row(r):
    """Строка для интерфейса: fx из JSON в объект."""
    if r is not None:
        try:
            r["fx"] = normalize_fx(json.loads(r["fx"])) if r.get("fx") else None
        except ValueError:
            r["fx"] = None
    return r


class DB:
    def __init__(self, path):
        self.c = sqlite3.connect(path, check_same_thread=False)
        self.c.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        self.rev = 1
        with self.lock:
            self.c.executescript(SCHEMA)
            have = {r["name"] for r in self.c.execute("PRAGMA table_info(tracks)")}
            for col, decl in MIGRATE.items():
                if col not in have:
                    self.c.execute("ALTER TABLE tracks ADD COLUMN %s %s" % (col, decl))
            if "missing" not in {r["name"] for r in self.c.execute("PRAGMA table_info(playlists)")}:
                self.c.execute("ALTER TABLE playlists ADD COLUMN missing TEXT NOT NULL DEFAULT ''")
            self.c.commit()

    def q(self, sql, args=()):
        with self.lock:
            return [dict(r) for r in self.c.execute(sql, args)]

    def one(self, sql, args=()):
        rows = self.q(sql, args)
        return rows[0] if rows else None

    def x(self, sql, args=()):
        with self.lock:
            cur = self.c.execute(sql, args)
            self.c.commit()
            self.rev += 1
            return cur.lastrowid

    # ---- разовые исправления данных: номер последнего сделанного
    def data_version(self):
        return self.one("PRAGMA user_version")["user_version"]

    def set_data_version(self, n):
        with self.lock:
            self.c.execute("PRAGMA user_version=%d" % n)
            self.c.commit()

    # ---- треки
    def add_track(self, **f):
        f.setdefault("added", int(time.time()))
        cols = [k for k in f if k in TRACK_COLS]
        sql = "INSERT INTO tracks(%s) VALUES(%s)" % (",".join(cols), ",".join("?" * len(cols)))
        return self.x(sql, [f[k] for k in cols])

    def update_track(self, tid, **f):
        cols = [k for k in f if k in TRACK_COLS]
        if not cols:
            return
        self.x("UPDATE tracks SET %s WHERE id=?" % ",".join(k + "=?" for k in cols),
               [f[k] for k in cols] + [tid])

    def fix_duration(self, tid, sc_id, dur):
        """Верная длительность трека, в том числе в уже записанной истории прослушиваний."""
        self.x("UPDATE tracks SET duration=? WHERE id=?", (dur, tid))
        self.x("UPDATE history SET dur=? WHERE (tid=? OR sc_id=?) AND dur>0 AND dur<?", (dur, tid, sc_id or None, dur - 1.5))

    def add_history(self, **f):
        cols = [k for k in ("ts", "tid", "sc_id", "title", "artist", "cover", "secs", "dur", "ctx") if k in f]
        with self.lock:
            self.c.execute("INSERT INTO history(%s) VALUES(%s)" % (",".join(cols), ",".join("?" * len(cols))), [f[k] for k in cols])
            self.c.commit()

    def track(self, tid):
        return self.one("SELECT * FROM tracks WHERE id=?", (tid,))

    def find_dupe(self, sc_id=None, sc_url=None, file=None):
        if sc_id:
            r = self.one("SELECT * FROM tracks WHERE sc_id=?", (str(sc_id),))
            if r:
                return r
        if sc_url:
            r = self.one("SELECT * FROM tracks WHERE sc_url=?", (sc_url,))
            if r:
                return r
        if file:
            return self.one("SELECT * FROM tracks WHERE file=?", (file,))
        return None

    def public_tracks(self):
        return [public_row(r) for r in self.q("SELECT %s FROM tracks ORDER BY added DESC, id DESC" % PUBLIC)]

    def public_track(self, tid):
        return public_row(self.one("SELECT %s FROM tracks WHERE id=?" % PUBLIC, (tid,)))

    def delete_track(self, tid):
        self.x("DELETE FROM playlist_tracks WHERE track_id=?", (tid,))
        self.x("DELETE FROM tracks WHERE id=?", (tid,))

    # ---- плейлисты
    def playlists(self):
        pls = self.q("SELECT id,name,sc_url,missing FROM playlists ORDER BY created, id")
        links = self.q("SELECT playlist_id, track_id FROM playlist_tracks ORDER BY playlist_id, pos")
        by = {}
        for l in links:
            by.setdefault(l["playlist_id"], []).append(l["track_id"])
        for p in pls:
            p["tracks"] = by.get(p["id"], [])
            p["missing"] = json.loads(p["missing"]) if p["missing"] else []
        return pls

    def add_playlist(self, name, sc_url=None):
        return self.x("INSERT INTO playlists(name,sc_url,created) VALUES(?,?,?)",
                      (name, sc_url, int(time.time())))

    def set_missing(self, pid, rows):
        self.x("UPDATE playlists SET missing=? WHERE id=?", (json.dumps(rows, ensure_ascii=False) if rows else "", pid))

    def playlist_add(self, pid, tid, pos=None):
        with self.lock:
            if pos is None:
                r = self.one("SELECT COALESCE(MAX(pos),-1)+1 AS n FROM playlist_tracks WHERE playlist_id=?", (pid,))
                pos = r["n"]
            # трек или плейлист могли удалить, пока шла загрузка: записей «в никуда» не оставляем
            self.c.execute("INSERT OR IGNORE INTO playlist_tracks(playlist_id,track_id,pos) SELECT ?,?,? "
                           "WHERE EXISTS(SELECT 1 FROM playlists WHERE id=?) AND EXISTS(SELECT 1 FROM tracks WHERE id=?)",
                           (pid, tid, pos, pid, tid))
            self.c.commit()
            self.rev += 1

    def playlist_reorder(self, pid, ids):
        with self.lock:
            for i, tid in enumerate(ids):
                self.c.execute("UPDATE playlist_tracks SET pos=? WHERE playlist_id=? AND track_id=?", (i, pid, tid))
            self.c.commit()
            self.rev += 1
