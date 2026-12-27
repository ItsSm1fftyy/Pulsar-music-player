"""Проверка интерфейса в настоящем браузере: python tests/ui_smoke.py [папка_для_скриншотов]
Поднимает сервер на заглушках SoundCloud/LRCLIB, наполняет библиотеку, проходит по экранам и сохраняет снимки."""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tests"))
SHOTS = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="pulsar-shots-")
os.makedirs(SHOTS, exist_ok=True)

tmp = tempfile.mkdtemp(prefix="pulsar-ui-")
import mock_services as ms  # noqa: E402

fix = ms.make_fixtures(os.path.join(tmp, "fix"))
base, _ = ms.start()
os.environ.update(PULSAR_DATA=os.path.join(tmp, "data"), PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base, PULSAR_OVH=base,
                  PULSAR_YTDLP='"%s" "%s"' % (sys.executable, os.path.join(ROOT, "tests", "fake_ytdlp.py")), FAKE_TONE=fix["tone"], FAKE_CLIP=fix["clip"])
from pulsar import app  # noqa: E402

srv = app.create_server(0)
URL = "http://127.0.0.1:%d" % srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()


def call(method, path, body=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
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


for sid, title in (("1001", "Neon Rain"), ("1003", "Группа крови")):
    call("POST", "/api/sc/add", {"sc_id": sid, "title": title})
wait_jobs()
call("POST", "/api/sc/import", {"url": "https://soundcloud.com/aria-vale/sets/my-set"})
wait_jobs()
local = os.path.join(tmp, "Some Band - Local Song.mp3")
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", fix["tone"], "-i", fix["big"], "-map", "0", "-map", "1", "-c", "copy", "-id3v2_version", "3",
                "-metadata", "title=Local Song", "-metadata", "artist=Some Band", local], check=True)
with open(local, "rb") as f:
    call("POST", "/api/upload?name=" + urllib.parse.quote(os.path.basename(local)), raw=f.read())
wait_jobs()

from playwright.sync_api import sync_playwright  # noqa: E402

problems = []
with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
    ctx = br.new_context(viewport={"width": 1360, "height": 860}, device_scale_factor=1)
    page = ctx.new_page()
    page.on("console", lambda m: problems.append("console." + m.type + ": " + m.text) if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: problems.append("pageerror: " + str(e)))
    page.on("requestfailed", lambda r: problems.append("requestfailed: " + r.url))
    page.on("response", lambda r: problems.append("http %d: %s" % (r.status, r.url)) if r.status >= 400 else None)

    def shot(name):
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))
        print("  снимок:", name)

    def ok(name, cond, extra=""):
        print(("  ok   " if cond else "  FAIL ") + name + ((" — " + str(extra)) if (extra and not cond) else ""))
        if not cond:
            problems.append("check failed: " + name)

    page.goto(URL + "/")
    page.wait_for_selector(".row", timeout=10000)
    page.wait_for_timeout(900)
    ok("список треков отрисован", page.locator(".row").count() >= 5, page.locator(".row").count())
    ok("счётчик плейлистов на панели", page.locator('.nav-item[data-route="playlists"] .count').inner_text().strip() == "1")
    ok("главная: разделы над списком", page.locator(".home .h-sec-head").count() >= 2)
    shot("01-library")

    page.locator(".row", has_text="Neon Rain").first.click()
    page.wait_for_timeout(1500)
    t = page.evaluate("import('/static/js/player.js').then(m => [m.audio.currentTime, m.audio.paused])")
    ok("воспроизведение идёт", t[0] > 0.3 and not t[1], t)
    ok("в панели название трека", page.locator("#bar-txt b").inner_text() != "Ничего не играет")
    ok("кнопка play показывает паузу", page.evaluate("document.body.classList.contains('playing')"))

    # громкость: нижняя половина ползунка должна быть по-настоящему тихой
    def vol_at(pos):
        page.evaluate("p => { const v = document.getElementById('vol'); v.value = p; v.dispatchEvent(new Event('input')); }", pos)
        page.wait_for_timeout(150)  # громкость в звуковом графе меняется плавно, за ~15 мс
        # итоговая громкость: при звуковом графе (полоски под бит, эквалайзер) её задаёт граф, а audio.volume = 1
        return page.evaluate("Promise.all([import('/static/js/player.js'), import('/static/js/audiofx.js')]).then(([m, f]) => { const g = f.FX.state === 'ready' ? f.probe().master : 1; return m.audio.volume * g; })")
    v50, v20 = vol_at(50), vol_at(20)
    ok("громкость 50% ползунка ≈ 12% амплитуды", abs(v50 - 0.125) < 0.01, v50)
    ok("громкость 20% ползунка тише 1% амплитуды", v20 < 0.01, v20)
    page.keyboard.press("ArrowDown")
    page.wait_for_timeout(150)
    ok("стрелка вниз делает тише", page.evaluate("Promise.all([import('/static/js/player.js'), import('/static/js/audiofx.js')]).then(([m, f]) => { const g = f.FX.state === 'ready' ? f.probe().master : 1; return m.audio.volume * g; })") < v20)
    vol_at(80)
    page.keyboard.press("l")
    page.wait_for_timeout(1200)
    ok("экран «Сейчас играет» открыт", page.evaluate("document.getElementById('np').classList.contains('open')"))
    shot("02-now-playing")
    n = page.locator("#ly .ly").count()
    ok("строки текста показаны", n >= 2, n)
    ok("активная строка подсвечена", page.locator("#ly .ly.now").count() <= 1)
    page.keyboard.press("Escape")

    page.keyboard.press("Control+,")
    page.wait_for_timeout(700)
    shot("03-settings-look")
    page.locator('.s-tab[data-k="lyrics"]').click(); page.wait_for_timeout(400); shot("04-settings-lyrics")
    page.locator('.s-tab[data-k="sys"]').click(); page.wait_for_timeout(600); shot("05-settings-system")
    kv = page.locator(".kv").first.inner_text()
    ok("в «Системе» есть память сервера", "МБ" in kv, kv[:80])
    page.wait_for_selector("text=Браузер для окна", timeout=5000)
    labels = page.locator(".s-body .seg button").all_inner_texts()
    ok("в «Системе» есть выбор браузера (Авто и найденные)", "Авто" in labels and len(labels) >= 1, labels)
    page.locator('.s-body .seg button[data-v="auto"]').click(); page.wait_for_timeout(200)
    page.locator('.s-body .seg button:not([data-v="auto"])').first.click(); page.wait_for_timeout(1200)
    chosen = page.locator('.s-body .seg button.on').get_attribute("data-v")
    ok("выбор браузера запоминается на сервере", call("GET", "/api/state")["settings"].get("browser") == chosen, chosen)
    page.locator('.s-body .seg button[data-v="auto"]').click(); page.wait_for_timeout(200)
    page.locator('.s-tab[data-k="look"]').click(); page.wait_for_timeout(300)
    page.locator('.sw[data-k="lagoon"]').click(); page.wait_for_timeout(1000)
    ok("тема переключилась", page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()") == "#06161a")
    saved = call("GET", "/api/state")["settings"]
    ok("настройки сохранены на сервере", saved.get("theme") == "lagoon", saved)
    page.keyboard.press("Escape")

    page.locator('.nav-item[data-route="sc"]').click()
    page.wait_for_selector("#sc-q")
    page.fill("#sc-q", "neon")
    page.keyboard.press("Enter")
    page.wait_for_selector(".sc-row", timeout=8000)
    page.wait_for_timeout(600)
    ok("поиск SoundCloud показывает результаты", page.locator(".sc-row").count() >= 1)
    shot("06-soundcloud")
    page.fill("#sc-q", "https://soundcloud.com/aria-vale/sets/my-set")
    page.keyboard.press("Enter")
    page.wait_for_selector(".pl-card", timeout=8000)
    ok("ссылка на плейлист распознана", "трек" in page.locator(".pl-card").inner_text())
    shot("07-playlist-lookup")

    page.locator('.nav-item[data-route="playlists"]').click()
    page.wait_for_selector(".pl-grid", timeout=5000)
    ok("раздел плейлистов: +, лайки, импорт и свой плейлист", page.locator(".pl-tile").count() == 4, page.locator(".pl-tile").count())
    shot("08a-playlists")
    page.locator(".pl-tile").nth(3).click()
    page.wait_for_selector(".row", timeout=5000)
    page.wait_for_timeout(500)
    shot("08-playlist")

    page.set_viewport_size({"width": 390, "height": 820})
    page.evaluate("location.hash='#/library'")
    page.wait_for_timeout(700)
    shot("09-mobile")
    ov = page.evaluate("[document.documentElement.scrollWidth - innerWidth, document.getElementById('bar').getBoundingClientRect().bottom - innerHeight]")
    ok("мобильная версия: нет горизонтальной прокрутки", ov[0] <= 0, ov)
    ok("мобильная версия: панель плеера внутри окна", ov[1] <= 1, ov)
    br.close()

bad = [p for p in problems if not p.startswith("console.warning")]
print()
if bad:
    print("ПРОБЛЕМЫ:")
    for p in bad:
        print("  -", p)
    sys.exit(1)
print("ИНТЕРФЕЙС ОК. Снимки: " + SHOTS)
