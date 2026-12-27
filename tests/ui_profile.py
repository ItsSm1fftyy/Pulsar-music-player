"""Профиль SoundCloud: шапка, вкладки (обзор, треки, альбомы, плейлисты, репосты, лайки, похожие), страница альбома."""
import json, os, sys, tempfile, threading, time, urllib.request
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "tests"))
tmp = tempfile.mkdtemp(prefix="pulsar-prof-")
import mock_services as ms
fix = ms.make_fixtures(os.path.join(tmp, "fix"))
base, _ = ms.start()
os.environ.update(PULSAR_DATA=os.path.join(tmp, "data"), PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base, PULSAR_OVH=base,
                  PULSAR_YTDLP='"%s" "%s"' % (sys.executable, os.path.join(ROOT, "tests", "fake_ytdlp.py")), FAKE_TONE=fix["tone"], FAKE_CLIP=fix["clip"])
from pulsar import app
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

print("Сервер")
u = call("GET", "/api/sc/user/777")["user"]
ok("профиль: имя, описание, подтверждение, счётчики", u["name"] == "Aria Vale" and "по ночам" in u["bio"] and u["verified"] and u["playlists"] == 2 and u["since"] == "2016", u)
al = call("GET", "/api/sc/user/777/albums")["sets"]
ok("альбомы: тип, год, число треков", [(x["title"], x["type"], x["year"]) for x in al] == [("Северные огни", "Альбом", "2024"), ("Ночной эфир", "EP", "2022")], al)
ok("плейлисты отдельно от альбомов", [x["title"] for x in call("GET", "/api/sc/user/777/playlists")["sets"]] == ["Для дороги"])
rp = call("GET", "/api/sc/user/777/reposts")
ok("репосты: и треки, и плейлисты", len(rp["tracks"]) == 1 and len(rp["sets"]) == 1, rp)
ok("лайки", len(call("GET", "/api/sc/user/777/likes")["tracks"]) == 1)
ok("похожие исполнители", [x["name"] for x in call("GET", "/api/sc/user/777/related")["users"]] == ["Lumen Drift"])
ok("ошибка вкладки не роняет запрос", call("GET", "/api/sc/user/778/albums")["error"] != "")
pl = call("GET", "/api/sc/playlist/501")
ok("альбом целиком: заглушки треков дополнены", pl["set"]["title"] == "Северные огни" and len(pl["tracks"]) == 2 and all(t["title"] for t in pl["tracks"]), pl)

print("Страница")
from playwright.sync_api import sync_playwright
with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"]); pg = br.new_page(viewport={"width": 1440, "height": 900})
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL + "/#/artist/777"); pg.wait_for_timeout(2500)
    ok("шапка: баннер, аватар, имя с галочкой", pg.evaluate("!!document.querySelector('.pr-banner') && !!document.querySelector('.pr-ava') && !!document.querySelector('.pr-name .pr-ok')"))
    ok("описание и счётчики", "по ночам" in pg.evaluate("document.querySelector('.pr-bio').innerText") and "подписчик" in pg.evaluate("document.querySelector('.pr-nums').innerText"))
    titles = pg.evaluate("[...document.querySelectorAll('.pr-body .section-title')].map(e => e.textContent)")
    ok("обзор: популярное, альбомы, плейлисты, репосты, похожие", titles == ["Популярное", "Альбомы", "Плейлисты", "Репосты", "Похожие исполнители"], titles)
    pg.screenshot(path=os.path.join(SHOTS, "profile.png"))
    pg.evaluate("document.querySelector('#view').scrollTop = 600"); pg.wait_for_timeout(300); pg.screenshot(path=os.path.join(SHOTS, "profile-2.png"))
    pg.evaluate("document.querySelector('#view').scrollTop = 0")
    g0 = pg.evaluate("document.querySelector('.pr-tabs > .glide').getBoundingClientRect().left")
    pg.locator(".pr-tabs button", has_text="Альбомы").click(); pg.wait_for_timeout(900)
    g1 = pg.evaluate("document.querySelector('.pr-tabs > .glide').getBoundingClientRect().left")
    ok("подсветка вкладки переезжает", g1 > g0 + 50, (g0, g1))
    ok("вкладка «Альбомы»: сетка из двух альбомов", pg.evaluate("document.querySelectorAll('.set-grid .set-tile').length") == 2)
    pg.screenshot(path=os.path.join(SHOTS, "albums.png"))
    for tabname, check in (("Треки", "document.querySelectorAll('.pr-body .sc-row').length"), ("Лайки", "document.querySelectorAll('.pr-body .sc-row').length"),
                           ("Похожие", "document.querySelectorAll('.pr-body .user-tile').length"), ("Репосты", "document.querySelectorAll('.pr-body .sc-row, .pr-body .set-tile').length")):
        pg.locator(".pr-tabs button", has_text=tabname).click(); pg.wait_for_timeout(800)
        ok("вкладка «%s» не пустая" % tabname, pg.evaluate(check) >= 1)
    pg.locator(".pr-tabs button", has_text="Альбомы").click(); pg.wait_for_timeout(600)
    pg.locator(".set-tile", has_text="Северные огни").click(); pg.wait_for_timeout(1800)
    ok("альбом открывается своей страницей", pg.evaluate("location.hash") == "#/scset/501" and "Северные огни" in pg.evaluate("document.querySelector('.set-head h1').innerText"))
    ok("в альбоме два трека и ссылка на исполнителя", pg.evaluate("document.querySelectorAll('.sc-row').length") == 2 and pg.evaluate("document.querySelector('.set-head .meta a').getAttribute('href')") == "#/artist/777")
    pg.screenshot(path=os.path.join(SHOTS, "set.png"))
    pg.locator(".set-head .btn.primary").click(); pg.wait_for_timeout(1500)
    ok("«Слушать» включает альбом", pg.evaluate("import('/static/js/player.js').then(m => m.track() && m.track().sc_id)") == "1001")
    pg.locator(".set-head .btn", has_text="В библиотеку").click(); pg.wait_for_timeout(600)
    ok("«В библиотеку» запускает скачивание", any(j.get("kind") == "import" for j in call("GET", "/api/jobs")["jobs"]), call("GET", "/api/jobs")["jobs"])
    ok("никаких «null» на странице альбома", "null" not in pg.evaluate("document.querySelector('.page').innerText"))
    pg.locator(".set-head .meta a").click(); pg.wait_for_timeout(1500)
    ok("ссылка на исполнителя возвращает в профиль", pg.evaluate("location.hash") == "#/artist/777")
    ok("без ошибок на странице", not errs, errs)
    br.close()
print("ПРОФИЛИ ОК. Снимки: " + SHOTS if not FAILS else "ПРОБЛЕМЫ: %s" % FAILS)
sys.exit(1 if FAILS else 0)
