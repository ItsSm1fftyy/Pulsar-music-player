"""Файлы, где за mp3-тегом спрятан AAC (так их сохраняли старые версии, когда SoundCloud не давал mp3):
сервер их находит и чинит, плеер после ошибки сам восстанавливается и играет."""
import json, os, sys, tempfile, threading, time, urllib.request
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "tests"))
tmp = tempfile.mkdtemp(prefix="pulsar-fmt-")
import mock_services as ms
fix = ms.make_fixtures(os.path.join(tmp, "fix"))
base, _ = ms.start()
os.environ.update(PULSAR_DATA=os.path.join(tmp, "data"), PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base, PULSAR_OVH=base,
                  PULSAR_YTDLP='"%s" "%s"' % (sys.executable, os.path.join(ROOT, "tests", "fake_ytdlp.py")), FAKE_TONE=fix["tone"], FAKE_CLIP=fix["clip"])
from pulsar import app, config, tags, discover
FAILS = []
def ok(name, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else "  " + str(extra)[:300]))
    if not cond: FAILS.append(name)

AAC = os.path.join(tmp, "a.m4a")
ms.make_aac(AAC)
DISGUISED = tags.build_id3("Tonight Tonight (Slowed)", "Тест", "", None) + open(AAC, "rb").read()

srv = app.create_server(0); URL = "http://127.0.0.1:%d" % srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
def call(m, p, b=None, raw=None, ctype="application/json"):
    data = raw if raw is not None else (json.dumps(b).encode() if b is not None else None)
    hd = {"X-Pulsar": "1"}
    if data is not None: hd["Content-Type"] = ctype
    with urllib.request.urlopen(urllib.request.Request(URL + p, data=data, method=m, headers=hd), timeout=30) as r:
        body = r.read(); return json.loads(body.decode() or "null") if "json" in r.headers.get("Content-Type", "") else (r.headers, body)
def upload(name):
    return call("POST", "/api/upload?name=" + urllib.parse.quote(name), raw=DISGUISED, ctype="application/octet-stream")["track"]
import urllib.parse

print("Распознавание формата")
_p = os.path.join(tmp, "d.mp3")
open(_p, "wb").write(DISGUISED)
r = tags.foreign_behind_id3(_p)
ok("AAC за mp3-тегом распознан", r and r[1] == "m4a", r)

print("Починка по запросу плеера")
t1 = upload("tonight.mp3")
c = call("GET", "/api/audio/%d/check" % t1["id"])
ok("сервер сообщил, что исправил файл", c.get("fixed") is True, c)
hdr, body = call("GET", "/api/audio/%d" % t1["id"])
ok("теперь файл отдаётся как AAC без лишнего тега", hdr["Content-Type"] == "audio/mp4" and body[4:8] == b"ftyp", (hdr["Content-Type"], body[:12]))
ok("старого .mp3 больше нет", not any(f.startswith("tonight") and f.endswith(".mp3") for f in os.listdir(config.MUSIC)), os.listdir(config.MUSIC))
c2 = call("GET", "/api/audio/%d/check" % t1["id"])
ok("повторная проверка: файл в порядке", c2.get("fixed") is False and c2.get("real") == "m4a", c2)

print("Починка при запуске")
t2 = upload("second.mp3")
fixed = app.APP.lib.repair_formats()
ok("при запуске находятся и чинятся все такие файлы", t2["id"] in fixed, fixed)
ok("длительность перечитана из настоящего формата", abs(app.APP.db.track(t2["id"])["duration"] - 8) < 0.1, app.APP.db.track(t2["id"])["duration"])

print("Длительность нарезанных файлов")
for how in ("sample", "tfhd", "trex"):
    _c = os.path.join(tmp, "cut-%s.m4a" % how)
    open(_c, "wb").write(ms.fragmented_m4a(135.1, 14, how))
    d = tags.read_tags(_c)["duration"]
    ok("длина сложена из всех кусков (%s)" % how, abs(d - 135.1) < 0.03, d)
_whole = open(_c, "rb").read()
open(_c, "wb").write(_whole[:len(_whole) // 2 + 5])
d = tags.read_tags(_c)["duration"]
ok("обрезанный файл не роняет чтение", 50 < d < 80, d)
open(_c, "wb").write(_whole)
t4 = call("POST", "/api/upload?name=cut.m4a", raw=_whole, ctype="application/octet-stream")["track"]
ok("свой нарезанный файл добавлен с полной длиной", abs(t4["duration"] - 135.1) < 0.03, t4["duration"])
db = app.APP.db
for _ in range(100):  # починка при запуске идёт в фоне
    if db.data_version() >= 1: break
    time.sleep(0.05)
ok("новая библиотека отмечена как проверенная", db.data_version() >= 1)
good = db.track(t2["id"])["duration"]
db.update_track(t4["id"], duration=20.0156, title="Старая запись")
db.add_history(ts=1, tid=t4["id"], title="Старая запись", secs=15, dur=20.0156)
db.add_history(ts=2, tid=t2["id"], title="second", secs=15, dur=good)
ok("исправленная библиотека второй раз не перечитывается", app.APP.lib.repair_durations() == [] and db.track(t4["id"])["duration"] == 20.0156)
db.set_data_version(0)
rev = db.rev
ok("неполная длительность старой записи исправлена", app.APP.lib.repair_durations() == [t4["id"]] and abs(db.track(t4["id"])["duration"] - 135.1) < 0.03, db.track(t4["id"]))
ok("верные записи не тронуты", db.track(t2["id"])["duration"] == good, db.track(t2["id"])["duration"])
ok("открытый плеер узнает об исправлении", db.rev > rev)
h = {r["ts"]: r["dur"] for r in db.q("SELECT ts, dur FROM history WHERE ts IN (1,2)")}
ok("в истории прослушиваний длина тоже исправлена", abs(h[1] - 135.1) < 0.03 and h[2] == good, h)

print("Кэш прослушанного не в mp3")
sid = "1001"
pv = discover.PREVIEWS.path(sid)
os.makedirs(os.path.dirname(pv), exist_ok=True)
open(pv, "wb").write(open(AAC, "rb").read())
open(pv + ".done", "w").write("m4a")
hdr, body = call("GET", "/api/sc/stream/" + sid)
ok("поток из кэша отдаётся с настоящим типом", hdr["Content-Type"] == "audio/mp4", hdr["Content-Type"])
call("POST", "/api/sc/add", {"sc_id": sid, "title": "Из кэша"})
for _ in range(200):
    if call("GET", "/api/jobs")["active"] == 0: break
    time.sleep(0.1)
st = call("GET", "/api/state")
tr = [x for x in st["tracks"] if x.get("sc_id") == sid]
row = app.APP.db.track(tr[0]["id"]) if tr else None
path = app.APP.lib.audio_path(row) if row else ""
ok("трек из кэша сохранён как .m4a и без mp3-тега", path.endswith(".m4a") and open(path, "rb").read(8)[4:8] == b"ftyp", path)

print("Скачать заново")
os.remove(path)
c3 = call("GET", "/api/audio/%d/check" % row["id"])
ok("пропавший файл: сервер так и говорит и знает, что он из SoundCloud", c3 == {"exists": False, "sc": True}, c3)
call("POST", "/api/tracks/%d/redownload" % row["id"])
for _ in range(300):
    if call("GET", "/api/jobs")["active"] == 0: break
    time.sleep(0.1)
row2 = app.APP.db.track(row["id"])
ok("файл скачан заново в ту же запись", os.path.isfile(app.APP.lib.audio_path(row2)), row2["file"])

print("Плеер сам восстанавливается")
t3 = upload("third.mp3")
try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print("  пропущено: нет playwright")
    print("ФОРМАТЫ ОК (без проверки в браузере)" if not FAILS else "ПРОБЛЕМЫ: %s" % FAILS)
    sys.exit(1 if FAILS else 0)
with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"]); pg = br.new_page(); pg.goto(URL); pg.wait_for_timeout(1500)
    pg.evaluate("(id) => import('/static/js/player.js').then(m => m.play(id, [id]))", t3["id"])
    pg.wait_for_timeout(3500)
    s = pg.evaluate("import('/static/js/player.js').then(m => ({ t: m.audio.currentTime, paused: m.audio.paused, err: m.audio.error && m.audio.error.code }))")
    toasts = pg.evaluate("[...document.querySelectorAll('#toasts .toast')].map(e => e.className + ': ' + e.textContent)")
    ok("испорченный трек заиграл без вмешательства", s["t"] > 0.5 and not s["paused"] and not s["err"], (s, toasts))
    ok("вместо «не удалось воспроизвести» — «исправлено»", any("исправлено" in x for x in toasts) and not any("err" in x.split(":")[0] for x in toasts), toasts)
    log = open(os.path.join(config.DATA, "playback-errors.log"), encoding="utf-8").read()
    ok("ошибка записана в журнал с объяснением браузера", "DEMUXER" in log or "\t4\t" in log, log[-300:])
    # трек, которого нет на диске: сообщение с причиной и кнопкой
    os.remove(app.APP.lib.audio_path(app.APP.db.track(t3["id"])))
    pg.evaluate("(id) => import('/static/js/player.js').then(m => m.play(id, [id]))", t3["id"])
    pg.wait_for_timeout(2500)
    toasts = pg.evaluate("[...document.querySelectorAll('#toasts .toast')].map(e => e.textContent)")
    ok("пропавший файл: понятная причина", any("нет на диске" in x for x in toasts), toasts)
    br.close()
print("ФОРМАТЫ ОК" if not FAILS else "ПРОБЛЕМЫ: %s" % FAILS)
sys.exit(1 if FAILS else 0)
