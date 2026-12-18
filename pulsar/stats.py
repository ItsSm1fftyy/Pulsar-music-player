"""Статистика прослушиваний: топы, время по часам и дням, серии, находки, забытые любимые.
Считается из таблицы history (что, когда, сколько звучало, откуда включили) и библиотеки.
Время везде местное: сервер работает на том же компьютере, что и плеер."""
import datetime as dt
import time

from . import i18n

RANGES = {"week": 7, "month": 30, "year": 365, "all": 0}
SOURCES = {"wave": "Моя волна", "pl": "Плейлисты", "favs": "Мне нравится", "lib": "Библиотека", "find": "Поиск и исполнители", "other": "Другое"}


def counted(r):
    """Прослушивание засчитывается, если трек звучал 30 секунд или половину длины."""
    return r["secs"] >= 30 or (r["dur"] > 0 and r["secs"] >= r["dur"] * 0.5)


def skipped(r):
    """Переключили почти сразу: меньше 30 секунд и меньше трети трека."""
    return r["secs"] < 30 and (r["dur"] <= 0 or r["secs"] < r["dur"] / 3)


def key(r):
    if r["tid"] is not None:
        return "t%d" % r["tid"]
    if r["sc_id"]:
        return "sc" + str(r["sc_id"])
    return "x" + (r["artist"] or "").lower() + "|" + (r["title"] or "").lower()


def source(ctx):
    ctx = ctx or ""
    if ctx == "wave":
        return "wave"
    if ctx.startswith("pl:"):
        return "pl"
    if ctx == "favs":
        return "favs"
    if ctx in ("lib", "home", "library"):
        return "lib"
    if ctx in ("search", "sc", "artist") or ctx.startswith("artist"):
        return "find"
    return "other"


def day_of(ts):
    return dt.date.fromtimestamp(ts)


def midnight(d):
    return int(time.mktime(d.timetuple()))


def streaks(days):
    """Текущая серия (дней подряд со звуком, включая сегодня или вчера) и самая длинная."""
    if not days:
        return 0, 0
    s = sorted(days)
    best = run = 1
    for a, b in zip(s, s[1:]):
        run = run + 1 if (b - a).days == 1 else 1
        best = max(best, run)
    today = dt.date.today()
    d = today if today in days else today - dt.timedelta(days=1)
    cur = 0
    while d in days:
        cur += 1
        d -= dt.timedelta(days=1)
    return cur, best


def item(r, plays, secs):
    return {"tid": r["tid"], "sc_id": r["sc_id"], "title": r["title"], "artist": r["artist"], "cover": r["cover"],
            "plays": plays, "secs": round(secs)}


def compute(db, rng="month", now=None):
    now = int(now or time.time())
    n_days = RANGES.get(rng, 30)
    today = dt.date.fromtimestamp(now)
    since = midnight(today - dt.timedelta(days=n_days - 1)) if n_days else 0
    prev_since = midnight(today - dt.timedelta(days=2 * n_days - 1)) if n_days else 0

    hist = db.q("SELECT * FROM history ORDER BY ts")
    tracks = {t["id"]: t for t in db.q("SELECT id, title, artist, duration, plays, fav, added, sc_id, cover FROM tracks")}
    playlists = {p["id"]: p for p in db.q("SELECT id, name FROM playlists")}
    for r in hist:  # у треков библиотеки — нынешние название и исполнитель (их могли поправить)
        t = tracks.get(r["tid"]) if r["tid"] is not None else None
        if t:
            r["title"], r["artist"] = t["title"], t["artist"] or r["artist"]
    rows = [r for r in hist if r["ts"] >= since]
    prev = [r for r in hist if prev_since <= r["ts"] < since] if n_days else []

    # ---- итоги
    secs = sum(r["secs"] for r in rows)
    plays = [r for r in rows if counted(r)]
    days = {}
    for r in rows:
        d = day_of(r["ts"])
        days[d] = days.get(d, 0) + r["secs"]
    active = [d for d, v in days.items() if v >= 60]
    all_days = set()
    for r in hist:
        if r["secs"] >= 20:
            all_days.add(day_of(r["ts"]))
    cur_streak, best_streak = streaks(all_days)

    # сессии: прослушивания с перерывами меньше 15 минут
    longest = {"secs": 0, "ts": 0}
    s_start = s_end = None
    s_secs = 0
    for r in rows:
        if s_end is not None and r["ts"] - s_end < 900:
            s_secs += r["secs"]
        else:
            s_start, s_secs = r["ts"], r["secs"]
        s_end = r["ts"] + r["secs"]
        if s_secs > longest["secs"]:
            longest = {"secs": round(s_secs), "ts": s_start}

    # ---- топы
    by = {}
    for r in rows:
        k = key(r)
        e = by.get(k)
        if not e:
            e = by[k] = {"r": r, "plays": 0, "secs": 0.0, "starts": 0, "skips": 0}
        e["r"] = r  # самая свежая запись: название и обложка актуальные
        e["secs"] += r["secs"]
        e["starts"] += 1
        e["plays"] += 1 if counted(r) else 0
        e["skips"] += 1 if skipped(r) else 0
    if rng == "all":  # прослушивания до появления истории хранятся только счётчиком у трека
        for tid, t in tracks.items():
            k = "t%d" % tid
            if t["plays"] and (k not in by or by[k]["plays"] < t["plays"]):
                e = by.setdefault(k, {"r": {"tid": tid, "sc_id": t["sc_id"], "title": t["title"], "artist": t["artist"], "cover": ""},
                                      "plays": 0, "secs": t["plays"] * (t["duration"] or 180), "starts": 0, "skips": 0})
                e["plays"] = t["plays"]
    top_tracks = sorted(by.values(), key=lambda e: (e["plays"], e["secs"]), reverse=True)
    top_tracks = [item(e["r"], e["plays"], e["secs"]) for e in top_tracks if e["plays"] > 0][:10]

    arts = {}
    for e in by.values():
        name = (e["r"]["artist"] or "").strip()
        if not name:
            continue
        a = arts.setdefault(name.lower(), {"artist": name, "plays": 0, "secs": 0.0, "tracks": 0, "best": None, "best_plays": -1})
        a["plays"] += e["plays"]
        a["secs"] += e["secs"]
        a["tracks"] += 1
        if e["plays"] > a["best_plays"]:
            a["best"], a["best_plays"] = item(e["r"], e["plays"], e["secs"]), e["plays"]
    top_artists = sorted((a for a in arts.values() if a["plays"] > 0), key=lambda a: (a["secs"], a["plays"]), reverse=True)[:10]
    for a in top_artists:
        a["secs"] = round(a["secs"])
        a.pop("best_plays", None)

    # ---- откуда слушали
    src = {k: 0.0 for k in SOURCES}
    pls = {}
    for r in rows:
        s = source(r["ctx"])
        src[s] += r["secs"]
        if s == "pl":
            try:
                pid = int(r["ctx"][3:])
            except ValueError:
                continue
            p = pls.setdefault(pid, {"id": pid, "name": (playlists.get(pid) or {}).get("name", i18n.tr("Удалённый плейлист")), "secs": 0.0, "plays": 0})
            p["secs"] += r["secs"]
            p["plays"] += 1 if counted(r) else 0
    sources = [{"key": k, "name": SOURCES[k], "secs": round(v)} for k, v in sorted(src.items(), key=lambda kv: -kv[1]) if v > 0]
    top_playlists = sorted(pls.values(), key=lambda p: -p["secs"])[:6]
    for p in top_playlists:
        p["secs"] = round(p["secs"])

    # ---- часы, дни недели, календарь
    hours = [0.0] * 24
    week = [0.0] * 7
    for r in rows:
        t = time.localtime(r["ts"])
        hours[t.tm_hour] += r["secs"]
        week[t.tm_wday] += r["secs"]
    if n_days and n_days <= 30:
        cal = [{"d": (today - dt.timedelta(days=i)).isoformat(), "secs": round(days.get(today - dt.timedelta(days=i), 0))} for i in range(n_days - 1, -1, -1)]
    else:  # год: сетка по неделям, как календарь вкладов, 53 недели до сегодняшнего дня
        start = today - dt.timedelta(days=today.weekday() + 52 * 7)
        allday = {}
        for r in hist:
            d = day_of(r["ts"])
            allday[d] = allday.get(d, 0) + r["secs"]
        cal = [{"d": (start + dt.timedelta(days=i)).isoformat(), "secs": round(allday.get(start + dt.timedelta(days=i), 0))}
               for i in range((today - start).days + 1)]

    # ---- находки, на повторе, забытые, пропускаемые
    first_seen = {}
    last_seen = {}
    total_plays = {}
    for r in hist:
        k = key(r)
        first_seen.setdefault(k, r["ts"])
        last_seen[k] = r["ts"]
        total_plays[k] = total_plays.get(k, 0) + (1 if counted(r) else 0)
    new_keys = [k for k in by if first_seen.get(k, 0) >= since and by[k]["plays"] > 0]
    discoveries = sorted((by[k] for k in new_keys), key=lambda e: (e["plays"], e["secs"]), reverse=True)
    week_ago = now - 7 * 86400
    rep = {}
    for r in hist:
        if r["ts"] >= week_ago and counted(r):
            k = key(r)
            e = rep.setdefault(k, {"r": r, "plays": 0, "secs": 0.0})
            e["plays"] += 1
            e["secs"] += r["secs"]
    on_repeat = [item(e["r"], e["plays"], e["secs"]) for e in sorted(rep.values(), key=lambda e: -e["plays"]) if e["plays"] >= 2][:5]
    month_ago = now - 30 * 86400
    last_rec = {}
    for r in hist:
        last_rec[key(r)] = r
    forgotten = [dict(item(last_rec[k], total_plays[k], 0), last=last_seen[k]) for k in total_plays
                 if total_plays[k] >= 3 and last_seen[k] < month_ago]
    forgotten.sort(key=lambda e: -e["plays"])
    skips = [dict(item(e["r"], e["plays"], e["secs"]), starts=e["starts"], skips=e["skips"])
             for e in by.values() if e["starts"] >= 3 and e["skips"] / e["starts"] >= 0.5]
    skips.sort(key=lambda e: (-e["skips"] / e["starts"], -e["starts"]))

    # ---- библиотека
    lib_secs = sum(t["duration"] or 0 for t in tracks.values())
    months = []
    for i in range(11, -1, -1):
        y, m = today.year, today.month - i
        while m <= 0:
            y, m = y - 1, m + 12
        a = midnight(dt.date(y, m, 1))
        b = midnight(dt.date(y + (m == 12), m % 12 + 1, 1))
        months.append({"m": "%04d-%02d" % (y, m), "n": sum(1 for t in tracks.values() if a <= (t["added"] or 0) < b)})
    pl_info = []
    for p in db.playlists():
        ids = p["tracks"]
        pl_info.append({"id": p["id"], "name": p["name"], "count": len(ids),
                        "secs": round(sum((tracks.get(i) or {}).get("duration") or 0 for i in ids)),
                        "plays": sum((tracks.get(i) or {}).get("plays") or 0 for i in ids)})

    prev_secs = sum(r["secs"] for r in prev)
    first = hist[0] if hist else None
    return {
        "range": rng, "since": since, "now": now,
        "totals": {
            "secs": round(secs), "plays": len(plays), "starts": len(rows),
            "tracks": len({key(r) for r in plays}), "artists": len({(r["artist"] or "").lower() for r in plays if r["artist"]}),
            "days": len(active), "span": n_days or (max(1, (today - day_of(first["ts"])).days + 1) if first else 0),
            "prev_secs": round(prev_secs) if n_days else None,
            "streak": cur_streak, "best_streak": best_streak, "longest": longest,
            "skips": sum(1 for r in rows if skipped(r)),
        },
        "first": dict(item(first, 0, 0), ts=first["ts"]) if first else None,
        "top_tracks": top_tracks, "top_artists": top_artists, "top_playlists": top_playlists,
        "sources": sources, "hours": [round(x) for x in hours], "weekdays": [round(x) for x in week], "calendar": cal,
        "discoveries": {"count": len(new_keys), "items": [item(e["r"], e["plays"], e["secs"]) for e in discoveries[:6]]},
        "on_repeat": on_repeat, "forgotten": forgotten[:6], "skipped": skips[:5],
        "library": {"tracks": len(tracks), "favs": sum(1 for t in tracks.values() if t["fav"]), "secs": round(lib_secs),
                    "playlists": len(playlists), "plays": sum(t["plays"] or 0 for t in tracks.values()),
                    "months": months, "playlist_info": sorted(pl_info, key=lambda p: -p["count"])},
        "history_size": len(hist),
    }
