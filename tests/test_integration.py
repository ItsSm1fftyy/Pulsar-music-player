"""Сквозная проверка бэкенда на заглушках: python tests/test_integration.py"""
import json
import os
import sys
import tempfile
import time
import threading
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tests"))

tmp = tempfile.mkdtemp(prefix="pulsar-test-")
import mock_services as ms  # noqa: E402

fix = ms.make_fixtures(os.path.join(tmp, "fix"))
base, _mock = ms.start()
os.environ.update(PULSAR_DATA=os.path.join(tmp, "data"), PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base, PULSAR_OVH=base,
                  PULSAR_YTDLP='"%s" "%s"' % (sys.executable, os.path.join(ROOT, "tests", "fake_ytdlp.py")),
                  FAKE_TONE=fix["tone"], FAKE_CLIP=fix["clip"])

from pulsar import app, config, tags  # noqa: E402

srv = app.create_server(0)
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = "http://127.0.0.1:%d" % PORT
fails = []


def check(name, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + name + ((" — " + str(extra)[:300]) if (extra and not cond) else ""))
    if not cond:
        fails.append(name)


def call(method, path, body=None, raw=None, headers=None, host=None):
    h = {"X-Pulsar": "1"}
    if host:
        h["Host"] = host
    h.update(headers or {})
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    if body is not None:
        h["Content-Type"] = "application/json"
    req = urllib.request.Request(URL + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            payload = r.read()
            ct = r.headers.get("Content-Type", "")
            return r.status, (json.loads(payload) if "json" in ct else payload), r.headers
    except urllib.error.HTTPError as e:
        payload = e.read()
        try:
            return e.code, json.loads(payload), e.headers
        except ValueError:
            return e.code, payload, e.headers


def wait_jobs(timeout=40):
    end = time.time() + timeout
    while time.time() < end:
        _, d, _ = call("GET", "/api/jobs")
        if d["active"] == 0:
            return d["jobs"]
        time.sleep(0.2)
    raise SystemExit("jobs timeout")


def state():
    return call("GET", "/api/state")[1]


print("== базовое")
s, d, _ = call("GET", "/api/ping")
check("ping", d.get("app") == "pulsar")
check("state пуст", state()["tracks"] == [])
s, _, _ = call("POST", "/api/settings", {"x": 1}, headers={"X-Pulsar": ""})
check("POST без X-Pulsar → 403", s == 403)
s, _, _ = call("GET", "/api/state", host="evil.example:%d" % PORT)
check("чужой Host → 403", s == 403)
s, _, _ = call("POST", "/api/settings", {"theme": "x"}, headers={"Origin": "http://evil.example"})
check("чужой Origin → 403", s == 403)
check("index.html отдаётся", call("GET", "/")[0] in (200, 404))

print("== поиск SoundCloud")
s, d, _ = call("GET", "/api/sc/search?q=" + urllib.parse.quote("neon"))
res = d["results"]
check("поиск вернул результаты", s == 200 and len(res) >= 1, d)
check("в результатах есть Neon Rain", any(r["title"] == "Neon Rain" for r in res))
check("заблокированный трек скрыт", not any(r["sc_id"] == "1005" for r in res))
s, d, _ = call("GET", "/api/sc/search?q=ghost")
g = d["results"][0]
check("«Артист - Название» разобрано", g["artist"] == "Ghost Signal" and g["title"].startswith("Midnight Drive"), g)

print("== добавление трека (+ текст)")
s, d, _ = call("POST", "/api/sc/add", {"sc_id": "1001", "title": "Neon Rain", "artist": "Aria Vale", "cover": res[0]["cover"]})
check("job создан", s == 200 and "job" in d)
jobs = wait_jobs()
st = state()
tr = [t for t in st["tracks"] if t["title"] == "Neon Rain"]
check("трек в библиотеке", len(tr) == 1, jobs)
if tr:
    t = tr[0]
    check("обложка оптимизирована (cover=2)", t["cover"] == 2)
    check("текст синхронизированный", t["lyrics"] == "synced", t)
    check("длительность ≈ 6с", abs(t["duration"] - 6) < 0.5, t["duration"])
    full = call("GET", "/api/audio/%d" % t["id"])[1]
    check("аудио отдаётся", len(full) > 5000)
    tg = tags.read_tags(os.path.join(config.MUSIC, [f for f in os.listdir(config.MUSIC) if f.endswith(".mp3")][0]))
    check("ID3 записан в файл", tg["title"] == "Neon Rain" and tg["artist"] == "Aria Vale" and tg["album"] == "Night Tapes", tg)
    check("обложка внутри mp3", bool(tg["cover"]))
    s, body, h = call("GET", "/api/audio/%d" % t["id"], headers={"Range": "bytes=100-199"})
    check("Range → 206, 100 байт", s == 206 and len(body) == 100 and h["Content-Range"].startswith("bytes 100-199/"))
    check("Range совпадает с файлом", body == full[100:200])
    s, body, h = call("GET", "/api/audio/%d" % t["id"], headers={"Range": "bytes=-50"})
    check("Range суффикс", s == 206 and len(body) == 50 and body == full[-50:])
    s, _, _ = call("GET", "/api/audio/%d" % t["id"], headers={"Range": "bytes=99999999-"})
    check("Range за пределами → 416", s == 416)
    s, body, _ = call("GET", "/api/cover/%d?s=1" % t["id"])
    check("маленькая обложка", s == 200 and body[:2] == b"\xff\xd8" and len(body) < len(call("GET", "/api/cover/%d" % t["id"])[1]))
    s, d, _ = call("GET", "/api/lyrics/%d" % t["id"])
    check("тексты читаются", d["kind"] == "synced" and "Rain on the glass" in d["text"])
    s, d, _ = call("POST", "/api/sc/add", {"sc_id": "1001", "title": "Neon Rain"})
    wait_jobs()
    check("повторное добавление не дублирует", len([x for x in state()["tracks"] if x["title"] == "Neon Rain"]) == 1)

print("== быстрое добавление (HLS-only, текст без таймингов)")
s, d, _ = call("POST", "/api/sc/quickadd", {"q": "ghost signal midnight"})
check("quickadd ok", s == 200 and d["title"].startswith("Midnight Drive"), d)
jobs = wait_jobs()
t2 = [t for t in state()["tracks"] if t["title"].startswith("Midnight Drive")]
check("HLS скачан", len(t2) == 1, jobs)
if t2:
    check("plain-текст найден", t2[0]["lyrics"] == "plain", t2[0])
    check("обложки нет → cover=2 из аватара", t2[0]["cover"] in (0, 2))
    check("длительность HLS ≈ 6с", abs(t2[0]["duration"] - 6) < 0.6, t2[0]["duration"])

print("== импорт плейлиста")
s, d, _ = call("GET", "/api/sc/lookup?url=" + urllib.parse.quote("https://soundcloud.com/aria-vale/sets/my-set"))
check("lookup плейлиста", s == 200 and d["kind"] == "playlist" and d["count"] == 4 and d["title"] == "My Set", d)
check("lookup помечает известные", d["known"] == 2, d)
s, d, _ = call("POST", "/api/sc/import", {"url": "https://soundcloud.com/aria-vale/sets/my-set"})
jobs = wait_jobs()
st = state()
pl = [p for p in st["playlists"] if p["name"] == "My Set"]
check("плейлист создан", len(pl) == 1, jobs)
if pl:
    titles = [next(t["title"] for t in st["tracks"] if t["id"] == i) for i in pl[0]["tracks"]]
    check("порядок сохранён, дубли не задвоены (4 трека)", len(titles) == 4 and titles[0] == "Neon Rain" and titles[3] == "Preview Only", titles)
if pl:
    n_pl = len(st["playlists"])
    call("POST", "/api/sc/import", {"url": "https://soundcloud.com/aria-vale/sets/my-set", "playlist_id": pl[0]["id"]})
    wait_jobs()
    st2 = state()
    again = [p for p in st2["playlists"] if p["name"] == "My Set"]
    check("«Обновить из SoundCloud» не создаёт новый плейлист и не дублирует треки",
          len(st2["playlists"]) == n_pl and len(again) == 1 and len(again[0]["tracks"]) == 4 and len(st2["tracks"]) == len(st["tracks"]), again)
check("SNIP-трек добавлен", any(t["title"] == "Preview Only" for t in st["tracks"]))
check("кириллица в названии", any(t["title"] == "Группа крови" and t["artist"] == "Кино" for t in st["tracks"]))
kino = [t for t in st["tracks"] if t["title"] == "Группа крови"][0]
check("текст для кириллицы", kino["lyrics"] == "synced", kino)
s, d, _ = call("GET", "/api/sc/lookup?url=" + urllib.parse.quote("https://soundcloud.com/aria-vale/likes"))
check("лайки пользователя", s == 200 and d["count"] == 1, d)
s, d, _ = call("GET", "/api/sc/lookup?url=" + urllib.parse.quote("https://soundcloud.com/aria-vale"))
check("треки пользователя", s == 200 and d["count"] == 2, d)
s, d, _ = call("GET", "/api/sc/lookup?url=" + urllib.parse.quote("https://soundcloud.com/aria-vale/track-1001"))
check("ссылка на один трек", s == 200 and d["kind"] == "track" and d["count"] == 1, d)

print("== ротация client_id")
ms.CID["valid"] = "fedcba9876543210fedcba9876543210"
s, d, _ = call("GET", "/api/sc/search?q=kino")
check("ключ обновился сам", s == 200 and len(d["results"]) >= 1, d)

print("== запасной yt-dlp")
s, d, _ = call("POST", "/api/sc/add", {"sc_id": "1006", "title": "No Stream Neon", "artist": "Aria Vale",
                                       "url": "https://soundcloud.com/aria-vale/track-1006"})
jobs = wait_jobs()
t6 = [t for t in state()["tracks"] if t["title"] == "No Stream Neon"]
check("трек без потока скачан через yt-dlp", len(t6) == 1, jobs)
ms.CTL["search_fail"] = True
s, d, _ = call("GET", "/api/sc/search?q=anything")
check("поиск упал → yt-dlp ищет", s == 200 and d["results"] and d["results"][0]["title"].startswith("Fallback Hit"), d)
ms.CTL["search_fail"] = False

print("== свои треки")
src = os.path.join(tmp, "fix", "Some Band - Local Song.mp3")
TONE = open(fix["tone"], "rb").read()
with open(src, "wb") as f:
    f.write(tags.build_id3("Local Song", "Some Band", "Demo", open(fix["big"], "rb").read()) + TONE[tags._id3_len(TONE[:10]):])
with open(src, "rb") as f:
    s, d, _ = call("POST", "/api/upload?name=" + urllib.parse.quote("Some Band - Local Song.mp3"), raw=f.read())
check("upload принят", s == 200 and d["track"]["title"] == "Local Song" and d["track"]["artist"] == "Some Band", d)
check("обложка из тегов (нужно ужать)", d["track"]["cover"] == 1)
check("длительность из mp3", abs(d["track"]["duration"] - 6) < 0.5, d["track"]["duration"])
local_id = d["track"]["id"]
s, big, _ = call("GET", "/api/cover/%d?raw=1" % local_id)
check("оригинальная обложка отдаётся", s == 200 and len(big) > 1000)
s, d, _ = call("PUT", "/api/cover/%d?s=1" % local_id, raw=b"\xff\xd8\xff" + b"0" * 200)
s, d, _ = call("PUT", "/api/cover/%d?final=1" % local_id, raw=b"\xff\xd8\xff" + b"1" * 300)
check("ужатие обложек принято → cover=2", [t for t in state()["tracks"] if t["id"] == local_id][0]["cover"] == 2)
s, d, _ = call("POST", "/api/upload?name=virus.exe", raw=b"abc")
check("не-аудио отклонено", s == 415)
wait_jobs()

folder = os.path.join(tmp, "scan")
os.makedirs(os.path.join(folder, "sub"))
ms.make_flac(os.path.join(folder, "one.flac"), 6, "Flac One", "FLAC Artist")
ms.make_m4a(os.path.join(folder, "sub", "two.m4a"), 6, "M4A Two", "AAC Artist")
with open(os.path.join(folder, "Plain Artist - Plain Name.mp3"), "wb") as f:
    f.write(TONE[tags._id3_len(TONE[:10]):])
s, d, _ = call("POST", "/api/scan", {"path": folder})
jobs = wait_jobs()
st = state()
byt = {t["title"]: t for t in st["tracks"]}
check("скан: flac с тегами", "Flac One" in byt and byt["Flac One"]["artist"] == "FLAC Artist" and abs(byt["Flac One"]["duration"] - 6) < 0.2, byt.get("Flac One"))
check("скан: m4a с тегами", "M4A Two" in byt and abs(byt["M4A Two"]["duration"] - 6) < 0.3, byt.get("M4A Two"))
check("скан: имя файла как запасной вариант", "Plain Name" in byt and byt["Plain Name"]["artist"] == "Plain Artist", byt.get("Plain Name"))
n_before = len(st["tracks"])
call("POST", "/api/scan", {"path": folder})
wait_jobs()
check("повторный скан не дублирует", len(state()["tracks"]) == n_before)
flac = byt["Flac One"]
s, body, h = call("GET", "/api/audio/%d" % flac["id"])
check("flac отдаётся с audio/flac", s == 200 and h["Content-Type"] == "audio/flac")

print("== подбор текста: чужой текст не подставляется")
from pulsar import lyrics as ly, db as dbmod  # noqa: E402
r = ly.find("Neon Rain", "Aria Vale", "", 6)
check("свой исполнитель → верная запись", r["kind"] == "synced" and r["match"] == "Aria Vale – Neon Rain" and r["id"] == 1, r)
r = ly.find("Neon Rain", "Totally Else", "", 6)
check("то же название, другой исполнитель → текста нет, а не чужой", r["kind"] == "none", r)
r = ly.find("Neon Rain", "Ария Вейл", "", 6)
check("исполнитель записан другим алфавитом, название и длительность те же → принято", r["kind"] == "synced" and r["id"] == 1, r)
r = ly.find("Neon Rain", "Ария Вейл", "", 40)
check("другой алфавит, но длительность не та → не принимаем", r["kind"] == "none", r)
r = ly.find("Neon Rain", "", "", 6)
check("исполнитель неизвестен, длительность совпала → принято", r["kind"] == "synced" and r["id"] == 1, r)
r = ly.find("Neon Rain", "", "", 90)
check("исполнитель неизвестен и длительность другая → текста нет", r["kind"] == "none", r)
r = ly.find("Neon Rain", "Other Band", "", 200)
check("запись другого исполнителя берётся, если он совпал", r["kind"] == "synced" and r["id"] == 5, r)
r = ly.find("Aria Vale - Neon Rain [Free DL]", "SomeUploader", "", 6)
check("«Артист - Название» в заголовке при чужом загрузчике", r["kind"] == "synced" and r["id"] == 1, r)

print("== speed up / slowed: метки и подгонка таймкодов")
check("clean: «- sped up» без скобок", ly.clean("Neon Rain - sped up") == "Neon Rain", ly.clean("Neon Rain - sped up"))
check("clean: «(slowed + reverb)»", ly.clean("Neon Rain (slowed + reverb)") == "Neon Rain", ly.clean("Neon Rain (slowed + reverb)"))
check("clean: nightcore version", ly.clean("Neon Rain Nightcore Version") == "Neon Rain", ly.clean("Neon Rain Nightcore Version"))
check("clean: «Slow Dancing» не трогаем", ly.clean("Slow Dancing in the Dark") == "Slow Dancing in the Dark")
check("speed_kind", ly.speed_kind("x (Sped Up)") == "up" and ly.speed_kind("x slowed") == "down" and ly.speed_kind("Slow Dancing") is None and ly.speed_kind("nightcore - x") == "up")
check("auto_scale: ускоренная версия", ly.auto_scale("Neon Rain (sped up)", 4.8, 6) == 0.8)
check("auto_scale: замедленная версия", abs(ly.auto_scale("Neon Rain slowed", 7.5, 6) - 1.25) < 1e-6)
check("auto_scale: без метки не трогает", ly.auto_scale("Neon Rain", 4.8, 6) == 1.0)
check("auto_scale: нелепое отношение игнорируется", ly.auto_scale("x sped up", 1.0, 60) == 1.0)
r = ly.find("Neon Rain (sped up)", "Aria Vale", "", 4.8)
check("ускоренная версия находит текст оригинала", r["kind"] == "synced" and r["id"] == 1 and r["duration"] == 6, r)

s_, d, _ = call("POST", "/api/sc/add", {"sc_id": "1001", "title": "Neon Rain"})
wait_jobs()
nr = [t for t in state()["tracks"] if t["title"] == "Neon Rain"][0]
check("после добавления масштаб 1 и запись известна", nr["lyr_scale"] == 1 and nr["lyr_match"] == "Aria Vale – Neon Rain" and abs(nr["lyr_dur"] - 6) < 0.1, nr)
s_, d, _ = call("GET", "/api/lyrics/%d" % nr["id"])
check("ответ с текстом содержит запись и масштаб", d["match"] == "Aria Vale – Neon Rain" and d["scale"] == 1 and d["rec_dur"] > 5, d)
s_, d, _ = call("GET", "/api/lyrics/%d/candidates" % nr["id"])
ids = [c["id"] for c in d["items"]]
check("варианты: свой первым и помечен ok", d["items"] and d["items"][0]["id"] == 1 and d["items"][0]["ok"], d["items"])
check("варианты: запись другого исполнителя есть, но не ok", 5 in ids and not [c for c in d["items"] if c["id"] == 5][0]["ok"], d["items"])
s_, d, _ = call("GET", "/api/lyrics/%d/candidates?q=%s" % (nr["id"], urllib.parse.quote("totally unrelated")))
check("ручной запрос находит произвольную запись", any(c["id"] == 4 for c in d["items"]), d["items"])
s_, d, _ = call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": 5})
s_, d2, _ = call("GET", "/api/lyrics/%d" % nr["id"])
check("выбор варианта подменяет текст и запись", d["kind"] == "synced" and "WRONG" in d2["text"] and d2["match"] == "Other Band – Neon Rain", d2)
s_, d, _ = call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": 999})
check("несуществующий вариант → ошибка", s_ == 400, (s_, d))
call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": 1})
call("PATCH", "/api/tracks/%d" % nr["id"], {"title": "Neon Rain (sped up)", "duration": 4.8})
s_, d, _ = call("POST", "/api/lyrics/%d/find" % nr["id"])
nr = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]
check("у sped up версии таймкоды сжаты автоматически", nr["lyrics"] == "synced" and nr["lyr_scale"] == 0.8, nr)
call("PATCH", "/api/tracks/%d" % nr["id"], {"lyr_scale": 5})
nr = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]
check("масштаб ограничен диапазоном 0.5–2", nr["lyr_scale"] == 2.0, nr["lyr_scale"])
call("PATCH", "/api/tracks/%d" % nr["id"], {"title": "Neon Rain", "duration": 6, "lyr_scale": 1})
s_, d, _ = call("PUT", "/api/lyrics/%d" % nr["id"], {"text": "[00:01.00] a\n[00:02.00] b"})
nr = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]
check("ручная правка текста не сбрасывает масштаб и помечает «вручную»", nr["lyr_match"] == "вручную" and nr["lyr_scale"] == 1, nr)
call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": 1})

print("== текст по ссылке LRCLIB")
P = ly.parse_link
check("ссылка: /api/get/<номер>", P("https://lrclib.net/api/get/123") == {"kind": "id", "id": 123}, P("https://lrclib.net/api/get/123"))
check("ссылка: просто номер и #номер", P("42") == {"kind": "id", "id": 42} and P(" #42 ") == {"kind": "id", "id": 42})
check("ссылка без https:// и с www", P("lrclib.net/api/get/7") == {"kind": "id", "id": 7} and P("www.lrclib.net/api/get/7")["id"] == 7)
check("ссылка: страница записи с номером в конце", P("https://lrclib.net/db/555")["id"] == 555 and P("https://lrclib.net/track/9/")["id"] == 9)
g = P("https://lrclib.net/api/get?track_name=Neon%20Rain&artist_name=Aria+Vale&album_name=Night&duration=6&evil=1")
check("ссылка /api/get: берутся только известные параметры", g["kind"] == "get" and g["params"] == {"track_name": "Neon Rain", "artist_name": "Aria Vale", "album_name": "Night", "duration": "6"}, g)
check("ссылка: /api/search?q=", P("https://lrclib.net/api/search?q=neon%20rain") == {"kind": "search", "params": {"q": "neon rain"}})
check("ссылка: /search/<запрос> и /search?q=", P("https://lrclib.net/search/Neon%20Rain")["params"] == {"q": "Neon Rain"} and P("https://lrclib.net/search?q=x")["params"] == {"q": "x"})
check("ссылка: любой адрес lrclib.net с ?q=", P("https://lrclib.net/?q=abc") == {"kind": "search", "params": {"q": "abc"}})
for bad, why in (("https://evil.example/api/get/1", "чужой сайт"), ("https://lrclib.net.evil.example/api/get/1", "похожий домен"),
                 ("https://evil.example/?u=lrclib.net/api/get/1", "адрес внутри параметра"), ("ftp://lrclib.net/api/get/1", "не http"),
                 ("javascript:alert(1)", "javascript"), ("", "пусто"), ("https://lrclib.net/", "нет номера и запроса"),
                 ("https://lrclib.net/api/get?track_name=x", "нет исполнителя"), ("привет", "обычный текст")):
    try:
        P(bad)
        check("ссылка отклонена: " + why, False, bad)
    except ly.LinkError:
        check("ссылка отклонена: " + why, True)
check("looks_like_link отличает адрес от названия", ly.looks_like_link("https://lrclib.net/x") and ly.looks_like_link("lrclib.net/search/a") and not ly.looks_like_link("Neon Rain") and not ly.looks_like_link("1999"))

mock_before = len(ms.CTL["calls"])
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": "https://evil.example/api/get/5"})
check("чужой сайт → 400, запросов нет", s_ == 400 and "LRCLIB" in d["error"] and len(ms.CTL["calls"]) == mock_before, (s_, d))
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": base + "/api/get/5"})
s2, d2, _ = call("GET", "/api/lyrics/%d" % nr["id"])
check("ссылка на запись применяется сразу", s_ == 200 and d["applied"] and d["kind"] == "synced" and "WRONG" in d2["text"] and d2["match"] == "Other Band – Neon Rain", (d, d2))
nr = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]
check("после загрузки по ссылке запись и длительность сохранены", nr["lyr_match"] == "Other Band – Neon Rain" and abs(nr["lyr_dur"] - 200) < 0.1, nr)
mock_before = len(ms.CTL["calls"])
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": "https://lrclib.net/api/get/1"})
s2, d2, _ = call("GET", "/api/lyrics/%d" % nr["id"])
check("адрес lrclib.net уходит на сервер из настроек", s_ == 200 and d["applied"] and "Rain on the glass" in d2["text"] and ms.CTL["calls"][mock_before:] == ["/api/get/1"], (d, ms.CTL["calls"][mock_before:]))
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": "5"})
check("просто номер записи", s_ == 200 and d["applied"] and d["match"] == "Other Band – Neon Rain", (s_, d))
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": base + "/api/get?track_name=Midnight+Drive&artist_name=Ghost+Signal"})
s2, d2, _ = call("GET", "/api/lyrics/%d" % nr["id"])
check("ссылка /api/get с названием и исполнителем", s_ == 200 and d["applied"] and d["kind"] == "plain" and "Drive all night" in d2["text"] and d2["kind"] == "plain", (d, d2))
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": base + "/api/search?q=neon"})
check("ссылка поиска даёт список и ничего не меняет", s_ == 200 and d["applied"] is False and {1, 5} <= {c["id"] for c in d["items"]}, (s_, d))
s2, d2, _ = call("GET", "/api/lyrics/%d" % nr["id"])
check("список из ссылки не подменил текст", "Drive all night" in d2["text"], d2)
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": base + "/api/get/6"})
check("инструментал → понятная ошибка", s_ == 400 and "инструментал" in d["error"].lower(), (s_, d))
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": base + "/api/get/7"})
check("запись без текста → ошибка", s_ == 400 and "нет текста" in d["error"], (s_, d))
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": base + "/api/get/999"})
check("несуществующая запись → ошибка", s_ == 400 and "нет" in d["error"], (s_, d))
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {"url": base + "/api/search?q=zzzqqq"})
check("поиск без результатов → ошибка", s_ == 400 and "ничего" in d["error"], (s_, d))
s_, d, _ = call("POST", "/api/lyrics/%d/link" % nr["id"], {})
check("пустая ссылка → ошибка", s_ == 400, (s_, d))
s_, d, _ = call("POST", "/api/lyrics/999999/link", {"url": "1"})
check("ссылка для несуществующего трека → 404", s_ == 404, (s_, d))
d2 = call("GET", "/api/lyrics/%d" % nr["id"])[1]
check("после ошибок текст не потерян", "Drive all night" in d2["text"], d2)
call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": 1})

print("== другие сайты: NetEase и lyrics.ovh")
r = ly.find("Ночной город", "Тень", "", 6, more=True)
check("нет в LRCLIB → найдено в NetEase с таймингами", r["kind"] == "synced" and r["id"] == "ne:9001" and "(NetEase)" in r["match"], r)
check("служебные строки NetEase (作词/作曲) убраны", "作" not in r["text"] and "Свет фонарей" in r["text"], r["text"])
check("без more другие сайты не опрашиваются", ly.find("Ночной город", "Тень", "", 6)["kind"] == "none")
r = ly.find("Ночной город", "Совсем другой", "", 6, more=True)
check("чужой исполнитель в NetEase не подставляется", r["kind"] == "none", r)
r = ly.find("Только слова", "Тень", "", 100, more=True)
check("простой текст из lyrics.ovh, служебная строка убрана", r["kind"] == "plain" and r["text"].startswith("первая строка") and "lyrics.ovh" in r["match"], r)
r = ly.find("Neon Rain", "Aria Vale", "", 6, more=True)
check("если в LRCLIB есть текст с таймингами, он и остаётся", r["id"] == 1, r)
r = ly.find("Midnight Drive", "Ghost Signal", "", 6, more=True)
check("в LRCLIB только простой текст, других вариантов нет → остаётся простой", r["kind"] == "plain" and r["id"] == 2, r)
s_, d, _ = call("GET", "/api/lyrics/%d/candidates" % nr["id"])
check("в списке вариантов есть записи NetEase с пометкой источника", any(c["source"] == "NetEase" and c["id"] == "ne:9003" for c in d["items"]), d["items"])
ne = {c["id"]: c["synced"] for c in d["items"] if c["source"] == "NetEase"}
check("записей NetEase без текста в списке нет (только авторы, инструментал, пусто)", not {"ne:9004", "ne:9005", "ne:9006"} & set(ne), ne)
check("у записей NetEase видно, есть ли тайминги", ne.get("ne:9003") is True and ne.get("ne:9007") is False, ne)
check("если NetEase не ответил, вариант остаётся без пометки", "ne:9008" in ne and ne["ne:9008"] is None, ne)
s_, d, _ = call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": "ne:9008"})
check("NetEase не ответил → об этом и сказано, а не «нет текста»", s_ == 502 and "NetEase" in d["error"], (s_, d))
s_, d, _ = call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": "ne:9005"})
check("фраза «инструментальная музыка» не сохраняется как текст", s_ == 400, (s_, d))
s_, d, _ = call("GET", "/api/lyrics/%d/candidates?q=%s" % (nr["id"], urllib.parse.quote("neon rain")))
check("ручной поиск тоже без пустых записей", any(c["id"] == "ne:9003" for c in d["items"]) and not any(c["id"] == "ne:9004" for c in d["items"]), d["items"])
s_, d, _ = call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": "ne:9003", "artist": "Aria Vale", "title": "Neon Rain", "duration": 6})
s2, d2, _ = call("GET", "/api/lyrics/%d" % nr["id"])
check("выбор варианта NetEase подставляет его текст", s_ == 200 and d["kind"] == "synced" and "NE line one" in d2["text"] and d2["match"] == "Aria Vale – Neon Rain (NetEase)", (s_, d, d2))
s_, d, _ = call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": "ne:abc"})
check("неверный номер NetEase → ошибка", s_ == 400, (s_, d))
s_, d, _ = call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": "ne:12345"})
check("номер NetEase без текста → ошибка", s_ == 400, (s_, d))
call("POST", "/api/lyrics/%d/use" % nr["id"], {"id": 1})

print("== скорость и реверберация: только у выбранных треков")
others = [t for t in state()["tracks"] if t["id"] != nr["id"]]
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 1.25, "pitch": True, "reverb": 0}})
st = state()
me = [t for t in st["tracks"] if t["id"] == nr["id"]][0]
check("fx сохранён у выбранного трека", me["fx"] == {"rate": 1.25, "pitch": True, "reverb": 0.0}, me["fx"])
check("у остальных треков fx пустой", all(t["fx"] is None for t in st["tracks"] if t["id"] != nr["id"]), [t["fx"] for t in st["tracks"]])
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 0.8, "pitch": False, "reverb": 0.4}})
me = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]
check("slowed + reverb, тон не меняется", me["fx"] == {"rate": 0.8, "pitch": False, "reverb": 0.4}, me["fx"])
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 9, "reverb": 5}})
me = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]
check("значения ограничены (скорость ≤ 2, реверберация ≤ 1)", me["fx"]["rate"] == 2.0 and me["fx"]["reverb"] == 1.0, me["fx"])
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 1, "reverb": 0}})
me = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]
check("обычная скорость = fx снят", me["fx"] is None, me["fx"])
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": "быстро"}})
me = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]
check("мусорное значение не ломает трек", me["fx"] is None)
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 1.1}})
check("fx переживает перезагрузку состояния", [t for t in state()["tracks"] if t["id"] == nr["id"]][0]["fx"]["rate"] == 1.1)
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": None})

print("== свой эквалайзер у трека")
EQ = {"on": True, "gains": [6, 5, 3, 0, -1, -1, 0, 2, 4, 5], "pre": -2, "preset": "rock"}
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 1, "pitch": True, "reverb": 0, "eq": EQ}})
st = {t["id"]: t for t in state()["tracks"]}
check("эквалайзер сохраняется у трека даже без скорости", st[nr["id"]]["fx"] and st[nr["id"]]["fx"]["eq"]["gains"] == [6.0, 5.0, 3.0, 0.0, -1.0, -1.0, 0.0, 2.0, 4.0, 5.0] and st[nr["id"]]["fx"]["eq"]["preset"] == "rock", st[nr["id"]]["fx"])
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 1, "reverb": 0, "eq": dict(EQ, bass=99)}})
f = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]["fx"]
check("бас-буст трека сохраняется и ограничен 30 дБ", f["eq"]["bass"] == 30.0, f)
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 1, "pitch": True, "reverb": 0, "eq": EQ}})
check("у других треков эквалайзера нет", all(t["fx"] is None for i, t in st.items() if i != nr["id"]))
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 1.25, "pitch": True, "reverb": 0, "eq": dict(EQ, gains=[99] * 10, pre="x")}})
f = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]["fx"]
check("неверные значения отбрасываются или ограничиваются", f["rate"] == 1.25 and "eq" not in f, f)
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": {"rate": 1, "reverb": 0, "eq": dict(EQ, gains=[99] * 10)}})
f = [t for t in state()["tracks"] if t["id"] == nr["id"]][0]["fx"]
check("полосы ограничены ±12 дБ", f["eq"]["gains"] == [12.0] * 10, f)
call("PATCH", "/api/tracks/%d" % nr["id"], {"fx": None})

print("== миграция старой базы")
import sqlite3  # noqa: E402
old = os.path.join(tmp, "old.db")
c = sqlite3.connect(old)
c.execute("CREATE TABLE tracks(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, artist TEXT NOT NULL DEFAULT '', album TEXT NOT NULL DEFAULT '', duration REAL NOT NULL DEFAULT 0, file TEXT NOT NULL, cover INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'local', sc_id TEXT, sc_url TEXT, added INTEGER NOT NULL DEFAULT 0, plays INTEGER NOT NULL DEFAULT 0, fav INTEGER NOT NULL DEFAULT 0, lyrics TEXT NOT NULL DEFAULT '', lyr_off REAL NOT NULL DEFAULT 0)")
c.execute("INSERT INTO tracks(title,file) VALUES('Старый трек','a.mp3')")
c.commit(); c.close()
odb = dbmod.DB(old)
row = odb.public_tracks()[0]
check("столбцы добавлены, данные целы", row["title"] == "Старый трек" and row["lyr_scale"] == 1 and row["fx"] is None and row["lyr_match"] == "", row)
odb2 = dbmod.DB(old)
check("повторное открытие не падает", len(odb2.public_tracks()) == 1)

print("== тексты и правки")
s, d, _ = call("PUT", "/api/lyrics/%d" % flac["id"], {"text": "[00:01.00] one\n[00:02.00] two"})
check("свой LRC → synced", d["kind"] == "synced")
s, d, _ = call("PUT", "/api/lyrics/%d" % flac["id"], {"text": "просто\nтекст"})
check("обычный текст → plain", d["kind"] == "plain")
s, d, _ = call("POST", "/api/lyrics/%d/find" % byt["Plain Name"]["id"])
check("для неизвестного трека текста нет", d["kind"] == "none")
s, d, _ = call("POST", "/api/lyrics/find-missing", {"retry": False})
wait_jobs()
s, d, _ = call("PATCH", "/api/tracks/%d" % flac["id"], {"title": "Renamed", "fav": True, "lyr_off": 1.5, "duration": 7.25})
t = [x for x in state()["tracks"] if x["id"] == flac["id"]][0]
check("PATCH трека", t["title"] == "Renamed" and t["fav"] == 1 and t["lyr_off"] == 1.5 and t["duration"] == 7.25, t)

print("== плейлисты")
s, d, _ = call("POST", "/api/playlists", {"name": "Мой", "ids": [flac["id"], local_id]})
pid = d["id"]
call("POST", "/api/playlists/%d/add" % pid, {"ids": [kino["id"]]})
call("POST", "/api/playlists/%d/order" % pid, {"ids": [kino["id"], local_id, flac["id"]]})
p = [x for x in state()["playlists"] if x["id"] == pid][0]
check("плейлист и порядок", p["tracks"] == [kino["id"], local_id, flac["id"]], p)
call("POST", "/api/playlists/%d/remove" % pid, {"ids": [local_id]})
p = [x for x in state()["playlists"] if x["id"] == pid][0]
check("удаление из плейлиста", p["tracks"] == [kino["id"], flac["id"]])
call("PATCH", "/api/playlists/%d" % pid, {"name": "Новое имя"})
check("переименование", [x for x in state()["playlists"] if x["id"] == pid][0]["name"] == "Новое имя")

print("== удаление")
files_before = len(os.listdir(config.MUSIC))
tid = byt["Plain Name"]["id"]
s, d, _ = call("DELETE", "/api/tracks/%d" % tid + "?files=0")
check("внешний файл остаётся на диске", os.path.exists(os.path.join(folder, "Plain Artist - Plain Name.mp3")))
s, d, _ = call("DELETE", "/api/tracks/%d" % local_id)
check("файл из папки программы удалён", len(os.listdir(config.MUSIC)) == files_before - 1)
check("обложка удалена", not os.path.exists(os.path.join(config.COVERS, "%d.jpg" % local_id)))

print("== новая музыка без скачивания")
lib_sc = {t.get("sc_id") for t in state()["tracks"] if t.get("sc_id")}
check("sc_id трека виден интерфейсу", "1001" in lib_sc, lib_sc)
s, d, _ = call("GET", "/api/wave?n=10")
ids = [x["sc_id"] for x in d["tracks"]]
check("волна: только треки не из библиотеки", s == 200 and ids and not (set(ids) & lib_sc), (s, ids))
check("волна: без превью-фрагментов и треков без потока", "2006" not in ids and "1006" not in ids, ids)
per = {}
for x in d["tracks"]:
    per[x["artist"]] = per.get(x["artist"], 0) + 1
check("волна: не больше двух треков одного автора", max(per.values()) <= 2, per)
check("волна: у трека есть причина", all(x["reason"] for x in d["tracks"]), d["tracks"][:1])
s, d2, _ = call("POST", "/api/wave/heard", {"sc_id": "2001", "artist": "Lumen Drift"})
s, d3, _ = call("POST", "/api/wave/heard", {"sc_id": "2004", "artist": "Okra Tide", "dislike": True})
ids2 = set()
for _ in range(4):
    ids2 |= {x["sc_id"] for x in call("GET", "/api/wave?n=10")[1]["tracks"]}
check("волна: прослушанное и автор с «не нравится» больше не попадаются", "2001" not in ids2 and not ({"2003", "2004", "2005"} & ids2), ids2)
check("волна: остальное на месте", {"2002", "2007"} <= ids2, ids2)

t0 = time.time()
s, body, hd = call("GET", "/api/sc/stream/2007")
check("прослушивание: поток mp3 без скачивания в библиотеку", s == 200 and len(body) > 1000 and hd.get("Content-Type") == "audio/mpeg", (s, len(body)))
check("прослушивание: сразу известен полный размер (длительность и перемотка)", hd.get("Content-Length") == str(len(body)) and hd.get("Accept-Ranges") == "bytes", dict(hd))
check("прослушивание: файл в кэше, в библиотеке трека нет", os.path.exists(os.path.join(config.PREVIEW, "2007.mp3.done")) and "2007" not in {t.get("sc_id") for t in state()["tracks"]})
s, body2, hd2 = call("GET", "/api/sc/stream/2007", headers={"Range": "bytes=100-"})
check("прослушивание: готовый файл перематывается (Range)", s == 206 and body2 == body[100:], (s, len(body2)))
s, body3, hd3 = call("GET", "/api/sc/stream/2003", headers={"Range": "bytes=500-"})
check("прослушивание HLS: перемотка в ещё не открытый трек", s == 206 and hd3.get("Content-Range", "").startswith("bytes 500-"), (s, dict(hd3)))
s, body3, _ = call("GET", "/api/sc/stream/2003")
check("прослушивание: трек только с HLS тоже играет", s == 200 and len(body3) > 1000, (s, len(body3)))
s, e, _ = call("GET", "/api/sc/stream/1005")
check("прослушивание: закрытый трек — понятная ошибка", s == 502 and e.get("error"), (s, e))
ms.CTL["slow"] = True
t0 = time.time()
s, part, hd = call("GET", "/api/sc/stream/2005", headers={"Range": "bytes=0-1023"})
first = time.time() - t0
check("недокачанный трек: первый кусок сразу, с полным размером", s == 206 and len(part) == 1024 and hd.get("Content-Range", "").endswith("/%d" % os.path.getsize(fix["tone"])) and first < 2.0, (s, dict(hd), first))
s, tail, hd = call("GET", "/api/sc/stream/2005", headers={"Range": "bytes=40000-"})
check("недокачанный трек: перемотка дальше докачанного ждёт и отдаёт нужный кусок", s == 206 and tail == open(fix["tone"], "rb").read()[40000:], (s, len(tail)))
ms.CTL["slow"] = False
calls_before = len(ms.CTL["calls"])
s, d, _ = call("POST", "/api/sc/add", {"sc_id": "2007", "title": "Night Ferry", "artist": "Mira Kell"})
jobs = wait_jobs()
j = [x for x in jobs if x["id"] == d["job"]][0]
cdn = [c for c in ms.CTL["calls"][calls_before:] if c.startswith("/cdn/2007")]
check("скачать после прослушивания: файл берётся из кэша", j["state"] == "done" and not cdn, (j, cdn))
t = [x for x in state()["tracks"] if x.get("sc_id") == "2007"]
check("скачанный трек в библиотеке, с тегами", t and t[0]["artist"] == "Mira Kell", t)
if t:
    s, a, _ = call("GET", "/api/audio/%d" % t[0]["id"])
    check("в файле звук из кэша и ID3", a[:3] == b"ID3" and a.endswith(body[-500:]))

print("== поиск исполнителей")
s, d, _ = call("GET", "/api/sc/users?q=lumen")
check("поиск исполнителей", s == 200 and [u["name"] for u in d["results"]] == ["Lumen Drift"] and d["results"][0]["avatar"].endswith("-t200x200.jpg"), d)
s, d, _ = call("GET", "/api/sc/user/778")
check("страница исполнителя: популярные треки", s == 200 and d["user"]["name"] == "Lumen Drift" and [x["sc_id"] for x in d["tracks"]] == ["2001", "2002", "2006"], d)
check("страница исполнителя: фрагменты помечены", [x["snip"] for x in d["tracks"]] == [False, False, True])
s, d, _ = call("GET", "/api/sc/user/777")
check("исполнитель: что уже в библиотеке, отмечено", any(x["lib"] for x in d["tracks"]), d["tracks"])

print("== текст для трека без скачивания")
s, d, _ = call("GET", "/api/lyrics/lookup?title=Neon%20Rain&artist=Aria%20Vale&duration=6")
check("текст находится по названию и исполнителю", s == 200 and d["kind"] == "synced" and "Rain on the glass" in d["text"], d)
s, d, _ = call("GET", "/api/lyrics/lookup?title=Totally%20Nothing&artist=Nobody&duration=6")
check("нет текста — так и сказано", s == 200 and d["kind"] == "none", d)

print("== клипы")
neon = [x for x in state()["tracks"] if x.get("sc_id") == "1001"][0]
s, d, _ = call("GET", "/api/clip/%d/info" % neon["id"])
check("клипа ещё нет", d["state"] == "missing" and d["ytdlp"], d)
s, d, _ = call("POST", "/api/clip/%d/find" % neon["id"], {"quality": "360"})
jj = [x for x in wait_jobs() if x["kind"] == "clip"]
check("задача поиска клипа", s == 200 and jj and jj[-1]["state"] == "done", (s, d, jj))
s, d, _ = call("GET", "/api/clip/%d/info" % neon["id"])
check("клип найден и скачан", d["state"] == "ready" and d["ext"] == "webm" and d["index"] == 1, d)
s, v, hd = call("GET", "/api/clip/%d" % neon["id"], headers={"Range": "bytes=0-99"})
check("клип отдаётся с перемоткой", s == 206 and len(v) == 100 and hd.get("Content-Type") == "video/webm", (s, len(v)))
call("POST", "/api/clip/%d/find" % neon["id"], {"next": True})
wait_jobs()
s, d, _ = call("GET", "/api/clip/%d/info" % neon["id"])
check("«другой клип» берёт следующий результат", d["state"] == "ready" and d["index"] == 2 and "Clip 2" in d["title"], d)
call("DELETE", "/api/clip/%d" % neon["id"])
s, d, _ = call("GET", "/api/clip/%d/info" % neon["id"])
check("убрать клип: больше не ищется сам", d["state"] == "none", d)
call("DELETE", "/api/clip/%d?forget=1" % neon["id"])
check("забыть: можно искать снова", call("GET", "/api/clip/%d/info" % neon["id"])[1]["state"] == "missing")

print("== галерея обоев")
gif = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x00\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
png = open(fix["cover"], "rb").read()
s, d1, _ = call("PUT", "/api/wallpapers", raw=png)
s2, d2, _ = call("PUT", "/api/wallpapers", raw=gif)
s3, d3, _ = call("PUT", "/api/wallpapers", raw=png)
check("обои сохраняются в галерею, вид определяется по файлу", s == s2 == s3 == 200 and d1["kind"] == "photo" and d2["kind"] == "gif" and d1["id"] != d3["id"], (d1, d2, d3))
items = call("GET", "/api/wallpapers")[1]["items"]
check("в галерее все загруженные, новые первыми", [x["id"] for x in items] == [d3["id"], d2["id"], d1["id"]], items)
s, body, hd = call("GET", "/api/wallpapers/" + d2["id"])
check("обои отдаются и кэшируются", body == gif and "immutable" in hd.get("Cache-Control", ""))
s, e, _ = call("PUT", "/api/wallpapers", raw=b"not an image at all")
check("не картинка — понятная ошибка", s == 400 and "картинка" in e["error"], e)
check("чужой путь не проходит", call("GET", "/api/wallpapers/..%2Fsettings")[0] == 404 and call("GET", "/api/wallpapers/photo-zz")[0] == 404)
check("миниатюры ещё нет", call("GET", "/api/wallpapers/%s/thumb" % d2["id"])[0] == 404)
s, _, _ = call("PUT", "/api/wallpapers/%s/thumb" % d2["id"], raw=png)
check("миниатюра сохраняется и отдаётся", s == 200 and call("GET", "/api/wallpapers/%s/thumb" % d2["id"])[1] == png and [x["thumb"] for x in call("GET", "/api/wallpapers")[1]["items"] if x["id"] == d2["id"]] == [True])
check("миниатюра только JPEG", call("PUT", "/api/wallpapers/%s/thumb" % d2["id"], raw=gif)[0] == 400)
call("DELETE", "/api/wallpapers/" + d1["id"])
check("удаление из галереи", [x["id"] for x in call("GET", "/api/wallpapers")[1]["items"]] == [d3["id"], d2["id"]])
for name in ("background-gif.gif", "background.png"):
    with open(os.path.join(config.DATA, name), "wb") as f:
        f.write(gif if name.endswith("gif") else png)
app.migrate_backgrounds()
ids = {x["id"] for x in call("GET", "/api/wallpapers")[1]["items"]}
check("фон прежних версий переезжает в галерею", {"gif-legacy", "photo-legacy"} <= ids, ids)

print("== настройки и система")
call("POST", "/api/settings", {"theme": "mint", "accent": "#3ef0c0"})
check("настройки сохраняются", state()["settings"].get("theme") == "mint")
s, d, _ = call("GET", "/api/status")
check("status: память процесса считается", d["rss_mb"] > 5, d)
print("   RSS сервера: %.1f МБ, потоков: %d, yt-dlp: %s" % (d["rss_mb"], d["threads"], d["ytdlp"]))
leftovers = [f for f in os.listdir(config.MUSIC) if f.endswith(".part")]
check("нет хвостов .part", not leftovers, leftovers)

print()
if fails:
    print("ПРОВАЛЕНО: %d" % len(fails))
    for f in fails:
        print("  -", f)
    sys.exit(1)
print("ВСЁ ОК")
