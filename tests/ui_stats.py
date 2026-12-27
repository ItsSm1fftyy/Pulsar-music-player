"""Статистика: плеер пишет историю, раздел показывает топы, время, календарь, источники; период переключается."""
import json, os, random, sys, tempfile, threading, time, urllib.request
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "tests"))
tmp = tempfile.mkdtemp(prefix="pulsar-stats-")
import mock_services as ms
fix = ms.make_fixtures(os.path.join(tmp, "fix"))
base, _ = ms.start()
os.environ.update(PULSAR_DATA=os.path.join(tmp, "data"), PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base, PULSAR_OVH=base,
                  PULSAR_YTDLP='"%s" "%s"' % (sys.executable, os.path.join(ROOT, "tests", "fake_ytdlp.py")), FAKE_TONE=fix["tone"], FAKE_CLIP=fix["clip"])
from pulsar import app, stats
FAILS = []
SHOTS = os.path.join(tmp, "shots"); os.makedirs(SHOTS)
def ok(name, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else "  " + str(extra)[:400]))
    if not cond: FAILS.append(name)
srv = app.create_server(0); URL = "http://127.0.0.1:%d" % srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
def call(m, p, b=None):
    d = json.dumps(b).encode() if b is not None else None
    hd = {"X-Pulsar": "1"}
    if d is not None: hd["Content-Type"] = "application/json"
    with urllib.request.urlopen(urllib.request.Request(URL + p, data=d, method=m, headers=hd), timeout=30) as r: return json.loads(r.read().decode() or "null")
for sid, title in (("1001", "Первый"), ("1002", "Второй")):
    call("POST", "/api/sc/add", {"sc_id": sid, "title": title})
for _ in range(200):
    if call("GET", "/api/jobs")["active"] == 0: break
    time.sleep(0.1)
tracks = call("GET", "/api/state")["tracks"]
A, B = tracks[0]["id"], tracks[1]["id"]
pid = call("POST", "/api/playlists", {"name": "Вечер", "ids": []})
pid = pid.get("id") or pid.get("playlist", {}).get("id")

print("Сервер")
ok("пустая статистика не падает", call("GET", "/api/stats?range=week")["totals"]["secs"] == 0)
call("POST", "/api/history", {"tid": A, "title": "x", "artist": "y", "secs": 3, "dur": 100})
ok("меньше 5 секунд не записывается", call("GET", "/api/stats?range=week")["history_size"] == 0)
now = int(time.time())
for k in range(5):
    call("POST", "/api/history", {"tid": A, "secs": 120, "dur": 150, "ctx": "pl:%s" % pid, "ts": now - k * 3600})
call("POST", "/api/history", {"tid": B, "secs": 10, "dur": 150, "ctx": "wave", "ts": now - 100})
call("POST", "/api/history", {"sc_id": "777", "title": "Без скачивания", "artist": "Гость", "cover": "", "secs": 200, "dur": 200, "ctx": "wave", "ts": now - 50})
st = call("GET", "/api/stats?range=week")
ok("время и прослушивания посчитаны", st["totals"]["secs"] == 810 and st["totals"]["plays"] == 6, st["totals"])
ok("топ треков: первый — сыгранный 5 раз", st["top_tracks"][0]["tid"] == A and st["top_tracks"][0]["plays"] == 5, st["top_tracks"][:2])
ok("трек без скачивания тоже в статистике", any(t.get("sc_id") == "777" for t in st["top_tracks"]), st["top_tracks"])
ok("быстрый пропуск не считается прослушиванием", not any(t["tid"] == B for t in st["top_tracks"]) and st["totals"]["skips"] == 1, st["totals"])
ok("плейлист — главный источник", st["sources"][0]["key"] == "pl" and st["top_playlists"][0]["name"] == "Вечер", (st["sources"], st["top_playlists"]))
ok("часы и дни недели: 24 и 7 значений", len(st["hours"]) == 24 and len(st["weekdays"]) == 7 and sum(st["hours"]) == 810)
ok("календарь недели — 7 дней, года — по неделям", len(st["calendar"]) == 7 and len(call("GET", "/api/stats?range=year")["calendar"]) >= 365)
ok("серия дней подряд", st["totals"]["streak"] >= 1)

print("Плеер пишет историю")
from playwright.sync_api import sync_playwright
with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"]); pg = br.new_page(viewport={"width": 1440, "height": 900})
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL + "/#/pl/%s" % pid); pg.wait_for_timeout(1500)
    before = call("GET", "/api/stats?range=week")["history_size"]
    pg.evaluate("([a, b]) => import('/static/js/player.js').then(m => m.play(a, [a, b]))", [A, B]); pg.wait_for_timeout(7000)
    pg.evaluate("import('/static/js/player.js').then(m => m.next())"); pg.wait_for_timeout(1500)
    st2 = call("GET", "/api/stats?range=week")
    ok("прослушанный трек записан в историю после переключения", st2["history_size"] == before + 1, (before, st2["history_size"]))
    row = app.APP.db.q("SELECT * FROM history ORDER BY id DESC LIMIT 1")[0]
    ok("в записи — сколько звучало и откуда включили", 5 <= row["secs"] <= 9 and row["ctx"] == "pl:%s" % pid and row["tid"] == A, dict(row))
    pg.evaluate("import('/static/js/player.js').then(m => m.audio.pause())")

    print("Раздел")
    pg.locator('#nav .nav-item[data-route="stats"]').click(); pg.wait_for_timeout(1500)
    ok("пункт «Статистика» в боковой панели открывает раздел", pg.evaluate("!!document.querySelector('.st .st-hero')"))
    for sel, name in ((".st-big", "большое число времени"), (".st-facts", "строка фактов"), (".st-lead", "трек периода"), (".st-podium", "исполнители"),
                      (".st-clock-svg", "циферблат"), (".st-week", "дни недели"), (".st-days", "календарь"), (".st-src", "источники")):
        ok("есть: " + name, pg.evaluate("(s) => !!document.querySelector(s)", sel))
    ok("никаких «null» в тексте", "null" not in pg.evaluate("document.querySelector('.st').innerText"))
    pg.screenshot(path=os.path.join(SHOTS, "stats-week.png"))
    pg.locator(".st-range button", has_text="Год").click(); pg.wait_for_timeout(1200)
    ok("переключение на год: календарь по неделям", pg.evaluate("document.querySelectorAll('.st-heat i').length") >= 365)
    ok("выбранный период запоминается", pg.evaluate("localStorage.getItem('pulsar.statsRange')") == "year")
    el = pg.locator(".st-heat-wrap"); el.scroll_into_view_if_needed(); pg.wait_for_timeout(300); el.screenshot(path=os.path.join(SHOTS, "heat.png"))
    pg.locator(".st-lead").click(); pg.wait_for_timeout(1200)
    ok("клик по треку периода включает его", pg.evaluate("import('/static/js/player.js').then(m => m.track() && m.track().id)") == A)
    ok("без ошибок на странице", not errs, errs)
    br.close()
print("СТАТИСТИКА ОК. Снимки: " + SHOTS if not FAILS else "ПРОБЛЕМЫ: %s" % FAILS)
sys.exit(1 if FAILS else 0)
