"""Логика библиотеки: файлы, обложки, тексты, добавление с SoundCloud."""
import os
import re
import shutil
import threading
import time

from . import discover, config, ext, i18n, lyrics, sc, tags, ytdlp


def sanitize(name, limit=110):
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "", name).strip(" .")
    name = re.sub(r"\s+", " ", name)
    return name[:limit].strip(" .") or "track"


def unique_path(folder, filename):
    base, ext = os.path.splitext(filename)
    p = os.path.join(folder, filename)
    n = 2
    # .part — сюда прямо сейчас пишет другая загрузка. Смотрим его первым: готовый файл появляется переименованием .part
    while os.path.exists(p + ".part") or os.path.exists(p):
        p = os.path.join(folder, "%s (%d)%s" % (base, n, ext))
        n += 1
    return p


def move_into(part, dest):
    """Готовый файл получает своё имя. Возвращает путь, который получился: на Windows файл с этим именем может
    сейчас играть (тогда кладём рядом), а сам .part на мгновение занимает антивирус (тогда пробуем ещё раз)."""
    for wait in (0, 0.1, 0.3, 0.6, None):
        try:
            os.replace(part, dest)
            return dest
        except PermissionError:
            if wait is None:
                raise
            if os.path.exists(dest):
                base, ext = os.path.splitext(os.path.basename(dest))
                n = 2
                while os.path.exists(dest):
                    dest = os.path.join(os.path.dirname(dest), "%s (%d)%s" % (base, n, ext))
                    n += 1
            time.sleep(wait)


class Library:
    def __init__(self, db, settings, jobs):
        self.db = db
        self.settings = settings
        self.jobs = jobs
        self.import_lock = threading.Lock()
        self._expand_cache = {}

    # ---------------------------------------------------------- пути
    def audio_path(self, track):
        f = track["file"]
        return f if os.path.isabs(f) else os.path.join(config.MUSIC, f)

    def cover_path(self, tid, small=False):
        if small:
            p = os.path.join(config.COVERS, "%d_s.jpg" % tid)
            if os.path.exists(p):
                return p
        p = os.path.join(config.COVERS, "%d.jpg" % tid)
        return p if os.path.exists(p) else None

    def lyrics_path(self, tid):
        for ext in ("lrc", "txt"):
            p = os.path.join(config.LYRICS, "%d.%s" % (tid, ext))
            if os.path.exists(p):
                return p
        return None

    # ---------------------------------------------------------- локальные файлы
    def import_file(self, path, managed=True):
        full, home = os.path.abspath(path), os.path.abspath(config.MUSIC)
        # в сканируемой папке может лежать и сама музыка плеера: такие файлы записаны относительно неё,
        # с полным путём они добавились бы второй раз
        if managed or os.path.normcase(full).startswith(os.path.normcase(home) + os.sep):
            rel = os.path.relpath(full, home)
        else:
            rel = full
        dupe = self.db.find_dupe(file=rel)
        if dupe:
            return dupe, False
        t = tags.read_tags(path)
        guess_artist, guess_title = tags.guess_from_name(path)
        title = t["title"] or guess_title
        artist = t["artist"] or guess_artist
        tid = self.db.add_track(title=title, artist=artist, album=t["album"], duration=t["duration"],
                                file=rel, cover=0, source="local")
        if t["cover"]:
            self.write_cover(tid, t["cover"], None)
        return self.db.track(tid), True

    def write_cover(self, tid, main, small):
        """small=None — оригинал без ужатия (интерфейс сам сделает лёгкие копии)."""
        with open(os.path.join(config.COVERS, "%d.jpg" % tid), "wb") as f:
            f.write(main)
        if small:
            with open(os.path.join(config.COVERS, "%d_s.jpg" % tid), "wb") as f:
                f.write(small)
        self.db.update_track(tid, cover=2 if small else 1)

    def scan_folder(self, job, folder):
        folder = os.path.abspath(os.path.expanduser(folder))
        if not os.path.isdir(folder):
            raise ValueError("Папка не найдена: %s" % folder)
        files = []
        own = {os.path.normcase(os.path.abspath(p)) for p in (config.PREVIEW, config.TMP)}  # кэш прослушанного — не музыка
        for root, dirs, names in os.walk(folder):
            dirs[:] = sorted(d for d in dirs if os.path.normcase(os.path.abspath(os.path.join(root, d))) not in own)
            for n in sorted(names):
                if os.path.splitext(n)[1].lower() in config.AUDIO_EXT:
                    files.append(os.path.join(root, n))
        added = 0
        new_ids = []
        for i, p in enumerate(files):
            if job.cancelled():
                break
            job.stage = "%d из %d" % (i + 1, len(files))
            job.progress = (i + 1) / max(1, len(files))
            try:
                tr, is_new = self.import_file(p, managed=False)
            except OSError:
                continue
            if is_new:
                added += 1
                new_ids.append(tr["id"])
        job.stage = "Добавлено: %d" % added
        if self.settings.get("auto_lyrics", True):
            for tid in new_ids:
                self.queue_lyrics(tid)
        return added

    # ---------------------------------------------------------- тексты
    def find_lyrics(self, tid, force=True):
        tr = self.db.track(tid)
        if not tr:
            raise ValueError("Трек не найден")
        if not force and tr["lyrics"] in ("synced", "plain"):
            return {"kind": tr["lyrics"], "text": self.read_lyrics(tid)["text"]}
        res = lyrics.find(tr["title"], tr["artist"], tr["album"], tr["duration"], more=bool(self.settings.get("lyrics_more", True)))
        if res["kind"] in ("synced", "plain"):
            self._store_found(tr, res)
        else:
            self.db.update_track(tid, lyrics="none", lyr_match="", lyr_dur=0, lyr_scale=1)
        return res

    def _store_found(self, tr, res):
        """Сохраняет найденный текст и сведения о том, что это за запись и как подогнать таймкоды."""
        scale = lyrics.auto_scale(tr["title"], tr["duration"], res.get("duration"))
        self.save_lyrics(tr["id"], res["text"], res["kind"], meta={"match": res["match"], "dur": res.get("duration") or 0, "scale": scale})

    def use_lyrics(self, tid, rid, meta=None):
        """Пользователь выбрал вариант текста из списка (LRCLIB или NetEase)."""
        tr = self.db.track(tid)
        if not tr:
            raise ValueError("Трек не найден")
        res = lyrics.fetch(rid, meta)
        if not res:
            raise ValueError("Такого текста нет" if isinstance(rid, str) else "В LRCLIB нет такого текста")
        self._store_found(tr, res)
        return res

    def link_lyrics(self, tid, text):
        """Текст по ссылке LRCLIB. Одна запись применяется сразу, ссылка поиска возвращает список для выбора."""
        tr = self.db.track(tid)
        if not tr:
            raise ValueError("Трек не найден")
        got = lyrics.from_link(text, tr["title"], tr["artist"], tr["duration"])
        if got["mode"] == "list":
            return {"applied": False, "items": got["items"]}
        self._store_found(tr, got["res"])
        return {"applied": True, "kind": got["res"]["kind"], "match": got["res"]["match"]}

    def save_lyrics(self, tid, text, kind=None, meta=None):
        """meta=None: текст правили руками, масштаб и сдвиг остаются как были."""
        text = (text or "").replace("\r\n", "\n").strip()
        for ext in ("lrc", "txt"):
            try:
                os.remove(os.path.join(config.LYRICS, "%d.%s" % (tid, ext)))
            except OSError:
                pass
        if not text:
            self.db.update_track(tid, lyrics="none", lyr_match="", lyr_dur=0, lyr_scale=1)
            return "none"
        if kind is None:
            kind = "synced" if len(re.findall(r"^\s*\[\d+:\d+(?:[.:]\d+)?\]", text, re.M)) >= 2 else "plain"
        with open(os.path.join(config.LYRICS, "%d.%s" % (tid, "lrc" if kind == "synced" else "txt")),
                  "w", encoding="utf-8") as f:
            f.write(text)
        if meta is None:
            self.db.update_track(tid, lyrics=kind, lyr_match="вручную")
        else:
            self.db.update_track(tid, lyrics=kind, lyr_match=meta["match"], lyr_dur=meta["dur"], lyr_scale=meta["scale"])
        return kind

    def read_lyrics(self, tid):
        tr = self.db.track(tid) or {}
        state = tr.get("lyrics", "") or ""  # "" — поиск ещё не закончился (или не начинался), иначе synced/plain/none
        p = self.lyrics_path(tid)
        if not p:
            return {"kind": "none", "text": "", "match": "", "rec_dur": 0, "scale": 1, "state": state}
        with open(p, "r", encoding="utf-8", errors="replace") as f:
            return {"kind": "synced" if p.endswith(".lrc") else "plain", "text": f.read(),
                    "match": tr.get("lyr_match", ""), "rec_dur": tr.get("lyr_dur", 0), "scale": tr.get("lyr_scale", 1),
                    "state": state}

    def queue_lyrics(self, tid):
        tr = self.db.track(tid)
        if not tr:
            return None

        def run(job):
            job.stage = "Ищу текст"
            res = self.find_lyrics(tid, force=False)
            job.stage = {"synced": "Текст найден", "plain": "Найден текст без таймингов"}.get(res["kind"], "Текста нет")
        return self.jobs.add("lyrics", "Текст: %s" % tr["title"], run)

    # ---------------------------------------------------------- SoundCloud
    def sc_search_raw(self, q, limit=24, offset=0):
        try:
            return sc.search(q, limit, offset)
        except sc.SCError as first:
            if not ytdlp.available():
                raise sc.SCError("%s. %s" % (first, ytdlp.HINT))
            return ytdlp.search(q, limit, offset)

    def view_all(self, rows):
        """Найденные треки для интерфейса: lib — номер трека, если он уже в библиотеке."""
        out = []
        for n in rows:
            v = sc.public_view(n)
            dupe = self.db.find_dupe(n.get("sc_id") or None, n.get("url") or None)
            v["lib"] = dupe["id"] if dupe else None
            out.append(v)
        return out

    def sc_search(self, q, limit=24, offset=0):
        return self.view_all(self.sc_search_raw(q, limit, offset))

    def ext_check(self, keys):
        """Есть ли звук у треков из других каталогов: {ключ: {'none', 'sc', 'lib', 'cover'}}. Что не удалось проверить, того в ответе нет.
        У треков в плейлисте Spotify обложек нет, поэтому показываем обложку найденного трека."""
        rows = []
        for k in keys:
            try:
                rows.append(ext.meta(k))
            except sc.SCError:
                pass
        state, out = ext.resolve_all(rows), {}
        for n in rows:
            r = state.get(n["sc_id"], 0)
            if r == 0:
                continue
            real = r["info"]["sc_id"] if r and r["via"] == "sc" else None
            dupe = self.db.find_dupe(real, n["url"])
            cover = "" if n.get("cover_url") or not r else sc.public_view(r["info"] if r["via"] == "sc" else r["to"])["cover"]
            out[n["sc_id"]] = {"none": not r, "sc": real, "lib": dupe["id"] if dupe else None, "cover": cover}
        return out

    def sc_expand(self, url):
        now = time.time()
        for k in [k for k, (ts, _) in self._expand_cache.items() if now - ts > 600]:
            self._expand_cache.pop(k, None)
        if url in self._expand_cache:
            return self._expand_cache[url][1]
        try:
            res = ext.expand(url) if ext.source_of(url) else sc.expand(url)
        except sc.SCError as first:
            if ext.source_of(url):
                raise
            if not ytdlp.available():
                raise sc.SCError("%s. %s" % (first, ytdlp.HINT))
            res = ytdlp.expand(url)
        if len(self._expand_cache) >= 3:
            self._expand_cache.pop(next(iter(self._expand_cache)))
        self._expand_cache[url] = (now, res)
        return res

    def enqueue_sc(self, info, playlist_id=None, pos=None):
        label = ("%s – %s" % (info["artist"], info["title"])) if info.get("artist") else info["title"]

        def run(job):
            return self.add_sc(job, info, playlist_id, pos)
        return self.jobs.add("download", label, run, sc_id=info.get("sc_id"), playlist=playlist_id)

    def enqueue_import(self, url, name=None, playlist_id=None):
        """Импорт плейлиста. С playlist_id докачивает новые треки в уже существующий плейлист."""
        def run(job):
            job.stage = "Читаю плейлист"
            res = self.sc_expand(url)
            tracks = res["tracks"]
            if not tracks:
                raise ValueError("В плейлисте нет доступных треков")
            if playlist_id is not None and not self.db.one("SELECT id FROM playlists WHERE id=?", (playlist_id,)):
                raise ValueError("Плейлист не найден")
            job.title = "Импорт: %s" % (name or res["title"])[:60]
            lost = self._ext_missing(job, tracks) if ext.source_of(url) else {}
            if job.cancelled():
                return None
            if len(lost) == len(tracks) and playlist_id is None:
                raise ValueError("Ни один трек из этого плейлиста не нашёлся на SoundCloud")
            pid = playlist_id
            if pid is None:
                pid = self.db.add_playlist((name or res["title"]).strip() or i18n.tr("Плейлист SoundCloud"), url)
            if ext.source_of(url):
                self.db.set_missing(pid, [{"title": n["title"], "artist": n["artist"], "url": n["url"]} for n in tracks if n["sc_id"] in lost])
            job.meta["playlist"], job.meta["missing"] = pid, len(lost)
            put = 0
            for i, n in enumerate(tracks):
                if job.cancelled():
                    break
                if n["sc_id"] in lost:
                    continue
                put += 1
                job.progress = (i + 1) / len(tracks)
                job.stage = "В очередь: %d из %d" % (i + 1, len(tracks))
                self.enqueue_sc(n, pid, None if playlist_id is not None else i)
            job.stage = "Поставлено в загрузку: %d. Не нашлось: %d" % (put, len(lost)) if lost else "Поставлено в загрузку: %d" % put
            return pid
        return self.jobs.add("import", "Импорт: %s" % re.sub(r"^https?://(www\.)?(soundcloud\.com/)?", "", url)[:60], run)

    def _ext_missing(self, job, tracks):
        """Плейлист из другого каталога: ищет звук каждому треку. Возвращает ключи тех, которых нигде нет."""
        todo = [n for n in tracks if not self.db.find_dupe(None, n["url"])]

        def step(i):
            job.progress = i / len(todo)
            job.stage = "Ищу треки: %d из %d" % (i, len(todo))
        state = ext.resolve_all(todo, step, job.cancelled)
        return {k for k, r in state.items() if r is None}

    def redownload(self, tid):
        """Файл трека пропал или испорчен: скачать его заново оттуда же и подменить в той же записи
        (лайки, плейлисты, прослушивания и текст остаются)."""
        tr = self.db.track(tid)
        src = (ext.key_of(tr["sc_url"]) or tr["sc_id"]) if tr else None
        if not src:
            raise sc.SCError("Это ваш файл, скачать его заново неоткуда")
        info = {"sc_id": src, "duration": tr["duration"], "url": tr["sc_url"] or "", "title": tr["title"], "artist": tr["artist"] or "", "album": tr["album"] or ""}

        def run(job):
            return self.add_sc(job, info, replace=tid)
        return self.jobs.add("download", "Заново: %s" % tr["title"], run, sc_id=src)

    def add_sc(self, job, info, playlist_id=None, pos=None, replace=None):
        def known(sc_id, url):
            return None if replace else self.db.find_dupe(sc_id or None, url or None)
        key = info["sc_id"] if ext.is_key(info.get("sc_id")) else None  # трек из YouTube Music или Spotify
        dupe = known(None if key else info.get("sc_id"), ext.page_url(key) if key else info.get("url"))
        if key and not dupe:
            job.stage = "Ищу, откуда скачать"
            info = ext.audio_info(info)
            dupe = known(info["sc_id"], None)
        if dupe:
            if playlist_id is not None:
                self.db.playlist_add(playlist_id, dupe["id"], pos)
            job.stage = "Уже в библиотеке"
            job.meta["dupe"] = True
            return dupe["id"]

        info = dict(info)
        if info.get("sc_id"):
            job.stage = "Читаю данные трека"
            try:  # свежие метаданные и токен доступа: данные из очереди могли устареть
                fresh = sc.norm_track(sc.api("/tracks/%s" % info["sc_id"]))
                for k in ("album", "policy", "auth", "transcodings", "uploader"):
                    info[k] = (key and k == "album" and info.get(k)) or fresh[k] or info.get(k)
                for k in ("duration", "cover_url", "url", "artist"):
                    info[k] = info.get(k) or fresh[k]
            except sc.SCError:
                pass

        cover_big = cover_small = None
        try:
            big, small = sc.cover_variants(info.get("cover_url"))
            if big:
                cover_big = sc.fetch_bytes(big)
                try:
                    cover_small = sc.fetch_bytes(small)
                except (sc.SCError,) + sc.NET_ERRORS:
                    cover_small = cover_big
        except (sc.SCError, ValueError) + sc.NET_ERRORS:  # без обложки трек всё равно скачиваем
            cover_big = cover_small = None

        title, artist = info["title"], info.get("artist") or ""
        stem = sanitize("%s - %s" % (artist, title) if artist else title)
        tag = key or info.get("sc_id") or str(int(time.time()))
        dest = os.path.join(config.MUSIC, "%s [%s].mp3" % (stem, tag))
        part = dest + ".part"
        id3 = tags.build_id3(title, artist, info.get("album", ""), cover_big)
        job.stage = "Скачиваю"
        job.progress = 0.0

        def prog(f):
            job.progress = f
        used_fallback = False
        heard = next((x for x in (key, info.get("sc_id")) if discover.preview_kind(x)), None)
        kind = discover.preview_kind(heard)
        if kind and kind != "mp3":
            # трек уже слушали, и SoundCloud отдал его не в mp3: копируем как есть, без mp3-тега
            # (тег перед AAC делает файл нечитаемым для браузера), название и обложка всё равно в библиотеке
            dest = unique_path(config.MUSIC, "%s [%s].%s" % (stem, tag, kind))
            part = dest + ".part"
            with open(part, "wb") as out:
                ok = discover.take_preview(heard, out)
            if ok:
                job.stage = "Из прослушанного"
            else:  # кэш успели почистить: качаем как обычно
                self._rm(part)
                kind = None
                dest = os.path.join(config.MUSIC, "%s [%s].mp3" % (stem, tag))
                part = dest + ".part"
        try:
            if kind and kind != "mp3":
                pass  # уже скопирован выше
            elif not info.get("transcodings") and not info.get("sc_id") and not heard:
                raise sc.SCError("нет данных о потоке")
            else:
                with open(part, "wb") as out:  # трек уже слушали без скачивания: файл есть в кэше
                    out.write(id3)
                    cached = discover.take_preview(heard, out)
                if cached:
                    job.stage = "Из прослушанного"
                else:
                    sc.download(info, part, id3, prog, job.cancelled)
        except sc.Cancelled:
            self._rm(part)
            raise
        except (sc.SCError,) + sc.NET_ERRORS as e:
            self._rm(part)
            if not ytdlp.available() or not info.get("url"):
                raise sc.SCError("%s. %s" % (e, ytdlp.HINT))
            job.stage = "Скачиваю с YouTube" if info.get("via") == "yt" else "Запасной способ (yt-dlp)"
            job.progress = None
            work = os.path.join(config.TMP, "job%d" % job.id)
            try:
                res = ytdlp.download(info.get("dl_url") or info["url"], work, job.cancelled)
                suffix = os.path.splitext(res["path"])[1] or ".mp3"
                dest = unique_path(config.MUSIC, "%s [%s]%s" % (stem, tag, suffix))
                shutil.move(res["path"], dest)
                used_fallback = True
                if not artist and res.get("artist"):
                    artist = res["artist"]
                info = dict(info, duration=info.get("duration") or res.get("duration") or 0,
                            cover_url=info.get("cover_url") or res.get("cover_url") or "")
            finally:
                shutil.rmtree(work, ignore_errors=True)
        if not used_fallback:
            dest = move_into(part, dest)

        dur = info.get("duration") or 0
        if not dur or info.get("policy") == "SNIP" or dest.lower().endswith(".m4a"):  # в m4a длина точная
            dur = tags.read_tags(dest)["duration"] or dur
        with self.import_lock:
            dupe = known(info.get("sc_id"), info.get("url"))
            if replace:
                old = self.db.track(replace)
                self.db.update_track(replace, file=os.path.relpath(dest, config.MUSIC), duration=dur)
                if old and os.path.abspath(self.audio_path(old)) != os.path.abspath(dest):
                    self._rm(self.audio_path(old))
                job.stage = "Готово: файл скачан заново"
                return replace
            if dupe:
                self._rm(dest)
                tid = dupe["id"]
            else:
                tid = self.db.add_track(title=title, artist=artist, album=info.get("album", ""), duration=dur,
                                        file=os.path.relpath(dest, config.MUSIC), cover=0,
                                        source={"yt": "ytmusic", "sp": "spotify"}[key[:2]] if key else "soundcloud",
                                        sc_id=info.get("sc_id") or None, sc_url=info.get("url") or None)
        if not dupe:
            if cover_big:
                self.write_cover(tid, cover_big, cover_small)
            elif used_fallback and info.get("cover_url"):
                try:
                    data = sc.fetch_bytes(info["cover_url"])
                    self.write_cover(tid, data, None)
                except (sc.SCError, ValueError) + sc.NET_ERRORS:
                    pass
        if playlist_id is not None:
            self.db.playlist_add(playlist_id, tid, pos)
        # текст ищется отдельной фоновой задачей: трек готов к проигрыванию сразу, не дожидаясь поиска
        if self.settings.get("auto_lyrics", True) and not dupe:
            self.queue_lyrics(tid)
        job.stage = "Готово"
        return tid

    @staticmethod
    def _rm(path):
        try:
            os.remove(path)
        except OSError:
            pass

    # ---------------------------------------------------------- удаление
    def delete_track(self, tid, delete_file=True):
        tr = self.db.track(tid)
        if not tr:
            return
        if delete_file and not os.path.isabs(tr["file"]):
            self._rm(self.audio_path(tr))
        for p in (self.cover_path(tid), os.path.join(config.COVERS, "%d_s.jpg" % tid), self.lyrics_path(tid)):
            if p:
                self._rm(p)
        self.db.delete_track(tid)

    def repair_formats(self, ids=None):
        """Чинит файлы, где за mp3-тегом спрятан AAC/Opus (браузер их не открывает: «Не удалось воспроизвести»).
        Тег отрезается, расширение становится настоящим. Звук не перекодируется. Возвращает id исправленных."""
        rows = self.db.q("SELECT id, file FROM tracks" + (" WHERE id IN (%s)" % ",".join("?" * len(ids)) if ids else ""), tuple(ids or ()))
        fixed = []
        for r in rows:
            path = self.audio_path(r)
            if not path.lower().endswith(".mp3") or not os.path.isfile(path):
                continue
            found = tags.foreign_behind_id3(path)
            if not found:
                continue
            skip, ext = found
            new = unique_path(os.path.dirname(path), os.path.splitext(os.path.basename(path))[0] + "." + ext)
            part = new + ".part"
            try:
                tags.strip_prefix(path, part, skip)
                os.replace(part, new)
            except OSError:
                self._rm(part)
                continue
            self.db.update_track(r["id"], file=new if os.path.isabs(r["file"]) else os.path.relpath(new, config.MUSIC))
            real = tags.read_tags(new)["duration"]  # раньше длина считалась по файлу как по mp3
            if real > 0:
                self.db.update_track(r["id"], duration=real)
            self._rm(path)  # на Windows играющий файл не удалить — останется лишним, но в библиотеке уже новый
            fixed.append(r["id"])
        return fixed

    def repair_durations(self):
        """До версии 1.4.1 плеер записывал длину только начала трека (10–80 секунд): Firefox сообщает её раньше
        полной. Один раз перечитываем длину из файлов. Возвращает id исправленных."""
        if self.db.data_version() >= 1:
            return []
        fixed = []
        for r in self.db.q("SELECT id, file, duration, sc_id FROM tracks"):
            path = self.audio_path(r)
            if not path.lower().endswith((".m4a", ".mp4")):
                continue
            real = tags.read_tags(path)["duration"]
            if real > 0 and abs(real - r["duration"]) > 1.5:
                self.db.fix_duration(r["id"], r["sc_id"], real)
                fixed.append(r["id"])
        self.db.set_data_version(1)
        return fixed

    def repair(self):
        self.repair_formats()
        self.repair_durations()

    def cleanup_leftovers(self):
        for folder in (config.MUSIC, config.TMP):
            try:
                for n in os.listdir(folder):
                    p = os.path.join(folder, n)
                    if n.endswith(".part"):
                        self._rm(p)
                    elif folder == config.TMP and os.path.isdir(p):
                        shutil.rmtree(p, ignore_errors=True)
            except OSError:
                pass
