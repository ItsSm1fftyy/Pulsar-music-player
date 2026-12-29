"""Островок поверх всех окон: разбор состояния, место на экране, связь со страницей и само окно (на Windows).
Запуск: python tests/test_overlay.py"""
import json
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
os.environ["PULSAR_DATA"] = os.path.join(tempfile.mkdtemp(prefix="velvet-overlay-"), "data")
from pulsar import app, overlay as o  # noqa: E402

srv = app.create_server(0)
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
fails = []


def ok(name, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else "  " + str(extra)[:300]))
    if not cond:
        fails.append(name)


def call(method, path, body=None, head=None):
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (PORT, path), data=json.dumps(body).encode() if body is not None else None,
                                 method=method, headers={"X-Pulsar": "1"} if head is None else head)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


print("Состояние со страницы")
st = o.clean({"on": 1, "lines": "мусор", "cover": "@@@", "pos": "nan", "dur": None, "mode": "zzz", "size": [], "edge": 5, "f": 9, "bg": "красный",
              "opacity": -3, "title": "  Дождь\n и \t неон ", "rate": "быстро"})
ok("мусор заменяется обычными значениями", (st["lines"], st["cover"], st["pos"], st["mode"], st["edge"], st["f"], st["bg"], st["opacity"], st["rate"])
   == ([], b"", 0.0, "track", "b", 1.0, 0xFF050507, 0.2, 1.0), st)
ok("пробелы и переводы строк в названии сжаты", st["title"] == "Дождь и неон", st["title"])
st = o.clean({"bg": "#11223344", "lines": [[5, "два"], [1, "раз"], ["x"], 7, [9, None]], "cover": "/9j/"})
ok("цвет #rrggbbaa", st["bg"] == 0x44112233, hex(st["bg"]))
ok("строки по порядку, лишнее отброшено", st["lines"] == [(1.0, "раз"), (5.0, "два"), (9.0, "")], st["lines"])
ok("обложка из base64", st["cover"] == b"\xff\xd8\xff", st["cover"])
L = [(1.0, "раз"), (5.0, "два"), (9.0, "")]
ok("строка до начала, посередине и в проигрыше", [o.line_at(L, p) for p in (0, 1, 6, 10)] == [("", 1.0), ("раз", 5.0), ("два", 9.0), ("", None)])
st = o.clean({"play": True, "pos": 10, "dur": 12, "rate": 2})
ok("время идёт само, с учётом скорости", abs(o.position(st, st["at"] + 0.5) - 11) < 1e-6)
ok("время не выходит за конец трека", o.position(st, st["at"] + 60) == 12)
ok("на паузе время стоит", o.position({**st, "play": False}, st["at"] + 60) == 10)

print("Место на экране")
WORK = (0, 0, 1000, 600)
ok("углы и середины", [o.place(WORK, 200, 40, e, f, 10) for e, f in (("t", 0), ("t", .5), ("b", 1), ("l", .5), ("r", 0))]
   == [(10, 10), (400, 10), (790, 550), (10, 280), (790, 10)])
ok("второй экран слева от главного", o.place((-1920, 0, 0, 1080), 200, 40, "b", 1, 10) == (-210, 1030))
ok("прилипает к ближайшему краю", [o.snap(WORK, x, y, 200, 40, 10)[0] for x, y in ((300, 30), (300, 500), (20, 250), (760, 250))] == ["t", "b", "l", "r"])
ok("угол и середина притягивают", [o.place(WORK, 200, 40, *o.snap(WORK, x, 5, 200, 40, 10), 10)[0] for x in (0, 30, 405, 780, 1200)] == [10, 10, 400, 790, 790])
e, f = o.snap(WORK, 250, 590, 200, 40, 10)
ok("бросили и поставили — то же место", (e, o.place(WORK, 200, 40, e, f, 10)) == ("b", (250, 550)), (e, f))
ok("островок шире экрана не ломает расчёт", o.snap((0, 0, 100, 100), 0, 0, 200, 40, 10)[1] == 0.0)

print("Связь со страницей")
ok("без заголовка сервер не слушает", call("POST", "/api/overlay", {"on": True}, {})[0] == 403)
ok("страница узнаёт, есть ли островок", call("GET", "/api/state")[1]["overlay"] is o.SUPPORTED)
BASE = {"client": "a", "on": True, "show": True, "play": True, "pos": 3, "dur": 100, "title": "Полночный трамвай", "artist": "Ночная смена"}
fg = o.U.GetForegroundWindow() if o.SUPPORTED else 0
call("POST", "/api/overlay", BASE)
got = {}


def poll(client, v):
    t0 = time.time()
    got[client] = (call("GET", "/api/overlay/events?client=%s&v=%d" % (client, v))[1], time.time() - t0)


ts = [threading.Thread(target=poll, args=("a", 0))]
ts[0].start()
time.sleep(0.4)
ok("запрос ждёт нажатия", "a" not in got and o.HUB.alive())
o.HUB.push("next")
ts[0].join(3)
ok("нажатие приходит сразу", got["a"][0]["cmds"] == [["next", None]] and got["a"][1] < 2, got)
o.HUB.push("seek", 12.5)
r = o.HUB.events("b", 0, 0.05)
ok("чужой странице нажатия не достаются", r["cmds"] == [], r)
r = o.HUB.events("a", got["a"][0]["v"], 0.05)
ok("второе нажатие, без повтора первого", r["cmds"] == [["seek", 12.5]], r)
ok("дальше пусто", o.HUB.events("a", r["v"], 0.05)["cmds"] == [])
call("POST", "/api/overlay", {"client": "b", "on": False})
ok("другая страница не выключает островок", o.HUB.state["on"] and o.HUB.owner == "a")
ok("негодный номер в запросе", isinstance(o.HUB.events("a", 0, 0)["v"], int) and call("GET", "/api/overlay/events?client=a&v=x")[0] == 200)

if o.SUPPORTED:
    print("Окно")
    w = o.HUB.window
    time.sleep(0.6)
    ok("окно появилось", w.is_alive() and w.shown and w.vis == 1)
    ex = o.U.GetWindowLongW(w.hwnd, -20)
    ok("поверх всех, без кнопки на панели задач и без фокуса", all(ex & b for b in (o.EX_TOPMOST, o.EX_TOOL, o.EX_NOACTIVATE)), hex(ex))
    ok("фокус остался у прежнего окна", o.U.GetForegroundWindow() == fg or o.U.GetForegroundWindow() != w.hwnd)
    small = w.wh
    call("POST", "/api/overlay", {**BASE, "mode": "mini", "pass": True})
    time.sleep(0.6)
    ok("«только обложка» — кружок", w.wh[0] == w.wh[1] < small[0], w.wh)
    ok("мышь проходит насквозь", o.U.GetWindowLongW(w.hwnd, -20) & o.EX_THROUGH)
    full = o.U.CreateWindowExW(0, "Static", "", o.WS_POPUP, *w.screen[:2], w.screen[2] - w.screen[0], w.screen[3] - w.screen[1], None, None, None, None)
    real, o.U.GetForegroundWindow = o.U.GetForegroundWindow, lambda: full
    call("POST", "/api/overlay", {**BASE, "full": True})
    time.sleep(0.5)
    ok("игра во весь экран: островок спрятан", not w.shown)
    call("POST", "/api/overlay", {**BASE, "full": False})
    time.sleep(0.5)
    ok("настройка выключена: островок и поверх игры", w.shown)
    # игра сама встала поверх всех, как делают многие полноэкранные игры
    game = []

    def host_game():
        game.append(o.U.CreateWindowExW(o.EX_TOPMOST | o.EX_TOOL | o.EX_NOACTIVATE | o.EX_LAYERED | o.EX_THROUGH, "Static", "", o.WS_POPUP,
                                        *w.screen[:2], w.screen[2] - w.screen[0], w.screen[3] - w.screen[1], None, None, None, None))
        o.U.SetWindowPos(game[0], o.W.HWND(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x40)  # без картинки: слоистое окно без содержимого не видно
        msg = o.W.MSG()
        while o.U.GetMessageW(o.C.byref(msg), None, 0, 0) > 0:
            o.U.DispatchMessageW(o.C.byref(msg))

    def above(a, b):
        while a:
            a = o.U.GetWindow(a, 2)
            if a == b:
                return True
        return False
    o.U.GetForegroundWindow = lambda: w.hwnd  # впереди пока не игра
    call("POST", "/api/overlay", BASE)
    time.sleep(0.2)
    threading.Thread(target=host_game, daemon=True).start()
    time.sleep(0.15)
    ok("игра закрыла островок собой", above(game[0], w.hwnd))
    o.U.GetForegroundWindow = lambda: game[0]
    call("POST", "/api/overlay", BASE)
    time.sleep(0.8)
    ok("через миг островок снова сверху", above(w.hwnd, game[0]))
    info = o.U.GetCursorInfo

    def cursor(shown):
        def fn(p):
            p._obj.flags = shown
            return True
        o.U.GetCursorInfo = fn
    through = lambda: bool(o.U.GetWindowLongW(w.hwnd, -20) & o.EX_THROUGH)  # noqa: E731
    cursor(0)
    time.sleep(0.8)
    ok("игра спрятала курсор: нажатия идут в игру", through())
    cursor(1)
    time.sleep(0.8)
    ok("в меню игры курсор есть: кнопки островка работают", not through())
    o.U.GetCursorInfo = info
    o.U.PostMessageW(game[0], 0x12, 0, 0)
    o.U.DestroyWindow(full)
    # подставное окно плеера: класс как у Firefox, заголовок как у страницы
    proc = o.WNDPROC(o.U.DefWindowProcW)
    wc = o.WNDCLASS(0, proc, 0, 0, w.inst, None, None, None, None, "MozillaWindowClass")
    o.U.RegisterClassW(o.C.byref(wc))
    made = []

    def host():  # заголовок спрашивают сообщением, поэтому у окна должен быть свой живой поток
        made.append(o.U.CreateWindowExW(0, "MozillaWindowClass", "Раз — Кто-то — Mozilla Firefox", o.WS_POPUP, 0, 0, 9, 9, None, None, w.inst, None))
        msg = o.W.MSG()
        while o.U.GetMessageW(o.C.byref(msg), None, 0, 0) > 0:
            o.U.DispatchMessageW(o.C.byref(msg))
    threading.Thread(target=host, daemon=True).start()
    time.sleep(0.2)
    fake = made[0]
    o.U.GetForegroundWindow = lambda: fake
    call("POST", "/api/overlay", {**BASE, "away": True, "win": "Раз — Кто-то"})
    time.sleep(0.5)
    ok("плеер впереди: островок спрятан", not w.shown)
    call("POST", "/api/overlay", {**BASE, "away": True, "win": "Два — Кто-то"})
    time.sleep(0.4)
    ok("трек сменился, заголовок окна ещё старый: не мигает", not w.shown)
    time.sleep(1.1)
    ok("в окне уже другая вкладка: островок появился", w.shown)
    call("POST", "/api/overlay", {**BASE, "away": False, "win": "Раз — Кто-то"})
    time.sleep(0.4)
    ok("настройка выключена: островок виден и рядом с плеером", w.shown)
    o.U.GetForegroundWindow = real
    call("POST", "/api/overlay", {"client": "a", "on": False})
    time.sleep(0.5)
    ok("выключили: окна не видно", not w.shown)
    call("POST", "/api/overlay", BASE)
    time.sleep(0.4)
    ok("включили снова: то же окно", o.HUB.window is w and w.shown)
    o.HUB.stop()
    ok("плеер закрылся: окна больше нет", not w.is_alive())
    call("POST", "/api/overlay", BASE)
    time.sleep(0.4)
    ok("после остановки можно открыть новое", o.HUB.window is not w and o.HUB.window.shown)
    o.HUB.stop()

print("\nИТОГ:", "все проверки прошли" if not fails else "ПРОВАЛЫ: " + ", ".join(fails))
srv.shutdown()
sys.exit(1 if fails else 0)
