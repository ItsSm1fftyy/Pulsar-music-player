"""Проверка в браузере: «Моя волна» и прослушивание без скачивания, поиск исполнителей, 3D обои из точек,
динамический островок, клип на фоне, положение источника звука, размытие строк, жидкое стекло и значки настроек.
python tests/ui_new.py [папка_снимков]"""
import json
import os
import sys
import tempfile
import threading
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tests"))
SHOTS = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="pulsar-new-")
os.makedirs(SHOTS, exist_ok=True)

tmp = tempfile.mkdtemp(prefix="pulsar-uinew-")
import mock_services as ms  # noqa: E402

fix = ms.make_fixtures(os.path.join(tmp, "fix"))
base, _ = ms.start()
os.environ.update(PULSAR_DATA=os.path.join(tmp, "data"), PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base, PULSAR_OVH=base,
                  PULSAR_YTDLP='"%s" "%s"' % (sys.executable, os.path.join(ROOT, "tests", "fake_ytdlp.py")), FAKE_TONE=fix["tone"], FAKE_CLIP=fix["clip"])
from pulsar import app  # noqa: E402

srv = app.create_server(0)
URL = "http://127.0.0.1:%d" % srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    h = {"X-Pulsar": "1"}
    if body is not None:
        h["Content-Type"] = "application/json"
    with urllib.request.urlopen(urllib.request.Request(URL + path, data=data, method=method, headers=h), timeout=30) as r:
        return json.loads(r.read().decode() or "null")


def wait_jobs():
    for _ in range(200):
        if call("GET", "/api/jobs")["active"] == 0:
            return
        time.sleep(0.2)


for sid, title, artist in (("1001", "Neon Rain", "Aria Vale"), ("1003", "Группа крови", "Кино")):
    call("POST", "/api/sc/add", {"sc_id": sid, "title": title, "artist": artist})
wait_jobs()
tracks = {t["title"]: t for t in call("GET", "/api/state")["tracks"]}
A = tracks["Neon Rain"]
call("PUT", "/api/lyrics/%d" % A["id"], {"text": "[00:00.20] first line\n[00:01.60] second line\n[00:03.00] third line\n[00:04.40] fourth line"})

from playwright.sync_api import sync_playwright  # noqa: E402

problems = []
PL = "import('/static/js/player.js')"
FXM = "import('/static/js/audiofx.js')"

with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
    ctx = br.new_context(viewport={"width": 1360, "height": 860}, device_scale_factor=1)
    page = ctx.new_page()
    page.on("console", lambda m: problems.append("console." + m.type + ": " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: problems.append("pageerror: " + str(e)))

    def ok(name, cond, extra=""):
        print(("  ok   " if cond else "  FAIL ") + name + ((" — " + str(extra)[:300]) if (extra != "" and not cond) else ""))
        if not cond:
            problems.append("check failed: " + name)

    def ev(js, arg=None):
        return page.evaluate(js, arg) if arg is not None else page.evaluate(js)

    def cfg(patch):
        ev("(p) => import('/static/js/settings.js').then(m => m.apply(p))", patch)

    def open_tab(k):
        if not page.locator("#settings.open").count():
            page.keyboard.press("Control+,"); page.wait_for_timeout(450)
        page.locator('.s-tab[data-k="%s"]' % k).click(); page.wait_for_timeout(250)

    def close_settings():
        page.keyboard.press("Escape"); page.wait_for_timeout(450)

    page.goto(URL + "/")
    page.wait_for_selector(".home", timeout=10000)
    page.wait_for_timeout(1200)

    print("Моя волна: новая музыка без скачивания")
    nfy = page.locator(".h-sec", has_text="Новое для вас")
    ok("на главной есть «Новое для вас»", nfy.count() == 1 and nfy.locator(".tile").count() >= 3, nfy.count())
    page.locator(".nav-item[data-route=wave]").click(); page.wait_for_timeout(1200)
    rows = page.locator(".wave-page .sc-row.rr")
    ok("страница «Моя волна»: подборка с причинами", rows.count() >= 4 and "Похоже на" in rows.first.inner_text(), rows.count())
    page.screenshot(path=os.path.join(SHOTS, "n-01-wave.png"))
    page.locator(".wave-page .btn.primary", has_text="Слушать волну").click(); page.wait_for_timeout(2500)
    st = ev("Promise.all([%s, import('/static/js/store.js')]).then(([p, s]) => ({ id: s.S.cur && s.S.cur.id, remote: !!(s.S.cur && s.S.cur.remote), t: p.audio.currentTime, wave: p.P.wave, src: p.audio.src, q: p.P.queue.length }))" % PL)
    ok("волна играет трек без скачивания", st["remote"] and st["wave"] and st["t"] > 0.5 and "/api/sc/stream/" in st["src"], st)
    lib_before = len(call("GET", "/api/state")["tracks"])
    ok("в библиотеку ничего не добавилось", lib_before == 2, lib_before)
    ok("в панели плеера кнопка «Скачать» вместо сердечка", page.locator("#bar-dl:not([hidden])").count() == 1 and page.locator("#bar-fav[hidden]").count() == 1)
    page.wait_for_timeout(1500)
    heard = call("GET", "/api/wave?n=20")["tracks"]
    ok("прослушанный трек больше не предлагается", st["id"][3:] not in [x["sc_id"] for x in heard], st["id"])
    ev("%s.then(p => p.audio.pause())" % PL)
    page.locator("#bar-dl").click(); page.wait_for_timeout(500); wait_jobs(); page.wait_for_timeout(2500)
    lib = call("GET", "/api/state")["tracks"]
    ok("«Скачать» добавляет трек в библиотеку", len(lib) == 3 and any(t["sc_id"] == st["id"][3:] for t in lib), [t["title"] for t in lib])
    ok("кнопка показывает, что трек уже в библиотеке", "done" in (page.get_attribute("#bar-dl", "class") or ""), page.get_attribute("#bar-dl", "class"))
    # бесконечная волна: при подходе к концу очереди подгружается следующая порция
    q0 = ev("%s.then(p => p.P.queue.length)" % PL)
    ev("%s.then(p => p.jump(p.P.queue.length - 1))" % PL); page.wait_for_timeout(1500)
    q1 = ev("%s.then(p => p.P.queue.length)" % PL)
    ok("волна подгружает новые треки в конец очереди", q1 >= q0, (q0, q1))
    # «не нравится»: исполнитель пропадает из подборки
    page.locator(".nav-item[data-route=wave]").click(); page.wait_for_timeout(900)
    r0 = page.locator(".wave-page .sc-row.rr").first
    art = r0.locator(".t span").inner_text().split("\n")[0]
    r0.hover(); r0.locator("[data-act=nope]").click(); page.wait_for_timeout(600)
    left = page.locator(".wave-page .sc-row.rr .t span").all_inner_texts()
    ok("«не нравится» убирает исполнителя из подборки", all(not x.startswith(art) for x in left), (art, left))
    ev("%s.then(p => p.audio.pause())" % PL)

    print("Поиск: треки и исполнители")
    page.locator(".nav-item[data-route=sc]").click(); page.wait_for_timeout(400)
    page.fill("#sc-q", "lumen"); page.keyboard.press("Enter"); page.wait_for_timeout(1500)
    ok("в результатах исполнители и треки", page.locator("#sc-out .artist").count() == 1 and page.locator("#sc-out .sc-row.rr").count() >= 2)
    page.locator(".sc-tabs button[data-v=artists]").click(); page.wait_for_timeout(300)
    ok("вкладка «Исполнители» без треков", page.locator("#sc-out .sc-row").count() == 0 and page.locator("#sc-out .artist").count() == 1)
    page.screenshot(path=os.path.join(SHOTS, "n-02-search-artists.png"))
    page.locator("#sc-out .artist").first.click(); page.wait_for_timeout(1500)
    ok("страница исполнителя", "Lumen Drift" in page.inner_text(".pr-head") and page.locator(".pr-body .sc-row.rr").count() == 3)
    page.locator(".pr-head .btn.primary").click(); page.wait_for_timeout(2200)
    st = ev("import('/static/js/store.js').then(s => ({ id: s.S.cur && s.S.cur.id, title: s.S.cur && s.S.cur.title }))")
    t = ev("%s.then(p => p.audio.currentTime)" % PL)
    ok("треки исполнителя слушаются без скачивания", st["id"] == "sc:2001" and t > 0.4, (st, t))
    ok("играющая строка подсвечена", page.locator(".sc-row.rr.cur").count() == 1)
    page.screenshot(path=os.path.join(SHOTS, "n-03-artist.png"))
    page.keyboard.press("l"); page.wait_for_timeout(1500)
    ly = page.inner_text("#ly-view")
    ok("у трека без скачивания тоже ищется текст", "Текста пока нет" in ly or "Ищу" not in ly, ly[:80])
    page.keyboard.press("Escape"); page.wait_for_timeout(500)
    ev("%s.then(p => p.audio.pause())" % PL)

    print("Значки в настройках и их цвет")
    open_tab("look")
    n_rows = page.locator(".s-body .s-row").count()
    n_ic = page.locator(".s-body .s-row .lab .s-ic").count()
    ok("у каждой строки настроек свой значок", n_rows > 5 and n_ic >= n_rows - 1, (n_rows, n_ic))
    ok("у варианта «Пластинка» значок пластинки", page.locator('.s-row', has_text="Форма обложки").locator('button[data-v="vinyl"] svg').count() == 1)
    colors = {}
    for v in ("white", "black", "accent", "auto"):
        page.locator('.s-row', has_text="Цвет значков").locator('button[data-v="%s"]' % v).click(); page.wait_for_timeout(600)
        colors[v] = ev("getComputedStyle(document.querySelector('.s-body .s-ic')).color")
    ok("цвет значков меняется: белые, чёрные, акцентные, как текст", colors["white"] == "rgb(255, 255, 255)" and colors["black"] == "rgb(16, 16, 20)" and len(set(colors.values())) >= 2, colors)
    page.locator(".s-search input").fill("островок"); page.wait_for_timeout(300)
    ok("поиск по настройкам находит новые разделы", page.locator(".s-body .s-title", has_text="Островок").count() == 1)
    page.locator(".s-search input").fill(""); page.wait_for_timeout(200)
    ok("разделов больше, чем было", page.locator(".s-tab").count() >= 12, page.locator(".s-tab").count())

    print("Жидкое стекло и кнопки")
    open_tab("glass")
    ok("жидкое стекло включено по умолчанию", ev("document.body.dataset.glass") == "liquid")
    bar = ev("getComputedStyle(document.getElementById('bar')).backgroundImage")
    ok("у панели плеера блик и кромка", bar.count("linear-gradient") >= 2, bar[:120])
    btn = ev("getComputedStyle(document.querySelector('.s-body .seg')).boxShadow")
    ok("у кнопок светлая кромка", "inset" in btn, btn)
    page.locator('.s-row', has_text="Стиль").locator('button[data-v="solid"]').click(); page.wait_for_timeout(300)
    ok("сплошное стекло без размытия", ev("getComputedStyle(document.getElementById('bar')).backdropFilter") in ("none", ""))
    page.locator('.s-row', has_text="Стиль").locator('button[data-v="liquid"]').click(); page.wait_for_timeout(300)
    page.locator('.s-row', has_text="Кнопка «Играть»").locator('button[data-v="light"]').click(); page.wait_for_timeout(300)
    ok("кнопка «Играть» светлая", ev("getComputedStyle(document.getElementById('b-play')).backgroundColor") == "rgb(246, 246, 248)")
    page.locator('.s-row', has_text="Кнопка «Играть»").locator('button[data-v="accent"]').click()
    open_tab("player")
    page.locator('.s-row', has_text="Вид панели").locator('button[data-v="dock"]').click(); page.wait_for_timeout(500)
    r = ev("(() => { const r = document.getElementById('bar').getBoundingClientRect(); return [r.left, innerWidth - r.right, innerHeight - r.bottom]; })()")
    ok("панель плеера во всю ширину", max(abs(x) for x in r) < 1.5, r)
    page.locator('.s-row', has_text="Вид панели").locator('button[data-v="float"]').click()
    page.locator('.s-row', has_text="Подписи в боковой панели").locator(".switch").click(); page.wait_for_timeout(500)
    ok("подписи в боковой панели видны", page.locator("#side .nav-item .nav-lbl").first.is_visible())
    page.locator('.s-row', has_text="Подписи в боковой панели").locator(".switch").click(); page.wait_for_timeout(300)

    print("Панель слева и вид плейлиста")
    r = page.locator("#side").bounding_box()
    ok("панель слева — остров: отступы от краёв и скругление", r["x"] > 8 and r["y"] > 8 and ev("parseFloat(getComputedStyle(document.getElementById('side')).borderTopLeftRadius)") > 10, r)
    open_tab("player")
    page.locator('.s-row', has_text="Панель слева").locator('button[data-v="solid"]').click(); page.wait_for_timeout(400)
    r2 = page.locator("#side").bounding_box()
    ok("сплошная панель — во всю высоту у края", r2["x"] < 1 and r2["y"] < 1, r2)
    page.locator('.s-row', has_text="Панель слева").locator('button[data-v="island"]').click()
    close_settings()
    pid = call("POST", "/api/playlists", {"name": "Тестовый", "ids": [A["id"], tracks["Группа крови"]["id"]]})["id"]
    ev("import('/static/js/store.js').then(s => s.refresh())"); page.wait_for_timeout(500)
    ev("location.hash = '#/pl/%d'" % pid); page.wait_for_timeout(900)
    ok("плейлист: слева обложка, название и кнопки, справа треки", page.locator(".col-side h1").inner_text() == "Тестовый" and page.locator(".col-list .row").count() == 2 and page.locator(".col-acts .col-act").count() >= 4)
    ok("у строки подпись «исполнитель · длительность»", "Aria Vale · 0:06" in page.locator(".col-list .row").first.inner_text())
    page.fill(".col-search input", "груп"); page.wait_for_timeout(400)
    ok("поиск внутри плейлиста", page.locator(".col-list .row").count() == 1)
    page.fill(".col-search input", ""); page.wait_for_timeout(300)
    page.locator(".col-play").click(); page.wait_for_timeout(1200)
    ok("«Слушать» запускает плейлист и становится «Паузой»", "Пауза" in page.inner_text(".col-play"), page.inner_text(".col-play"))
    page.locator(".col-list .row").nth(1).locator("[data-act=queue]").evaluate("b => b.click()"); page.wait_for_timeout(300)
    ok("кнопка «сыграть следующим» у строки", page.locator(".toast", has_text="сыграет следующим").count() >= 1)
    page.screenshot(path=os.path.join(SHOTS, "n-03b-playlist.png"))
    ev("%s.then(p => p.audio.pause())" % PL)
    page.locator(".col-back").click(); page.wait_for_timeout(500)
    ok("«Назад» — к плейлистам", ev("location.hash") == "#/playlists")

    print("3D обои из точек")
    open_tab("bg")
    page.locator('.s-sub button[data-sub="style"]').click(); page.wait_for_timeout(300)
    page.locator('.s-row', has_text="Что на фоне").locator('button[data-v="sphere"]').click(); page.wait_for_timeout(600)
    page.locator('.s-sub button[data-sub="dots"]').click(); page.wait_for_timeout(300)
    ok("настройки шара в подразделе «3D обои»", page.locator('.s-row', has_text="Точки уходят от курсора").count() == 1)
    close_settings()
    WP = "import('/static/js/wallpaper.js').then(m => m.probe())"
    p = ev(WP)
    ok("шар из точек рисуется", p["kind"] == "sphere" and p["n"] > 500 and p["running"], p)
    lit = ev("(() => { const c = document.getElementById('wp-cv'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 30) n++; return n; })()")
    ok("на холсте есть точки", lit > 400, lit)
    ev("document.documentElement.style.setProperty('--a', 'color(srgb 0.2 0.9 0.8)')"); page.wait_for_timeout(2200)  # цвет темы меняется плавно
    ok("цвет точек понимается в любом виде (color(srgb …))", ev(WP)["colA"] == [51, 230, 204], ev(WP)["colA"])
    ev("document.documentElement.style.setProperty('--a', '#0d0d0f')"); page.wait_for_timeout(2200)
    ok("тёмный акцент на тёмном фоне — точки берут цвет текста", ev(WP)["colA"] == [243, 243, 244], ev(WP)["colA"])
    ev("import('/static/js/settings.js').then(m => m.apply({ theme: 'mono' }))"); page.wait_for_timeout(300)
    page.mouse.move(680, 430); page.wait_for_timeout(120)
    for k in range(10):
        page.mouse.move(680 + k * 3, 430 + k * 2); page.wait_for_timeout(40)
    page.wait_for_timeout(500)
    pushed = ev(WP)["maxPush"]
    ok("точки уходят от курсора", pushed > 8, pushed)
    page.mouse.move(5, 845); page.wait_for_timeout(1800)
    back = ev(WP)["maxPush"]
    ok("и плавно возвращаются", back < pushed * 0.5, (pushed, back))
    ev("%s.then(p => { p.seek(0); return p.audio.play(); })" % PL); page.wait_for_timeout(1800)
    ok("на музыку шар реагирует (анализ звука запущен)", ev("%s.then(m => m.FX.state)" % FXM) == "ready", ev("%s.then(m => m.FX.state)" % FXM))
    page.screenshot(path=os.path.join(SHOTS, "n-04-sphere.png"))
    cfg({"bgStyle": "wave"}); page.wait_for_timeout(700)
    ok("волна из точек", ev(WP)["kind"] == "wave")
    page.screenshot(path=os.path.join(SHOTS, "n-05-wave-dots.png"))
    cfg({"lowRam": True}); page.wait_for_timeout(500)
    ok("в режиме экономии обои стоят на месте", not ev(WP)["running"])
    cfg({"lowRam": False, "bgStyle": "flat"}); page.wait_for_timeout(300)
    ok("ровный фон: холст точек спрятан", ev("getComputedStyle(document.getElementById('wp-cv')).display") == "none")

    print("Обои: галерея, фото и GIF, размытие")
    import base64
    gif = base64.b64decode("R0lGODlhAgACAIEAAP8AAAD/AAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQIFAAAACwAAAAAAgACAAAIBQABBAgIACH5BAgUAAAALAAAAAACAAIAgQAAAP8AAAAAAAAAAAAIBQAFBAgIADs=")
    jpg = open(fix["cover"], "rb").read()
    open_tab("bg")
    page.locator('.s-sub button[data-sub="gallery"]').click(); page.wait_for_timeout(300)
    ok("в «Обоях» подразделы", page.locator(".s-sub button").all_inner_texts() == ["Фон", "Галерея", "Настройки обоев", "3D обои"], page.locator(".s-sub button").all_inner_texts())
    page.locator(".s-body input[type=file]").set_input_files(files=[{"name": "p.jpg", "mimeType": "image/jpeg", "buffer": jpg}, {"name": "p2.jpg", "mimeType": "image/jpeg", "buffer": jpg}])
    page.wait_for_timeout(1500)
    page.locator(".s-body input[type=file]").set_input_files(files=[{"name": "g.gif", "mimeType": "image/gif", "buffer": gif}])
    page.wait_for_timeout(1500)
    ok("загруженные обои сохраняются в галерее", page.locator(".wp-grid").nth(0).locator(".wp-tile").count() == 2 and page.locator(".wp-grid").nth(1).locator(".wp-tile").count() == 1)
    bgi = ev("getComputedStyle(document.querySelector('#ambient .bg-img')).backgroundImage")
    ok("последний загруженный (GIF) на обоях", "/api/wallpapers/gif-" in bgi and page.locator(".wp-tile.on").count() == 1, bgi)
    page.screenshot(path=os.path.join(SHOTS, "n-06a-gallery.png"))
    page.locator(".wp-grid").nth(0).locator(".wp-tile").nth(1).click(); page.wait_for_timeout(700)
    first_photo = call("GET", "/api/wallpapers")["items"][-1]["id"]
    bgi = ev("getComputedStyle(document.querySelector('#ambient .bg-img')).backgroundImage")
    ok("старое фото из галереи ставится снова одним нажатием", first_photo in bgi, (first_photo, bgi))
    page.locator('.s-sub button[data-sub="image"]').click(); page.wait_for_timeout(300)
    page.locator('.s-row', has_text="Показывать").locator('button[data-v="gif"]').click(); page.wait_for_timeout(600)
    ok("переключатель «Показывать» ставит выбранный GIF", "/api/wallpapers/gif-" in ev("getComputedStyle(document.querySelector('#ambient .bg-img')).backgroundImage"))
    page.locator('.s-row', has_text="Показывать").locator('button[data-v="photo"]').click(); page.wait_for_timeout(400)
    page.locator('.s-row', has_text="Размытие обоев").locator(".switch").click(); page.wait_for_timeout(800)
    ok("размытие обоев включается", ev("getComputedStyle(document.querySelector('#ambient .bg-img')).filter").startswith("blur(12px)"))
    page.locator('.s-row', has_text="Размытие обоев").locator(".switch").click(); page.wait_for_timeout(800)
    ok("и выключается", ev("getComputedStyle(document.querySelector('#ambient .bg-img')).filter").startswith("blur(0px)"))
    page.locator('.s-row', has_text="Как вписать").locator('button[data-v="contain"]').click(); page.wait_for_timeout(300)
    ok("обои можно вписать целиком", ev("getComputedStyle(document.querySelector('#ambient .bg-img')).backgroundSize") == "contain")
    page.locator('.s-sub button[data-sub="gallery"]').click(); page.wait_for_timeout(500)
    page.once("dialog", lambda d: d.accept())
    page.locator(".wp-grid").nth(1).locator(".wp-tile").hover(); page.locator(".wp-grid").nth(1).locator(".wp-del").click(); page.wait_for_timeout(500)
    page.locator("#modal-root .btn.primary, #modal-root .btn.danger").last.click(); page.wait_for_timeout(700)
    ok("удаление из галереи", page.locator(".wp-grid").count() == 1 and len(call("GET", "/api/wallpapers")["items"]) == 2 and not call("GET", "/api/state")["settings"].get("bgGif"))
    close_settings()
    page.screenshot(path=os.path.join(SHOTS, "n-06-photo.png"))
    cfg({"bgStyle": "flat", "bgFit": "cover"})

    print("Положение источника звука")
    page.locator("#b-sp").click(); page.wait_for_timeout(500)
    pad = page.locator("#sp-pop .sp-pad")
    box = pad.bounding_box()
    page.mouse.click(box["x"] + box["width"] * 0.15, box["y"] + box["height"] * 0.5); page.wait_for_timeout(700)
    s = ev("%s.then(m => m.spaceState())" % FXM)
    ok("точку можно поставить слева", s["place"] and s["x"] < -0.6 and abs(s["z"]) < 0.15, s)
    p = ev("%s.then(m => m.probe())" % FXM)["space"]
    ok("звук идёт через HRTF из этой точки", p["hrtf"] and p["px"] < -1.3 and p["orbit"] > 1, p)
    page.locator("#sp-pop .chip-btn", has_text="8D").click(); page.wait_for_timeout(400)
    a = ev("Array.from(document.querySelectorAll('#sp-pop .sp-dot')).map(d => [+d.getAttribute('cx'), +d.getAttribute('cy')])[0]")
    page.wait_for_timeout(900)
    b = ev("Array.from(document.querySelectorAll('#sp-pop .sp-dot')).map(d => [+d.getAttribute('cx'), +d.getAttribute('cy')])[0]")
    ok("по кругу: точка на схеме движется", abs(a[0] - b[0]) + abs(a[1] - b[1]) > 0.05, (a, b))
    now = ev("%s.then(m => m.sourceNow())" % FXM)
    ok("радиус круга — расстояние до точки", abs((now["x"] ** 2 + now["z"] ** 2) ** 0.5 - max(0.3, (s["x"] ** 2 + s["z"] ** 2) ** 0.5)) < 0.05, (now, s))
    page.screenshot(path=os.path.join(SHOTS, "n-07-source.png"))
    page.locator("#sp-pop .chip-btn", has_text="Выкл").click(); page.wait_for_timeout(400)
    ok("«Выкл» возвращает звук в центр", not ev("%s.then(m => m.spaceState().place)" % FXM))
    page.keyboard.press("Escape")

    print("Размытие строк текста")
    open_tab("lyrics")
    for label, val in (("Размытие следующих строк", 3), ("Размытие прошлых строк", 2)):
        rng = page.locator('.s-row', has_text=label).locator("input[type=range]")
        rng.evaluate("(el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }", val)
    page.wait_for_timeout(300)
    close_settings()
    ev("Promise.all([%s, import('/static/js/store.js')]).then(([p, s]) => p.play(%d, [%d]))" % (PL, A["id"], A["id"])); page.wait_for_timeout(400)
    page.keyboard.press("l"); page.wait_for_timeout(2600)
    blur = ev("({ next: getComputedStyle(document.querySelector('#ly .ly:not(.now):not(.past)')).filter, past: document.querySelector('#ly .ly.past') ? getComputedStyle(document.querySelector('#ly .ly.past')).filter : null, now: getComputedStyle(document.querySelector('#ly .ly.now')).filter })")
    ok("следующие строки размыты, текущая чёткая", blur["next"].startswith("blur(3") and "blur" not in blur["now"], blur)
    ok("прошлые строки размыты", blur["past"] and blur["past"].startswith("blur(2"), blur)
    ev("import('/static/js/settings.js').then(m => m.apply({ lyricsGlow: false, lyricsWeight: 600, lyricsGap: 60 }))"); page.wait_for_timeout(1200)  # свечение гаснет плавно
    st = ev("(() => { const n = getComputedStyle(document.querySelector('#ly .ly.now')); return [n.filter, n.fontWeight, n.paddingTop]; })()")
    ok("свечение, жирность и интервал строк настраиваются", "drop-shadow" not in st[0] and st[1] == "600" and float(st[2][:-2]) > 15, st)
    ev("import('/static/js/settings.js').then(m => m.apply({ lyricsGlow: true, lyricsWeight: 900, lyricsGap: 32 }))")
    left = ev("(() => { const v = document.getElementById('ly-view').getBoundingClientRect(), l = document.querySelector('#ly .ly').getBoundingClientRect(); return l.left - v.left; })()")
    ok("у текста запас слева: размытие не обрезается краем", left >= 30, left)

    print("Главное слово строки")
    kw = ev("import('/static/js/lyrics.js').then(m => { const L = [{ text: 'я иду по ночному городу' }, { text: 'ночному городу не спится' }, { text: 'и ты' }, { text: 'oh yeah baby' }]; m.keyWords(L); return L.map(l => l.kw); })")
    ok("в строке выбирается весомое слово, повтор из припева в приоритете", kw[0] == 3 and kw[1] == 0 and kw[2] == -1 and kw[3] == 2, kw)
    ev("import('/static/js/settings.js').then(m => m.apply({ lyricsKey: true, lyricsKeyColor: 'custom', lyricsKeyHex: '#ff0000', lyricsFill: 'line' }))"); page.wait_for_timeout(700)
    n_kw = ev("document.querySelectorAll('#ly .ly .kw').length"); n_ly = ev("document.querySelectorAll('#ly .ly:not(.gap)').length")
    ok("главное слово выделено почти в каждой строке", n_kw >= n_ly - 1 and n_kw > 0, (n_kw, n_ly))
    # слово загорается только когда до него дошли: проверяем на строке, где главное слово не первое
    KW = """(async (fill) => {
      const [L, P] = await Promise.all([import('/static/js/lyrics.js'), import('/static/js/player.js')]);
      P.audio.pause();
      const i = L.LY.lines.findIndex((l, j) => j > 0 && l.kw > 0 && L.LY.lines[j + 1]);
      const l = L.LY.lines[i];
      const fc = (el) => el ? getComputedStyle(el).webkitTextFillColor + '|' + getComputedStyle(el).getPropertyValue('--lf') : null;
      const sel = fill === 'words' ? '.w.kw' : '.kw';
      const at = async (t) => { P.seek(t); await new Promise(r => setTimeout(r, 250)); const row = document.querySelector('#ly .ly[data-i="' + i + '"]'); return { now: row.classList.contains('now'), kw: fc(row.querySelector(sel)), next: fc(document.querySelector('#ly .ly[data-i="' + (i + 1) + '"] .kw')) }; };
      const before = await at(l.t + 0.03);
      const kwT = L.LY.lines[i].kwT ?? L.wordTimes(l, L.LY.lines[i + 1].t)[l.kw].t0;
      const after = await at(kwT + 0.08);
      P.seek(L.LY.lines[i + 1].t + 0.05); await new Promise(r => setTimeout(r, 250));
      const past = fc(document.querySelector('#ly .ly[data-i="' + i + '"] .kw'));
      return { i, before, after, past };
    })('%s')"""
    r = ev(KW % "line")
    ok("в будущей строке главное слово не выделено", r["before"]["next"] and "255, 0, 0" not in r["before"]["next"], r)
    ok("в текущей строке слово без цвета, пока до него не дошли", r["before"]["now"] and "255, 0, 0" not in r["before"]["kw"], r)
    ok("дошли до слова — оно загорелось выбранным цветом", "255, 0, 0" in r["after"]["kw"], r)
    ok("в спетой строке слово остаётся цветным", r["past"] and ("255, 0, 0" in r["past"] or "srgb 1 0 0" in r["past"]), r)
    ev("import('/static/js/settings.js').then(m => m.apply({ lyricsFill: 'words' }))"); page.wait_for_timeout(500)
    r = ev(KW % "words")
    ok("по словам: до своего момента слово обычное", "255, 0, 0" not in r["before"]["kw"], r)
    ok("по словам: спетое главное слово залито своим цветом", "#ff0000" in r["after"]["kw"] or "255, 0, 0" in r["after"]["kw"], r)
    ev("import('/static/js/settings.js').then(m => m.apply({ lyricsKeyColor: 'random', lyricsFill: 'line' }))"); page.wait_for_timeout(500)
    rnd = ev("[...document.querySelectorAll('#ly .kw')].slice(0, 6).map(e => e.style.getPropertyValue('--kwc'))")
    ok("случайный цвет: у строк разные яркие цвета", len(set(rnd)) >= 3 and all(c.startswith("hsl(") for c in rnd), rnd)
    ev("import('/static/js/lyrics.js').then(m => m.redraw())"); page.wait_for_timeout(300)
    ok("случайный цвет не меняется при перерисовке", ev("[...document.querySelectorAll('#ly .kw')].slice(0, 6).map(e => e.style.getPropertyValue('--kwc'))") == rnd)
    ev("import('/static/js/settings.js').then(m => m.apply({ lyricsKey: false, lyricsFill: 'words' }))"); page.wait_for_timeout(500)
    ok("выключили — выделения нет", ev("document.querySelectorAll('#ly .kw').length") == 0)

    print("Вид экрана «Сейчас играет» и новые визуализаторы")
    NPC = "import('/static/js/npcards.js').then(m => m.probe())"
    ev("Promise.all([%s, import('/static/js/store.js')]).then(([p, s]) => p.play(%d, [%d, %d]))" % (PL, A["id"], A["id"], tracks["Группа крови"]["id"]))
    cfg({"npLayout": "cards"}); page.wait_for_timeout(900)
    c = ev(NPC)
    ok("карточки: картинка и плеер видны, обложка классического вида спрятана", c["visible"] and c["title"] == "Neon Rain" and not page.locator("#np-cover").is_visible(), c)
    page.wait_for_timeout(600)
    ok("время в карточке идёт: прошло и осталось", ev(NPC)["time"] != "0:00" or ev(NPC)["left"].startswith("−"), ev(NPC))
    order = ev("(() => { const m = document.querySelector('.npc-mcard').getBoundingClientRect(), p = document.querySelector('.npc-player').getBoundingClientRect(); return m.top < p.top; })()")
    cfg({"npCardPos": "above"}); page.wait_for_timeout(500)
    order2 = ev("(() => { const m = document.querySelector('.npc-mcard').getBoundingClientRect(), p = document.querySelector('.npc-player').getBoundingClientRect(); return m.top < p.top; })()")
    ok("плеер под картинкой или над ней", order and not order2, (order, order2))
    page.locator(".npc-next").click(); page.wait_for_timeout(700)
    ok("кнопки карточки управляют плеером", ev(NPC)["title"] != "Neon Rain", ev(NPC))
    page.locator(".npc-prev").click(); page.wait_for_timeout(300); page.locator(".npc-prev").click(); page.wait_for_timeout(700)
    cfg({"npLayout": "solid", "npMediaPos": "bottom", "npCardStyle": "light"}); page.wait_for_timeout(700)
    ok("сплошная карточка: картинка снизу", ev(NPC)["pos"] == "after" and page.locator(".npc-acts").is_visible())
    page.screenshot(path=os.path.join(SHOTS, "n-08b-solid.png"))
    wid = call("GET", "/api/wallpapers")["items"][0]["id"]
    cfg({"npArt": "image", "npArtId": wid}); page.wait_for_timeout(700)
    ok("своя картинка вместо обложки", ("/api/wallpapers/" + wid) in ev(NPC)["img"], ev(NPC))
    cfg({"npLayout": "classic"}); page.wait_for_timeout(600)
    ok("и в классическом виде своя картинка на месте обложки", ev("document.querySelector('#np-cover img') && document.querySelector('#np-cover img').getAttribute('src')").endswith(wid))
    cfg({"npArt": "cover"}); page.wait_for_timeout(600)
    ok("вернули обложку трека", "/api/cover/" in (ev("document.querySelector('#np-cover img') && document.querySelector('#np-cover img').getAttribute('src')") or ""))
    for v in ("mirror", "area", "dots"):
        cfg({"viz": v}); page.wait_for_timeout(900)
        lit = ev("(() => { const c = document.getElementById('bars'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++; return n; })()")
        ok("визуализатор «%s» рисует" % v, lit > 50, lit)
    cfg({"viz": "bars", "npCardStyle": "glass"})
    ev("%s.then(p => p.play(%d, [%d]))" % (PL, A["id"], A["id"])); page.wait_for_timeout(400)

    print("Клип на фоне караоке")
    cfg({"clipOn": True}); page.wait_for_timeout(300)
    page.keyboard.press("Escape"); page.wait_for_timeout(400)
    page.keyboard.press("l"); page.wait_for_timeout(500)
    wait_jobs(); page.wait_for_timeout(2500)
    ev("%s.then(p => { p.seek(0.3); return p.audio.play(); })" % PL); page.wait_for_timeout(900)
    CL = "import('/static/js/clip.js').then(m => m.probe())"
    c = ev(CL)
    ok("клип найден и играет за обложкой", c["state"] == "ready" and c["ready"] and (c["playing"] or c["t"] > 0), c)
    ev("%s.then(p => { p.seek(1.5); return p.audio.play(); })" % PL); page.wait_for_timeout(1000)
    c = ev(CL); at = ev("%s.then(p => p.audio.currentTime)" % PL)
    ok("клип идёт в такт с треком", c["playing"] and abs(c["t"] - at) < 0.5, (c, at))
    page.screenshot(path=os.path.join(SHOTS, "n-08-clip.png"))
    ev("%s.then(p => p.audio.pause())" % PL); page.wait_for_timeout(500)
    ok("пауза трека — пауза клипа", not ev(CL)["playing"])
    cfg({"clipOn": False}); page.wait_for_timeout(400)
    ok("выключили — клипа нет", ev(CL)["src"] is None)

    print("Динамический островок")
    IS = "import('/static/js/island.js').then(m => m.probe())"
    ok("по умолчанию островка нет", ev(IS)["hidden"])
    cfg({"island": True}); page.wait_for_timeout(600)
    i = ev(IS)
    ok("в караоке — часы и дата", i["mode"] == "clock" and not i["hidden"] and ":" in i["text"] and "ноября" in i["text"] or "," in i["text"], i)
    r1 = page.locator("#island").bounding_box()
    ok("в караоке островок слева вверху, рядом с «Свернуть»", r1["x"] < 200 and r1["y"] < 40, r1)
    page.locator("#island").hover(); page.wait_for_timeout(500)
    sc = ev("getComputedStyle(document.getElementById('island')).scale")
    ok("при наведении немного увеличивается", sc not in ("none", "1") and 1.01 < float(sc) < 1.12, sc)
    page.screenshot(path=os.path.join(SHOTS, "n-09-island-clock.png"))
    page.keyboard.press("Escape"); page.wait_for_timeout(1200)
    i = ev(IS); r2 = page.locator("#island").bounding_box()
    ok("закрыли караоке — островок вверху по центру с треком", i["mode"] == "track" and abs(r2["x"] + r2["width"] / 2 - 680) < 6 and "Neon Rain" in i["text"], (i, r2))
    ev("location.hash = '#/library'"); page.wait_for_timeout(900)
    sb = page.locator("#search-box").bounding_box(); isl = page.locator("#island").bounding_box()
    ok("строка поиска заканчивается до островка", sb["x"] + sb["width"] <= isl["x"] - 8, (sb, isl))
    page.set_viewport_size({"width": 1000, "height": 860}); page.wait_for_timeout(900)
    sb = page.locator("#search-box").bounding_box(); isl = page.locator("#island").bounding_box()
    ok("и в узком окне тоже", sb["x"] + sb["width"] <= isl["x"] - 8, (sb, isl))
    page.set_viewport_size({"width": 1360, "height": 860}); page.wait_for_timeout(600)
    ev("%s.then(p => { p.audio.pause(); p.seek(1.7); })" % PL); page.wait_for_timeout(600)
    page.mouse.move(10, 400)
    page.locator("#island").click(); page.wait_for_timeout(900)
    i = ev(IS)
    ly = ev("[...document.querySelectorAll('#island .is-ly p')].map(p => p.textContent)")
    ok("нажатие раскрывает мини-текст: прошлая, текущая и следующая строки", i["expanded"] and ly[1] == "second line" and ly[0] == "first line" and ly[2] == "third line", ly)
    h_open = page.locator("#island").bounding_box()["height"]
    ok("раскрытый островок не сильно больше", 60 < h_open < 200, h_open)
    page.screenshot(path=os.path.join(SHOTS, "n-10-island-mini.png"))
    page.mouse.click(1000, 40); page.wait_for_timeout(700)
    ok("щелчок мимо сворачивает", not ev(IS)["expanded"])
    cfg({"islandClick": "karaoke"}); page.wait_for_timeout(300)
    page.locator("#island").click(); page.wait_for_timeout(900)
    ok("вариант «Открыть караоке»", ev("document.getElementById('np').classList.contains('open')"))
    page.keyboard.press("Escape"); page.wait_for_timeout(900)
    cfg({"islandMode": "line"}); page.wait_for_timeout(300)
    ev("%s.then(p => { p.seek(3.1); })" % PL); page.wait_for_timeout(700)
    cur = ev("document.querySelector('#island .is-cur') && document.querySelector('#island .is-cur').textContent")
    ok("вид «Только текущая строка»: обложка, название и строка", cur == "third line" and page.locator("#island .is-cover").count() == 1, cur)
    page.screenshot(path=os.path.join(SHOTS, "n-11-island-line.png"))
    cfg({"islandMode": "line"}); page.wait_for_timeout(200)
    page.screenshot(path=os.path.join(SHOTS, "n-11b-island-line.png"))
    cfg({"islandPosMain": "bc", "islandColor": "custom", "islandHex": "#ffd23f", "islandMode": "expand"}); page.wait_for_timeout(900)
    r3 = page.locator("#island").bounding_box(); bar = page.locator("#bar").bounding_box()
    look = ev("(() => { const s = getComputedStyle(document.getElementById('island')); return [s.backgroundColor, s.color]; })()")
    ok("островок можно поставить снизу над плеером", r3["y"] + r3["height"] < bar["y"] and r3["y"] + r3["height"] > bar["y"] - 40, (r3, bar))
    ok("свой цвет островка, текст сам становится тёмным на светлом", look == ["rgb(255, 210, 63)", "rgb(17, 17, 20)"], look)
    ok("полоска прогресса", ev("parseFloat(getComputedStyle(document.getElementById('island')).getPropertyValue('--is-p'))") > 0)
    page.screenshot(path=os.path.join(SHOTS, "n-11c-island-bottom.png"))
    cfg({"islandPosMain": "tc", "islandColor": "black"})
    cfg({"islandMain": False}); page.wait_for_timeout(500)
    ok("на главном экране можно выключить", ev(IS)["hidden"])
    cfg({"island": False, "islandMain": True, "islandMode": "expand", "islandClick": "mini"})

    print("Время: длительность или сколько осталось")
    page.click("#t-dur"); page.wait_for_timeout(300)
    ok("нажатие на время показывает, сколько осталось", page.inner_text("#t-dur").startswith("−"), page.inner_text("#t-dur"))
    page.click("#t-dur"); page.wait_for_timeout(300)
    ok("и обратно — длительность", not page.inner_text("#t-dur").startswith("−"))

    print("Верхняя панель")
    cfg({"island": True, "sbTime": True, "sbWeekday": "long", "sbDate": "mid", "sbTimeFmt": "12", "sbWifi": True, "islandMain": True}); page.keyboard.press("l"); page.wait_for_timeout(900)
    txt = page.inner_text("#island")
    ok("панель: время в 12-часовом формате, день недели полностью, короткая дата", ("AM" in txt or "PM" in txt) and page.evaluate("new Date().toLocaleDateString('ru-RU', { month: 'short' }).replace('.', '')") in txt and any(d in txt for d in ("понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье")), txt)
    ok("значок сети", page.locator("#island .sb-net svg").count() == 1)
    cfg({"sbTime": False, "sbWeekday": "off", "sbWifi": False}); page.wait_for_timeout(500)
    txt2 = page.inner_text("#island")
    ok("лишнее убирается", ":" not in txt2 and page.locator("#island .sb-net:not([hidden])").count() == 0, txt2)
    cfg({"sbBg": False}); page.wait_for_timeout(400)
    ok("панель без фона", "plain" in page.get_attribute("#island", "class"))
    cfg({"island": False, "sbTime": True, "sbWeekday": "short", "sbDate": "long", "sbTimeFmt": "24", "sbWifi": True, "sbBg": True})
    page.keyboard.press("Escape"); page.wait_for_timeout(500)

    print("Плавная пауза")
    cfg({"fadePause": True}); page.wait_for_timeout(200)
    ev("%s.then(p => p.audio.play())" % PL); page.wait_for_timeout(500)
    ev("%s.then(p => p.toggle())" % PL); page.wait_for_timeout(80)
    mid = ev("%s.then(p => [p.audio.paused, p.P.fade])" % PL)
    page.wait_for_timeout(450)
    end = ev("%s.then(p => p.audio.paused)" % PL)
    ok("звук сначала затихает, потом пауза", mid[0] is False and 0 < mid[1] < 1 and end is True, (mid, end))
    cfg({"fadePause": False})

    print("Моя волна: настройки")
    open_tab("wave")
    page.locator(".s-btns .btn", has_text="Забыть прослушанное").click(); page.wait_for_timeout(600)
    ok("прослушанное забыто", page.locator(".toast", has_text="Забыто треков").count() >= 1)
    close_settings()

    print("Переход между разделами настроек")
    open_tab("look"); page.wait_for_timeout(500)
    PILL = "(() => { const p = document.querySelector('.s-pill'), r = p.getBoundingClientRect(), t = document.querySelector('.s-tab.on').getBoundingClientRect(); return { y: Math.round(r.top), h: Math.round(r.height), tab: Math.round(t.top), op: getComputedStyle(p).opacity, tabBg: getComputedStyle(document.querySelector('.s-tab.on')).backgroundImage + getComputedStyle(document.querySelector('.s-tab.on')).backgroundColor }; })()"
    a = ev(PILL)
    ok("подложка стоит под выбранным разделом", abs(a["y"] - a["tab"]) <= 1 and a["h"] > 20 and a["op"] == "1", a)
    page.locator('.s-tab[data-k="lyrics"]').click(); page.wait_for_timeout(110)
    mid = ev(PILL)
    page.wait_for_timeout(600)
    b = ev(PILL)
    ok("при переключении подложка едет, а не гаснет", a["y"] < mid["y"] < b["y"] and mid["op"] == "1", (a, mid, b))
    ok("и встаёт под новым разделом", abs(b["y"] - b["tab"]) <= 1, b)
    page.locator(".s-search input").fill("цвет"); page.wait_for_timeout(500)
    ok("в поиске подложка прячется", ev(PILL.replace("document.querySelector('.s-tab.on')", "document.querySelector('.s-tab')"))["op"] == "0")
    page.locator(".s-search input").fill(""); page.wait_for_timeout(500)
    ok("очистили поиск — подложка вернулась", ev(PILL)["op"] == "1")
    close_settings()

    print("Переезжающая подложка: боковая панель и смена песни")
    G = "(sel) => { const p = document.querySelector(sel); if (!p) return null; const r = p.getBoundingClientRect(); return { y: Math.round(r.top), h: Math.round(r.height), op: getComputedStyle(p).opacity }; }"
    page.evaluate("location.hash = '#/library'"); page.wait_for_timeout(900)
    a = page.evaluate(G, "#nav > .glide")
    on = page.evaluate("(() => { const r = document.querySelector('#nav .nav-item.on').getBoundingClientRect(); return Math.round(r.top); })()")
    ok("в боковой панели подложка стоит под открытым разделом", a and a["op"] == "1" and abs(a["y"] - on) <= 1, (a, on))
    page.evaluate("location.hash = '#/favs'"); page.wait_for_timeout(120)
    mid = page.evaluate(G, "#nav > .glide"); page.wait_for_timeout(600)
    b = page.evaluate(G, "#nav > .glide")
    ok("при переходе подложка едет по панели, а не мигает", a["y"] < mid["y"] < b["y"] and mid["op"] == "1", (a, mid, b))
    ok("фон самого пункта не рисуется поверх", page.evaluate("getComputedStyle(document.querySelector('#nav .nav-item.on')).backgroundImage === 'none' && getComputedStyle(document.querySelector('#nav .nav-item.on')).backgroundColor === 'rgba(0, 0, 0, 0)'"))
    page.evaluate("location.hash = '#/library'"); page.wait_for_timeout(900)
    page.evaluate("import('/static/js/player.js').then(m => { const ids = [...document.querySelectorAll('.vlist .row')].slice(0, 4).map(r => +r.dataset.id); m.play(ids[0], ids); m.audio.pause(); })"); page.wait_for_timeout(900)
    r0 = page.evaluate(G, ".vlist > .glide")
    row0 = page.evaluate("Math.round(document.querySelector('.vlist .row.cur').getBoundingClientRect().top)")
    ok("в списке подложка стоит под играющей песней", r0 and r0["op"] == "1" and abs(r0["y"] - row0) <= 1, (r0, row0))
    page.evaluate("import('/static/js/player.js').then(m => { m.next(); m.audio.pause(); })"); page.wait_for_timeout(110)
    rm = page.evaluate(G, ".vlist > .glide"); page.wait_for_timeout(700)
    r1 = page.evaluate(G, ".vlist > .glide")
    row1 = page.evaluate("Math.round(document.querySelector('.vlist .row.cur').getBoundingClientRect().top)")
    ok("следующая песня: подложка переезжает на новую строку", r0["y"] < rm["y"] < r1["y"] and abs(r1["y"] - row1) <= 1 and rm["op"] == "1", (r0, rm, r1, row1))

    print("Батарея на верхней панели")
    # ноутбук на зарядке со 100% сообщает то же, что компьютер без батареи: значок всё равно должен быть
    c2 = br.new_context(viewport={"width": 1360, "height": 860})
    c2.add_init_script("navigator.getBattery = () => Promise.resolve({ charging: true, level: 1, chargingTime: 0, dischargingTime: Infinity, addEventListener() {} });")
    p2 = c2.new_page(); p2.goto(URL + "/"); p2.wait_for_selector(".home", timeout=10000); p2.wait_for_timeout(800)
    p2.evaluate("import('/static/js/settings.js').then(m => m.apply({ island: true, sbBattery: true, sbBatteryPct: true }))")
    p2.evaluate("Promise.all([import('/static/js/player.js'), import('/static/js/store.js')]).then(([p, s]) => p.play(s.S.tracks[0].id, [s.S.tracks[0].id]))")
    p2.wait_for_timeout(600); p2.keyboard.press("l"); p2.wait_for_timeout(1200)
    ok("батарея видна и у заряженного ноутбука на зарядке", p2.locator("#island .sb-bat:not([hidden]) svg").count() == 1 and "100%" in p2.inner_text("#island .sb-bat"), p2.inner_text("#island"))
    p2.screenshot(path=os.path.join(SHOTS, "n-13-battery.png"))
    c2.close()

    page.set_viewport_size({"width": 420, "height": 860}); page.wait_for_timeout(400)
    page.locator(".nav-item[data-route=wave]").evaluate("el => el.click()"); page.wait_for_timeout(900)
    page.screenshot(path=os.path.join(SHOTS, "n-12-mobile-wave.png"))
    br.close()

bad = [p for p in problems if "status of 4" not in p]
print()
if bad:
    print("ПРОБЛЕМЫ:")
    for p in bad:
        print("  -", p)
    sys.exit(1)
print("НОВОЕ ОК. Снимки: " + SHOTS)
