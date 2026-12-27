"""YouTube Music и Spotify: поиск, ссылки, подбор звука и импорт: python tests/test_sources.py"""
import json
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tests"))
tmp = tempfile.mkdtemp(prefix="velvet-sources-")
import mock_services as ms  # noqa: E402

fix = ms.make_fixtures(os.path.join(tmp, "fix"))
base, _mock = ms.start()
os.environ.update(PULSAR_DATA=os.path.join(tmp, "data"), PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base,
                  PULSAR_OVH=base, PULSAR_YTM=base, PULSAR_SPOTIFY=base,
                  PULSAR_YTDLP='"%s" "%s"' % (sys.executable, os.path.join(ROOT, "tests", "fake_ytdlp.py")), FAKE_TONE=fix["tone"], FAKE_CLIP=fix["clip"])
from pulsar import app, config, ext, i18n, sc, ytdlp  # noqa: E402

srv = app.create_server(0)
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
fails = []


def ok(name, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else "  " + str(extra)[:400]))
    if not cond:
        fails.append(name)


def call(method, path, body=None, lang="ru"):
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (PORT, path), data=json.dumps(body).encode() if body is not None else None, method=method,
                                 headers={"X-Pulsar": "1", "X-Pulsar-Lang": lang})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            data = r.read()
            return r.status, json.loads(data) if "json" in r.headers.get("Content-Type", "") else data
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def wait():
    end = time.time() + 40
    while time.time() < end:
        d = call("GET", "/api/jobs")[1]
        if not d["active"]:
            return d["jobs"]
        time.sleep(0.05)
    raise SystemExit("jobs timeout")


def state():
    return call("GET", "/api/state")[1]


def lookup(url):
    return call("GET", "/api/sc/lookup?url=" + urllib.parse.quote(url, safe=""))


print("== чья ссылка")
for url, want in (("https://music.youtube.com/watch?v=AAAAAAAAA01", "yt"), ("youtu.be/AAAAAAAAA01", "yt"), ("https://www.youtube.com/playlist?list=PL1", "yt"),
                  ("https://open.spotify.com/intl-de/track/trk001?si=1", "sp"), ("spotify:album:alb1", "sp"), ("https://soundcloud.com/a/b", None),
                  ("https://notyoutube.com/x", None), ("https://evil.example/open.spotify.com/track/1", None), ("просто слова", None)):
    ok("%s → %s" % (url, want), ext.source_of(url) == want, ext.source_of(url))

print("== тот же трек, а не ремикс и не кавер")


def T(title, artist, dur=200, uploader=None):
    return {"title": title, "artist": artist, "duration": dur, "uploader": uploader or artist}


same = [(T("Numb", "Linkin Park"), T("Numb", "Linkin Park", 201)), (T("In the End (Official Video)", "Linkin Park"), T("In The End [HD]", "LINKIN PARK", 200, "kolya")),
        (T("Low (feat. T-Pain)", "Flo Rida, T-Pain"), T("Low (feat T-Pain)", "Flo Rida")), (T("Numb - Remastered 2011", "Linkin Park"), T("Numb", "Linkin Park")),
        (T("Группа крови", "Кино"), T("Группа крови (премьера клипа 1988)", "Кино", 200, "arhiv")), (T("Umbrella", "Rihanna, JAŸ-Z"), T("Umbrella ft. Jay-Z", "Rihanna")),
        (T("How to Save a Life", "The Fray"), T("The Fray", "How To Save A Life", 201, "m4cite")), (T("Yellow", "Coldplay", 267), T("Yellow", "Coldplay", 273, "Coldplay"))]
other = [(T("Numb", "Linkin Park"), T("Numb (DJ X Remix)", "Linkin Park")), (T("Numb", "Linkin Park"), T("Numb (linkin Park / Play Along)", "Vitor Freitas")),
         (T("Bad Romance", "Lady Gaga"), T("Bad Romance (Lady Gaga)", "LOWDOWN")), (T("Viva La Vida", "Coldplay"), T("Coldplay Tribute (Viva La Vida)", "Viva La Vida")),
         (T("Numb", "Linkin Park"), T("Numb (slowed + reverb)", "Linkin Park")), (T("Numb", "Linkin Park"), T("Numb", "Linkin Park", 150)),
         (T("Numb (Live)", "Linkin Park"), T("Numb", "Linkin Park")), (T("Numb", "Linkin Park"), T("Numb", "Usher")),
         (T("Yellow", "Coldplay", 267), T("Yellow", "Coldplay", 273, "someone"))]
for w, g in same:
    ok("тот же: %s – %s = %s – %s" % (w["artist"], w["title"], g["artist"], g["title"]), ext.score(w, g, True) is not None)
for w, g in other:
    ok("другой: %s – %s ≠ %s – %s (%s с)" % (w["artist"], w["title"], g["artist"], g["title"], g["duration"]), ext.score(w, g, True) is None, ext.score(w, g, True))

print("== поиск в YouTube Music")
s, d = call("GET", "/api/sc/search?src=yt&q=neon")
r = d["results"][0]
ok("название, исполнитель, длина, обложка", s == 200 and (r["sc_id"], r["title"], r["artist"], r["duration"]) == ("yt.AAAAAAAAA01", "Neon Rain", "Aria Vale", 6) and r["cover"].endswith("=w226-h226-l90-rj"), d)
ok("адрес ведёт на YouTube Music", r["url"] == "https://music.youtube.com/watch?v=AAAAAAAAA01", r)
ok("больше ничего нет", d["more"] is False, d)
s, d = call("GET", "/api/sc/search?src=yt&q=salt%20all")
ok("вторая страница подгрузилась, повторов нет", [x["sc_id"] for x in d["results"]] == ["yt.AAAAAAAAA05", "yt.AAAAAAAAA01"], d)
ok("у обычного видео исполнитель из названия", (d["results"][0]["artist"], d["results"][0]["title"]) == ("Okra Tide", "Salt [Official Video]"), d["results"][0])
s, d = call("GET", "/api/yt/playlists?q=x")
ok("плейлисты YouTube Music", d["results"][0]["title"] == "Вечерний список" and d["results"][0]["url"].endswith("list=PLlist000001"), d)
ms.CTL["yt_fail"] = 403
s, d = call("GET", "/api/sc/search?src=yt&q=other")
ok("ошибка сайта показана словами", s == 502 and d["error"] == "YouTube Music вернул ошибку 403", (s, d))
ok("и переведена", call("GET", "/api/sc/search?src=yt&q=other", lang="en")[1]["error"].startswith("YouTube Music returned"), d)
ms.CTL["yt_fail"] = 0

print("== есть ли звук")
s, d = call("POST", "/api/sc/check", {"ids": ["yt.AAAAAAAAA01", "yt.AAAAAAAAA02", "yt.AAAAAAAAA04", "sp.trk003", "123", "../x"]})
i = d["items"]
ok("на SoundCloud", i["yt.AAAAAAAAA01"] == {"none": False, "sc": "1001", "lib": None, "cover": ""} and i["yt.AAAAAAAAA02"]["sc"] == "1002", i)
ok("фрагмент не годится, звук с YouTube", i["yt.AAAAAAAAA04"] == {"none": False, "sc": None, "lib": None, "cover": ""}, i)
ok("нет нигде", i["sp.trk003"]["none"] is True, i)
ok("чужие номера не проверяются", len(i) == 4, i)
lookup("https://open.spotify.com/playlist/mix1")
s, d = call("POST", "/api/sc/check", {"ids": ["sp.trk001", "sp.trk003"]})
ok("обложка трека Spotify берётся у найденного", d["items"]["sp.trk001"]["cover"] and not d["items"]["sp.trk003"]["cover"], d)

print("== прослушивание без скачивания")
s, a = call("GET", "/api/sc/stream/yt.AAAAAAAAA01")
ok("поток с SoundCloud", s == 200 and len(a) > 5000, (s, a[:80]))
s, a = call("GET", "/api/sc/stream/yt.AAAAAAAAA03")
ok("поток с YouTube через yt-dlp", s == 200 and len(a) > 5000, (s, a[:80]))
s, a = call("GET", "/api/sc/stream/sp.trk003")
ok("нет нигде: ошибка словами", s == 502 and a["error"] == "Трека нет на SoundCloud", (s, a))
ok("плохой номер не проходит", call("GET", "/api/sc/stream/yt.%2e%2e%2fx")[0] == 404)

print("== скачивание")
call("POST", "/api/sc/add", {"sc_id": "yt.AAAAAAAAA01", "title": "Neon Rain", "artist": "Aria Vale", "duration": 6, "url": r["url"], "cover": r["cover"]})
call("POST", "/api/sc/add", {"sc_id": "yt.AAAAAAAAA03", "title": "Лунный кот", "artist": "Нет Такого", "duration": 6})
jobs = wait()
t = {x["title"]: x for x in state()["tracks"]}
ok("оба в библиотеке", set(t) == {"Neon Rain", "Лунный кот"}, jobs)
ok("с SoundCloud: номер SoundCloud и адрес YouTube Music", (t["Neon Rain"]["sc_id"], t["Neon Rain"]["sc_url"]) == ("1001", r["url"]), t["Neon Rain"])
ok("альбом и источник", t["Neon Rain"]["album"] == "Night Tapes" and t["Neon Rain"]["source"] == "ytmusic", t["Neon Rain"])
ok("с YouTube: номера SoundCloud нет", t["Лунный кот"]["sc_id"] is None and t["Лунный кот"]["sc_url"].endswith("AAAAAAAAA03") and abs(t["Лунный кот"]["duration"] - 6) < 1, t["Лунный кот"])
ok("обложка из каталога", all(x["cover"] for x in t.values()), t)
s, d = call("POST", "/api/sc/check", {"ids": ["yt.AAAAAAAAA01"]})
ok("проверка знает, что трек уже есть", d["items"]["yt.AAAAAAAAA01"]["lib"] == t["Neon Rain"]["id"], d)
call("POST", "/api/sc/add", {"sc_id": "sp.trk001", "title": "Neon Rain", "artist": "Aria Vale", "duration": 6})
j = wait()[-1]
ok("тот же трек из Spotify не дублируется", j["dupe"] and len(state()["tracks"]) == 2, j)
os.remove(os.path.join(config.MUSIC, app.APP.db.track(t["Лунный кот"]["id"])["file"]))
ok("потерянный файл можно вернуть", call("GET", "/api/audio/%d/check" % t["Лунный кот"]["id"])[1]["sc"] is True)
call("POST", "/api/tracks/%d/redownload" % t["Лунный кот"]["id"])
wait()
ok("файл скачан заново в ту же запись", call("GET", "/api/audio/%d" % t["Лунный кот"]["id"])[0] == 200 and len(state()["tracks"]) == 2)
s, d = call("POST", "/api/sc/quickadd", {"q": "salt", "src": "yt"})
wait()
ok("быстрое добавление", d["title"].startswith("Salt") and any(x["sc_id"] == "2005" for x in state()["tracks"]), d)

print("== ссылки")
s, d = lookup("https://music.youtube.com/playlist?list=PLlist000001&si=x")
ok("плейлист YouTube целиком, без повторов", d["title"] == "Вечерний список" and [x["sc_id"][-2:] for x in d["tracks"]] == ["01", "02", "03", "04", "06"] and d["src"] == "yt", d)
ok("уже скачанные отмечены", d["known"] == 2, d["known"])
s, d = lookup("https://music.youtube.com/playlist?list=OLAK5uy_album")
ok("альбом: название и исполнитель со страницы альбома", d["title"] == "Night Tapes" and d["tracks"][0]["artist"] == "Aria Vale" and d["count"] == 1, d)
s, d = lookup("https://youtu.be/AAAAAAAAA02?si=x")
ok("один трек", d["kind"] == "track" and d["tracks"][0]["title"].startswith("Midnight Drive") and d["tracks"][0]["duration"] == 6, d)
ok("трек с радио — это трек", lookup("https://www.youtube.com/watch?v=AAAAAAAAA02&list=RDAMVMAAAAAAAAA02")[1]["kind"] == "track")
ok("трек из плейлиста — это плейлист", lookup("https://music.youtube.com/watch?v=AAAAAAAAA02&list=PLlist000001")[1]["kind"] == "playlist")
ok("личный плейлист", "личный" in lookup("https://music.youtube.com/playlist?list=LM")[1]["error"])
ok("пустой или закрытый плейлист", lookup("https://music.youtube.com/playlist?list=PLnone")[1]["error"].startswith("Плейлист пуст"))
ok("канал — не плейлист", "не похожа" in lookup("https://www.youtube.com/@someone")[1]["error"])
s, d = lookup("https://open.spotify.com/intl-de/playlist/mix1?si=1")
ok("плейлист Spotify без подкастов", d["title"] == "Утро" and d["count"] == 4 and d["src"] == "sp" and d["note"] == "", d)
ok("исполнители без странных пробелов", d["tracks"][1]["artist"] == "Lumen Drift, Mira Kell", d["tracks"][1])
s, d = lookup("spotify:playlist:big1")
ok("сотня треков — предупреждение", d["count"] == 100 and "100" in d["note"], d.get("note"))
s, d = lookup("https://open.spotify.com/album/alb1")
ok("альбом Spotify", d["title"] == "Glass" and d["tracks"][0]["cover"].endswith("/art/sp-big"), d)
ok("трек Spotify", lookup("https://open.spotify.com/track/trk001")[1]["tracks"][0]["artist"] == "Aria Vale")
ok("нет такого", lookup("https://open.spotify.com/track/zzz")[1]["error"] == "Не найдено: проверьте ссылку")
ok("исполнитель Spotify — не плейлист", "не похожа" in lookup("https://open.spotify.com/artist/abc")[1]["error"])

print("== импорт плейлиста")
call("POST", "/api/sc/import", {"url": "https://open.spotify.com/playlist/mix1", "name": "Утро"})
jobs = wait()
st = state()
pl = st["playlists"][-1]
by = {x["id"]: x for x in st["tracks"]}
ok("порядок сохранён", [by[x]["title"] for x in pl["tracks"]] == ["Neon Rain", "Glass Harbour", "Группа крови - Remastered 2011"], [by[x]["title"] for x in pl["tracks"]])
ok("ненайденное записано в плейлист", pl["missing"] == [{"title": "Нигде нет", "artist": "Никто", "url": "https://open.spotify.com/track/trk003"}], pl)
imp = [j for j in jobs if j["kind"] == "import"][-1]
ok("задача говорит, сколько не нашлось", imp["missing"] == 1 and "Не нашлось: 1" in imp["stage"] and imp["title"] == "Импорт: Утро", imp)
ok("обложка трека Spotify взята с его страницы", by[pl["tracks"][1]]["cover"] > 0)
call("POST", "/api/sc/import", {"url": "https://open.spotify.com/playlist/mix1", "playlist_id": pl["id"]})
wait()
pl2 = state()["playlists"][-1]
ok("обновление ничего не дублирует", pl2["tracks"] == pl["tracks"] and len(pl2["missing"]) == 1 and len(state()["playlists"]) == len(st["playlists"]), pl2)

print("== без yt-dlp")
ytdlp.available = lambda: False
ext._hits.clear()
s, d = call("POST", "/api/sc/check", {"ids": ["yt.AAAAAAAAA01", "yt.AAAAAAAAA03", "yt.AAAAAAAAA06"]})
ok("чего нет на SoundCloud, того нет", [d["items"]["yt.AAAAAAAAA0%d" % n]["none"] for n in (1, 3, 6)] == [False, False, True] or d["items"]["yt.AAAAAAAAA03"]["lib"], d)
ok("интерфейс знает, что yt-dlp не стоит", d["ytdlp"] is False, d)
s, a = call("GET", "/api/sc/stream/yt.AAAAAAAAA06")
ok("подсказка про yt-dlp", s == 502 and "yt-dlp" in a["error"], a)

print("== переводы сообщений")
for lang in ("uk", "en", "de", "es"):
    i18n.set_lang(lang)
    bad = [m for m in ("Нет связи с Spotify: x", "Не найдено: проверьте ссылку", "Spotify вернул ошибку 500", "Spotify вернул неожиданный ответ", "Трека нет на SoundCloud",
                       "Трека нет на SoundCloud. С yt-dlp плеер возьмёт его с YouTube", "Ищу треки: 1 из 2", "Поставлено в загрузку: 3. Не нашлось: 1", "Ищу, откуда скачать",
                       "Скачиваю с YouTube", "Плейлист пуст, закрыт или удалён", "Ни один трек из этого плейлиста не нашёлся на SoundCloud",
                       "Это личный плейлист, его видно только из аккаунта. Откройте к нему доступ по ссылке", "Это ваш файл, скачать его заново неоткуда",
                       "Эта ссылка не похожа на трек или плейлист YouTube Music", "Эта ссылка не похожа на трек, альбом или плейлист Spotify",
                       "В YouTube Music ничего не найдено по запросу «x»", "Spotify показывает без входа только первые 100 треков плейлиста.") if i18n.tr_msg(m) == m]
    ok("все сообщения переведены: " + lang, not bad, bad)

print()
if fails:
    print("ПРОВАЛЕНО: %d" % len(fails))
    for f in fails:
        print("  -", f)
    sys.exit(1)
print("ВСЁ ОК")
