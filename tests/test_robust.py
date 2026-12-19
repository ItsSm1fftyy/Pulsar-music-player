"""Обрывы связи, параллельные загрузки и странные данные: python tests/test_robust.py"""
import http.client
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
tmp = tempfile.mkdtemp(prefix="velvet-robust-")
import mock_services as ms  # noqa: E402

fix = ms.make_fixtures(os.path.join(tmp, "fix"))
base, _mock = ms.start()
os.environ.update(PULSAR_DATA=os.path.join(tmp, "data"), PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base,
                  PULSAR_OVH=base, PULSAR_YTDLP=os.path.join(tmp, "nothing"))
from pulsar import app, config, core, jobs, sc, tags, ytdlp  # noqa: E402

ytdlp.available = lambda: False  # запасной загрузчик выключен: проверяем собственный
srv = app.create_server(0)
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
fails = []


def ok(name, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else "  " + str(extra)[:300]))
    if not cond:
        fails.append(name)


def call(method, path, body=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (PORT, path), data=data, method=method, headers={"X-Pulsar": "1"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read())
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


def tracks():
    return call("GET", "/api/state")[1]["tracks"]


call("POST", "/api/settings", {"auto_lyrics": False, "concurrency": 2})

print("Очередь загрузок")
gate, seen, lock = threading.Event(), [], threading.Lock()


def work(_job):
    with lock:
        seen.append(1)
    gate.wait(5)


limit = [2]
q = jobs.Jobs(lambda: limit[0])


def running(n, t=1.5):
    end = time.time() + t
    while time.time() < end and len(seen) < n:
        time.sleep(0.01)
    time.sleep(0.1)
    return len(seen)


q.add("t", "a", work)
running(1)
q.add("t", "b", work)
ok("вторая загрузка стартует, не дожидаясь первой", running(2) == 2, seen)
q.add("t", "c", work)
ok("больше разрешённого не запускается", running(3, 0.3) == 2, seen)
limit[0] = 3
q.retune()
ok("после увеличения лимита ждущая задача стартует сразу", running(3) == 3, seen)
gate.set()
end = time.time() + 3
while q.active() and time.time() < end:
    time.sleep(0.01)
ok("все задачи завершены", q.active() == 0 and all(j["state"] == "done" for j in q.views()))
gate.clear()
seen.clear()
for _ in range(6):
    q.add("t", "d", work)
ok("пачка задач занимает все потоки", running(3) == 3, seen)
gate.set()
end = time.time() + 8
while q.nworkers and time.time() < end:
    time.sleep(0.05)
ok("в простое потоков нет", q.nworkers == 0 and q.idle == 0, (q.nworkers, q.idle))

print("Обрыв связи")
whole = os.path.getsize(fix["tone"])
ms.CTL["cut"] = 1
call("POST", "/api/sc/add", {"sc_id": "1001", "title": "Neon Rain", "artist": "Aria Vale", "url": "https://soundcloud.com/aria-vale/track-1001"})
js = wait()
ok("обрезанный файл не попадает в библиотеку", not tracks() and js[-1]["state"] == "error", (js[-1], len(tracks())))
ok("в папке не осталось обрывков", not os.listdir(config.MUSIC), os.listdir(config.MUSIC))
call("POST", "/api/sc/add", {"sc_id": "1003", "title": "Группа крови", "artist": "Кино"})
ms.CTL["cut"] = 1
js = wait()
ok("после обрыва берётся запасной поток", js[-1]["state"] == "done" or ms.CTL["cut"] == 1, js[-1])
ms.CTL["cut"] = 1
try:
    body = urllib.request.urlopen("http://127.0.0.1:%d/api/sc/stream/2004" % PORT, timeout=10).read()
except (urllib.error.HTTPError, http.client.IncompleteRead) as e:
    body = e
ok("оборванное прослушивание не считается готовым", not isinstance(body, bytes) or len(body) < whole, type(body))
for _ in range(100):
    if not os.path.exists(os.path.join(config.PREVIEW, "2004.mp3.done")) and "2004" in app.discover.PREVIEWS.active:
        break
    time.sleep(0.02)
ms.CTL["cut"] = 0
body = urllib.request.urlopen("http://127.0.0.1:%d/api/sc/stream/2004" % PORT, timeout=10).read()
ok("второй раз трек грузится заново и целиком", len(body) == whole, (len(body), whole))
ms.CTL["no_art"] = True
call("POST", "/api/sc/add", {"sc_id": "1001", "title": "Neon Rain", "artist": "Aria Vale", "cover": base + "/art/1001-large.jpg"})
js = wait()
ms.CTL["no_art"] = False
t = [x for x in tracks() if x["sc_id"] == "1001"]
ok("без обложки трек всё равно скачивается", len(t) == 1 and t[0]["cover"] == 0, js[-1])


def broken():
    raise http.client.IncompleteRead(b"")


sc.time = type("T", (), {"sleep": staticmethod(lambda s: None), "time": staticmethod(time.time)})
try:
    sc._retry(broken)
    err = None
except Exception as e:  # noqa: BLE001
    err = e
sc.time = time
ok("IncompleteRead превращается в понятную ошибку", isinstance(err, sc.SCError), repr(err))

print("Ссылки")
ok("мобильная ссылка", sc.follow_short("https://m.soundcloud.com/a/b?x=1") == "https://soundcloud.com/a/b?x=1")
ok("обычная ссылка не меняется", sc.follow_short("https://soundcloud.com/m.soundcloud.com") == "https://soundcloud.com/m.soundcloud.com")

print("Файлы")
n = len(tracks())
call("POST", "/api/scan", {"path": config.DATA})
wait()
ok("скан папки плеера не создаёт копий", len(tracks()) == n, (n, len(tracks())))
tone = open(fix["tone"], "rb").read()
res = []
ths = [threading.Thread(target=lambda: res.append(call("POST", "/api/upload?name=" + urllib.parse.quote("одно имя.mp3"), raw=tone))) for _ in range(6)]
[x.start() for x in ths]
[x.join() for x in ths]
ok("шесть файлов с одним именем загружены параллельно", all(s == 200 for s, _ in res) and len({d["track"]["id"] for _, d in res}) == 6, res)
d = os.path.join(config.DATA, "wallpapers")
os.makedirs(d, exist_ok=True)
for name in ("photo-zzzzzzzz.jpg", "photo-legacy.png", "gif-1.gif"):
    open(os.path.join(d, name), "wb").write(b"x")
s, r = call("GET", "/api/wallpapers")
ok("файл обоев с любым именем не ломает галерею", s == 200 and len(r["items"]) == 3, r)

s, r = call("POST", "/api/upload?name=virus.exe", raw=b"0" * 3_000_000)
ok("ненужный файл: понятный ответ, а не обрыв связи", s == 415 and "exe" in r["error"], (s, r))

print("Странные запросы")
c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=5)
c.putrequest("POST", "/api/settings")
c.putheader("X-Pulsar", "1")
c.putheader("Content-Length", "abc")
c.endheaders()
ok("Content-Length не число", c.getresponse().status in (200, 400))
s, r = call("POST", "/api/history", {"secs": 10, "ts": 1e999, "title": "x"})
ok("бесконечная дата", s == 400, (s, r))
s, r = call("POST", "/api/playlists", {"name": "п", "ids": [t[0]["id"], 99999]})
pl = [p for p in call("GET", "/api/state")[1]["playlists"] if p["id"] == r["id"]][0]
ok("несуществующий трек в плейлист не попадает", pl["tracks"] == [t[0]["id"]], pl)
call("POST", "/api/settings", {"auto_lyrics": False, "concurrency": "много"})
call("POST", "/api/sc/add", {"sc_id": "2007", "title": "Night Ferry"})
ok("негодная настройка загрузок не мешает качать", wait()[-1]["state"] == "done")

print("Теги")


def id3(ver, flags, frame_flags, pic, tail=b""):
    fr = b"APIC" + (len(pic).to_bytes(4, "big") if ver == 3 else bytes([0, 0, len(pic) >> 7, len(pic) & 127])) + bytes([0, frame_flags]) + pic
    n = len(fr + tail)
    return b"ID3" + bytes([ver, 0, flags, 0, 0, n >> 7, n & 127]) + fr + tail


jpg = b"\xff\xd8\xff\xe0" + b"\x01\xff\x00\x02" * 20 + b"\xff\xd9"
head = b"\x00image/jpeg\x00\x03\x00"
enc = (head + jpg).replace(b"\xff\x00", b"\xff\x00\x00").replace(b"\xff\xe0", b"\xff\x00\xe0")
p = os.path.join(tmp, "u.mp3")
plain = head + jpg
fr = (b"APIC" + len(plain).to_bytes(4, "big") + b"\0\0" + plain).replace(b"\xff\x00", b"\xff\x00\x00").replace(b"\xff\xe0", b"\xff\x00\xe0")
open(p, "wb").write(b"ID3\x03\x00\x80\0\0" + bytes([len(fr) >> 7, len(fr) & 127]) + fr + tone)
ok("ID3v2.3 с unsynchronisation: обложка целая", tags.read_tags(p)["cover"] == jpg, tags.read_tags(p)["cover"])
open(p, "wb").write(id3(4, 0, 0x03, bytes(4) + enc) + tone)
ok("ID3v2.4 с unsynchronisation: обложка целая", tags.read_tags(p)["cover"] == jpg, tags.read_tags(p)["cover"])
open(p, "wb").write(id3(3, 0, 0, plain) + tone)
ok("обычный тег читается как раньше", tags.read_tags(p)["cover"] == jpg)

print("\nИТОГ:", "все проверки прошли" if not fails else "ПРОВАЛЫ: " + ", ".join(fails))
srv.shutdown()
sys.exit(1 if fails else 0)
