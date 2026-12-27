"""Проверка в настоящем браузере: подсветка по словам, подгонка текста, выбор версии текста,
эквалайзер, визуализатор при тихой громкости и скорость отдельных треков.  python tests/ui_fx.py [папка_снимков]"""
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
SHOTS = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="pulsar-fx-")
os.makedirs(SHOTS, exist_ok=True)

tmp = tempfile.mkdtemp(prefix="pulsar-uifx-")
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


for sid, title in (("1001", "Neon Rain"), ("1003", "Группа крови")):
    call("POST", "/api/sc/add", {"sc_id": sid, "title": title})
wait_jobs()
tracks = {t["title"]: t for t in call("GET", "/api/state")["tracks"]}
A, B = tracks["Neon Rain"], tracks["Группа крови"]
call("PUT", "/api/lyrics/%d" % A["id"], {"text": "[00:00.50] one two three four five six\n[00:03.50] next line here\n[00:05.50] end"})

from playwright.sync_api import sync_playwright  # noqa: E402

problems = []
PL = "import('/static/js/player.js')"
LYM = "import('/static/js/lyrics.js')"
FXM = "import('/static/js/audiofx.js')"

with sync_playwright() as pw:
    br = pw.chromium.launch()  # без флага автозапуска: как в браузере с обычными правилами
    ctx = br.new_context(viewport={"width": 1360, "height": 860}, device_scale_factor=1)
    page = ctx.new_page()
    # ошибки 400 от /link ожидаемы: тесты намеренно отправляют чужой адрес; сами запросы ниже всё равно учитываются по адресу
    page.on("console", lambda m: problems.append("console." + m.type + ": " + m.text) if m.type in ("error", "warning") and "status of 400" not in m.text else None)
    page.on("pageerror", lambda e: problems.append("pageerror: " + str(e)))
    page.on("response", lambda r: problems.append("http %d: %s" % (r.status, r.url)) if r.status >= 400 and not (r.status == 400 and r.url.endswith("/link")) else None)

    def ok(name, cond, extra=""):
        print(("  ok   " if cond else "  FAIL ") + name + ((" — " + str(extra)[:300]) if (extra != "" and not cond) else ""))
        if not cond:
            problems.append("check failed: " + name)

    def ev(js):
        return page.evaluate(js)

    def probe():
        return ev("%s.then(m => m.probe())" % FXM)

    page.goto(URL + "/")
    page.wait_for_selector(".row", timeout=10000)
    page.locator(".row", has_text="Neon Rain").first.click()
    page.wait_for_timeout(900)

    print("Оптимизация отрисовки")
    st = ev("""({ cv: !!document.getElementById('ambient-cv'), w: document.getElementById('ambient-cv').width, vis: getComputedStyle(document.querySelector('.blob')).visibility,
               play: getComputedStyle(document.querySelector('.blob')).animationPlayState })""")
    ok("фон рисуется на маленьком холсте, CSS-пятна не рисуются и не анимируются", st["cv"] and st["w"] <= 1360 / 8 + 1 and st["vis"] == "hidden" and st["play"] == "paused", st)
    ev("(() => { window.__p = 0; new MutationObserver(() => window.__p++).observe(document.getElementById('seek'), { attributes: true, attributeFilter: ['style'] }); })()")
    t_a = ev("%s.then(m => m.audio.play().then(() => m.audio.currentTime))" % PL); page.wait_for_timeout(2000)
    r = ev("%s.then(m => { m.audio.pause(); return [m.audio.currentTime, m.audio.duration, document.getElementById('seek').getBoundingClientRect().width]; })" % PL)
    moved = (r[0] - t_a) / r[1] * r[2]
    ok("полоса прогресса перерисовывается, только когда сдвинулась на пиксель", 0 < ev("window.__p") <= moved + 4, [ev("window.__p"), moved])
    ev("%s.then(m => { m.seek(0); return m.audio.play(); })" % PL); page.wait_for_timeout(600)
    print("Визуализатор при тихой громкости")
    page.keyboard.press("l"); page.wait_for_timeout(500)
    ev("document.getElementById('vol').value = 20; document.getElementById('vol').dispatchEvent(new Event('input'))")
    page.wait_for_timeout(1800)
    p = probe()
    ok("аудиограф построен без флага автозапуска", p.get("state") == "ready" and p.get("ctx") == "running", p)
    ok("громкость идёт через граф, элемент на полной", abs(p.get("master", 0) - 0.008) < 0.002 and ev("%s.then(m => m.audio.volume)" % PL) == 1, p)
    top = ev("""(() => { const c = document.getElementById('bars'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 10) return c.height - y; return 0; })()""")
    ok("столбики заметно выросли при громкости 20% (высота, пикс.)", top > 40, top)
    ok("подсказка об ошибке не показана", ev("document.getElementById('viz-note').hidden"))
    st = ev("({ np: getComputedStyle(document.getElementById('np')).backdropFilter, app: getComputedStyle(document.getElementById('app')).filter, open: document.body.classList.contains('np-open') })")
    ok("под открытым экраном размыта сама библиотека, а не каждый кадр заново", st["open"] and st["np"] == "none" and st["app"].startswith("blur"), st)
    ok("анимации библиотеки под экраном на паузе", ev("getComputedStyle(document.querySelector('.mark i')).animationPlayState") == "paused")
    page.screenshot(path=os.path.join(SHOTS, "fx-01-viz-quiet.png"))
    ev("%s.then(m => { m.audio.pause(); })" % PL)

    print("Подсветка текста по словам")
    page.wait_for_timeout(300)
    ev("%s.then(m => m.seek(1.6))" % PL); page.wait_for_timeout(300)
    n_split = page.locator("#ly .ly.now.split").count()
    classes = ev("[...document.querySelectorAll('#ly .ly.now.split .w')].map(s => s.className)")
    ok("активная строка разбита на слова", n_split == 1 and len(classes) == 6, classes)
    lit = [c for c in classes if c in ("w on", "w now")]
    ok("в середине строки горят не все слова", 0 < len(lit) < 6, classes)
    fill = ev("[...document.querySelectorAll('#ly .ly.now.split .w')].map(sp => parseFloat(getComputedStyle(sp).getPropertyValue('--p')) || 0)")
    on_f = [f for f, c in zip(fill, classes) if c == "w on"]
    off_f = [f for f, c in zip(fill, classes) if c == "w"]
    ok("прошедшие слова залиты, будущие нет (по доле заливки)", on_f and off_f and min(on_f) == 100 and max(off_f) == 0, [fill, classes])
    ok("слова загораются по порядку (нет «дыр»)", classes == sorted(classes, key=lambda c: {"w on": 0, "w now": 1, "w": 2}[c]), classes)
    ev("%s.then(m => m.seek(3.3))" % PL); page.wait_for_timeout(300)
    classes = ev("[...document.querySelectorAll('#ly .ly.now.split .w')].map(s => s.className)")
    ok("к концу строки горят почти все слова", classes.count("w on") + classes.count("w now") >= 5, classes)
    ev("%s.then(m => m.seek(4.0))" % PL); page.wait_for_timeout(300)
    ok("следующая строка тоже по словам", ev("document.querySelector('#ly .ly.now.split') && document.querySelector('#ly .ly.now.split').textContent") == "next line here")
    ok("прошлая строка снова обычный текст", ev("document.querySelectorAll('#ly .ly.past .w').length") == 0)
    ev("%s.then(m => m.seek(0.1))" % PL); page.wait_for_timeout(300)
    ok("до первой строки ничего не подсвечено", page.locator("#ly .ly.now").count() == 0)
    ev("%s.then(m => m.seek(1.6))" % PL); page.wait_for_timeout(300)
    page.screenshot(path=os.path.join(SHOTS, "fx-02-words.png"))
    words = ev("%s.then(m => m.wordTimes({ t: 0, text: 'one two three four' }, 4))" % LYM)
    ok("оценка времени слов: по порядку и в пределах строки", all(words[i]["t0"] < words[i + 1]["t0"] for i in range(3)) and words[-1]["t1"] <= 4 * 0.94 + 1e-6, words)
    words = ev("%s.then(m => m.wordTimes({ t: 0, text: 'one two three four' }, 60))" % LYM)
    ok("перед длинным проигрышем строка не растягивается на всю паузу", words[-1]["t1"] < 8, words[-1])
    words = ev("%s.then(m => m.wordTimes({ t: 0, text: 'ab', words: [{ t: 1, text: 'Hel' }, { t: 1.5, text: 'lo ' }] }, 3))" % LYM)
    ok("метки слов из расширенного LRC используются как есть", [w["t0"] for w in words] == [1, 1.5] and words[1]["t1"] == 3.0 or words[1]["t1"] <= 3.0, words)
    enh = ev("%s.then(m => m.parseLRC('[00:01.00]<00:01.00>Hel<00:01.50>lo wor<00:02.00>ld'))" % LYM)
    ok("расширенный LRC разбирается", len(enh["lines"]) == 1 and [w["text"] for w in enh["lines"][0]["words"]] == ["Hel", "lo wor", "ld"] and enh["lines"][0]["text"] == "Hello world", enh)

    page.keyboard.press("Control+,"); page.wait_for_timeout(500)
    page.locator('.s-tab[data-k="lyrics"]').click(); page.wait_for_timeout(300)
    page.locator('.s-body .seg button[data-v="line"]').click(); page.wait_for_timeout(500)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    ok("режим «плавно по строке»: слов нет, полоса идёт", page.locator("#ly .ly.now.split").count() == 0 and ev("document.querySelector('#ly .ly.now') && document.querySelector('#ly .ly.now').style.getPropertyValue('--p') !== ''"))
    page.keyboard.press("Control+,"); page.wait_for_timeout(400)
    page.locator('.s-tab[data-k="lyrics"]').click(); page.wait_for_timeout(200)
    page.locator('.s-body .seg button[data-v="words"]').click(); page.wait_for_timeout(400)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    ok("режим по словам включается обратно сразу", page.locator("#ly .ly.now.split").count() == 1)

    print("Положение строк и анимация текста")
    CENTER = """(sel) => { const v = document.getElementById('ly-view').getBoundingClientRect(), n = document.querySelector(sel); if (!n) return null;
      const r = n.getBoundingClientRect(); return Math.round(((r.top + r.height / 2) - v.top) / v.height * 100); }"""
    ev("%s.then(m => m.seek(0.1))" % PL); page.wait_for_timeout(1300)
    c = ev("(%s)('#ly .ly[data-i=\"0\"]')" % CENTER)
    ok("до начала песни первая строка стоит на рабочей линии, а не в затемнении", c is not None and 35 <= c <= 45, c)
    ev("%s.then(m => m.seek(0.9))" % PL); page.wait_for_timeout(1300)
    c = ev("(%s)('#ly .ly.now')" % CENTER)
    ok("первая строка во время пения тоже на рабочей линии (40%)", c is not None and 35 <= c <= 45, c)
    ev("%s.then(m => m.seek(5.8))" % PL); page.wait_for_timeout(1300)
    c = ev("(%s)('#ly .ly.now')" % CENTER)
    ok("последняя строка на рабочей линии", c is not None and 35 <= c <= 45, c)
    ok("плашка о версии текста не уезжает вместе со строками", ev("document.getElementById('ly').querySelector('.ly-badge')") is None)
    ev("%s.then(m => m.seek(1.6))" % PL); page.wait_for_timeout(1200)

    ev("%s.then(m => m.replay())" % LYM)
    page.wait_for_timeout(60)
    st = ev("""(() => { const els = [...document.querySelectorAll('#ly .ly')];
      return { enter: document.getElementById('ly').classList.contains('enter'), names: [...new Set(els.map(e => getComputedStyle(e).animationName))],
        delays: els.map(e => parseFloat(getComputedStyle(e).animationDelay)), lastOpacity: +getComputedStyle(els[els.length - 1]).opacity }; })()""")
    ok("волна появления запущена: у строк разные задержки", st["enter"] and st["names"] == ["lyEnterFlow"] and len(set(st["delays"])) > 1 and st["delays"] == sorted(st["delays"]), st)
    ok("последняя строка ещё не показана, пока очередь не дошла", st["lastOpacity"] < 0.5, st)
    page.screenshot(path=os.path.join(SHOTS, "fx-02b-lyrics-enter.png"))
    page.wait_for_timeout(2400)
    st = ev("""(() => { const els = [...document.querySelectorAll('#ly .ly')];
      return { enter: document.getElementById('ly').classList.contains('enter'), running: document.getAnimations().filter(a => a.animationName && a.animationName.startsWith('lyEnter')).length,
        opac: els.map(e => +getComputedStyle(e).opacity) }; })()""")
    ok("после появления класс снят, строки видны полностью", not st["enter"] and st["running"] == 0 and min(st["opac"]) > 0.99, st)
    c = ev("(%s)('#ly .ly.now')" % CENTER)
    ok("после волны строка на месте (нет скачка)", c is not None and 35 <= c <= 45, c)

    ev("%s.then(m => m.seek(3.8))" % PL); page.wait_for_timeout(80)
    st = ev("""(() => { const n = document.querySelector('#ly .ly.now'); return { cls: n.className, anim: getComputedStyle(n).animationName, i: n.dataset.i }; })()""")
    ok("новая строка загорается с анимацией", st["i"] == "1" and " a" in " " + st["cls"] and st["anim"] == "lyNowFlow", st)
    page.wait_for_timeout(1100)
    ev("%s.then(m => m.forceSync())" % LYM); page.wait_for_timeout(60)
    ok("обновление (например, смена настроек) не запускает анимацию заново",
       ev("document.querySelector('#ly .ly.now').getAnimations().filter(a => a.animationName === 'lyNowFlow').length") == 0)
    ev("%s.then(m => m.seek(1.6))" % PL); page.wait_for_timeout(900)
    w = ev("""(() => { const n = document.querySelector('#ly .ly.now.split .w.now'); if (!n) return null; const cs = getComputedStyle(n); return { d: cs.display, t: cs.transform }; })()""")
    ok("поющееся слово приподнято, слова — inline-block", w and w["d"] == "inline-block" and w["t"] != "none", w)
    ok("пробелы между словами на месте", ev("document.querySelector('#ly .ly.now.split').textContent") == "one two three four five six")
    st = ev("""[...document.querySelectorAll('#ly .ly.now.split .w')].map((w) => { const cs = getComputedStyle(w); return [w.className, cs.color, cs.backgroundImage.slice(0, 15), cs.transitionProperty]; })""")
    ok("все слова строки закрашиваются одинаково (без переключения цвета, из-за которого слова мерцали)",
       all(x[1] == "rgba(0, 0, 0, 0)" and x[2].startswith("linear-gradient") and "color" not in x[3] for x in st), st)
    p_on = ev("[...document.querySelectorAll('#ly .ly.now.split .w.on')].map((w) => getComputedStyle(w).getPropertyValue('--p').trim())")
    ok("спетые слова залиты полностью", p_on and all(v == "100%" for v in p_on), p_on)
    page.screenshot(path=os.path.join(SHOTS, "fx-02c-lyrics-word-lift.png"))

    page.keyboard.press("Control+,"); page.wait_for_timeout(500)
    page.locator('.s-tab[data-k="lyrics"]').click(); page.wait_for_timeout(300)
    ANIM = page.locator('.s-row', has_text='Анимация текста')
    ANIM.locator('.seg button[data-v="pop"]').click(); page.wait_for_timeout(150)
    st = ev("({ mode: document.body.dataset.lyanim, enter: document.getElementById('ly').classList.contains('enter'), name: getComputedStyle(document.querySelector('#ly .ly')).animationName })")
    ok("режим «Живая»: выбран и сразу показан", st["mode"] == "pop" and st["enter"] and st["name"] == "lyEnterPop", st)
    page.wait_for_timeout(2300)
    ANIM.locator('.seg button[data-v="fade"]').click(); page.wait_for_timeout(150)
    ok("режим «Спокойная»: только проявление", ev("getComputedStyle(document.querySelector('#ly .ly')).animationName") == "lyEnterFade")
    page.wait_for_timeout(2300)
    ANIM.locator('.seg button[data-v="off"]').click(); page.wait_for_timeout(150)
    ok("режим «Выкл»: волны нет, текст на месте", ev("document.body.dataset.lyanim") == "off" and not ev("document.getElementById('ly').classList.contains('enter')"))
    ev("%s.then(m => m.seek(3.8))" % PL); page.wait_for_timeout(100)
    ok("в режиме «Выкл» строка загорается без анимации", ev("getComputedStyle(document.querySelector('#ly .ly.now')).animationName") == "none")
    ANIM.locator('.seg button[data-v="flow"]').click(); page.wait_for_timeout(700)
    ok("выбор сохраняется на сервере", call("GET", "/api/state")["settings"].get("lyricsAnim") == "flow")
    ev("document.documentElement.dataset.anim = 'off'"); ev("%s.then(m => m.replay())" % LYM); page.wait_for_timeout(100)
    ok("общий выключатель анимаций отключает и текст", ev("getComputedStyle(document.querySelector('#ly .ly')).animationName") == "none")
    ev("document.documentElement.dataset.anim = 'full'")
    ev("import('/static/js/theme.js').then(m => m.applySettings({ ...m.current(), lowRam: true }))")
    ok("экономный режим: вместо движения только проявление", ev("document.body.dataset.lyanim") == "fade")
    ev("import('/static/js/theme.js').then(m => m.applySettings({ ...m.current(), lowRam: false }))")
    ok("после выхода из экономного режима анимация прежняя", ev("document.body.dataset.lyanim") == "flow")
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    ev("%s.then(m => m.seek(1.6))" % PL); page.wait_for_timeout(500)

    print("Кольцо визуализатора и осциллограф")
    import re as _re

    def set_seg(tab, label, v):
        page.keyboard.press("Control+,"); page.wait_for_timeout(450)
        page.locator('.s-tab[data-k="%s"]' % tab).click(); page.wait_for_timeout(150)
        page.locator(".s-row", has=page.locator(".lab span", has_text=_re.compile("^%s$" % label))).locator('.seg button[data-v="%s"]' % v).click(); page.wait_for_timeout(150)
        page.keyboard.press("Escape"); page.wait_for_timeout(250)

    STATS = """(id) => { const c = document.getElementById(id), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0, x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 40) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      return { n, x0, x1, y0, y1, W: c.width, H: c.height }; }"""
    RECTS = """(() => { const q = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
      return { wrap: q('.np-cover-wrap'), ring: q('#ring'), title: q('#np-title'), meta: q('.np-meta'), scope: q('#scope-wrap'), bar: q('#bar'), np: q('#np') }; })()"""

    # что видно в центре каждой строки названия: должен быть сам заголовок, а не холст визуализатора
    TOP_AT_TITLE = """(() => { const t = document.getElementById('np-title'), r = t.getBoundingClientRect(); const ys = [r.top + 6, (r.top + r.bottom) / 2, r.bottom - 6];
      return ys.every((y) => { const e = document.elementFromPoint((r.left + r.right) / 2, y); return e && (e === t || t.contains(e) || e.closest('.np-meta')); }); })()"""

    def play_a():
        ev("%s.then(m => { m.seek(0.1); return m.audio.play(); })" % PL); page.wait_for_timeout(900)

    LONG = "Очень длинное название трека, которое занимает три строки (extended speedup remix by someone)"
    SHORT = ev("document.getElementById('np-title').textContent")
    set_seg("viz", "Вид", "ring")
    for shape, label in (("rounded", "Скругл."), ("square", "Квадрат"), ("vinyl", "Винил")):
        set_seg("look", "Форма обложки", shape)
        play_a()
        r = ev(RECTS); st = ev("(%s)('ring')" % STATS)
        ok("кольцо (%s): обложка не уменьшена" % shape, ev("document.getElementById('np-cover').offsetWidth") >= ev("document.querySelector('.np-cover-wrap').offsetWidth") - 1)
        ok("кольцо (%s): название поверх кольца" % shape, ev(TOP_AT_TITLE), ev(TOP_AT_TITLE + ".toString()"))
        ok("кольцо (%s): нарисовано" % shape, st["n"] > 200, st)
        mk = ev("getComputedStyle(document.getElementById('ring')).maskImage")
        ok("кольцо (%s): у колонки с текстом песни плавно гаснет" % shape, mk.startswith("linear-gradient"), mk)
        ev("%s.then(m => m.audio.pause())" % PL)
        if shape == "vinyl":
            page.screenshot(path=os.path.join(SHOTS, "fx-08-ring-vinyl.png"))
        for vp, tag_ in (((1000, 800), "1000×800"), ((1280, 620), "1280×620")):
            page.set_viewport_size({"width": vp[0], "height": vp[1]}); page.wait_for_timeout(500)
            ev("document.getElementById('np-title').textContent = %s" % json.dumps(LONG)); page.wait_for_timeout(350)
            r = ev(RECTS)
            ok("(%s, %s, длинное название) название поверх кольца" % (shape, tag_), ev(TOP_AT_TITLE), r)
            ok("(%s, %s, длинное название) название не уходит под панель плеера" % (shape, tag_), r["meta"]["b"] <= r["bar"]["t"] + 1, r)
            ev("document.getElementById('np-title').textContent = %s" % json.dumps(SHORT))
        page.set_viewport_size({"width": 1360, "height": 860}); page.wait_for_timeout(400)

    set_seg("look", "Форма обложки", "rounded")
    set_seg("viz", "Вид", "bars")
    play_a()
    ok("столбцы: название поверх столбцов", ev(TOP_AT_TITLE))
    z = ev("['#bars', '#ring', '.np-left', '.np-cover-wrap', '.np-right'].map((s) => getComputedStyle(document.querySelector(s)).zIndex)")
    ok("визуализация на самом заднем слое: холсты ниже всего, родители не замыкают слой", z[:2] == ["-1", "-1"] and z[2:] == ["auto", "auto", "auto"], z)
    VIZ = "import('/static/js/viz.js')"
    tall = lambda: ev("(%s)('bars')" % STATS)
    before = tall()
    ev("%s.then(m => m.audio.pause())" % PL); page.wait_for_timeout(180)
    mid_level = ev("%s.then(m => m.vizLevel())" % VIZ); mid = tall()
    ok("пауза: визуализация затухает плавно, а не обрывается", 0.05 < mid_level < 0.95 and mid["n"] > 0, [mid_level, mid["n"]])
    page.wait_for_timeout(1500)
    end_level = ev("%s.then(m => m.vizLevel())" % VIZ); after = tall()
    ok("пауза: через секунду столбцы опустились до нуля", end_level == 0 and (after["H"] - after["y0"]) < (before["H"] - before["y0"]) * 0.5 and (after["H"] - after["y0"]) <= 6, [end_level, before, after])
    page.screenshot(path=os.path.join(SHOTS, "fx-08b-bars-paused.png"))
    play_a()
    ok("после запуска уровень снова растёт", ev("%s.then(m => m.vizLevel())" % VIZ) > 0.8)
    ev("%s.then(m => m.audio.pause())" % PL); page.wait_for_timeout(1300)
    set_seg("viz", "Вид", "scope")
    ok("вид «Осциллограф» включён, панель показана", ev("document.body.dataset.viz") == "scope" and ev("getComputedStyle(document.getElementById('scope-wrap')).display") == "block")
    r = ev(RECTS)
    ok("осциллограф: панель под названием и над плеером", r["scope"]["t"] >= r["meta"]["b"] - 1 and r["scope"]["b"] <= r["bar"]["t"], r)
    ok("осциллограф: название не закрыто", ev(TOP_AT_TITLE), r)
    for style in ("beam", "phosphor", "circle", "xy"):
        set_seg("viz", "Вид осциллографа", {"beam": "beam", "phosphor": "phosphor", "circle": "circle", "xy": "xy"}[style])
        play_a(); page.wait_for_timeout(300)
        st = ev("(%s)('scope')" % STATS); p = probe()
        ok("осциллограф «%s»: узлы созданы, ссылка на сетку применена" % style, p.get("scope") is True and ev("document.body.dataset.scope") == style, p)
        ok("осциллограф «%s»: луч нарисован" % style, st["n"] > 150, st)
        W, H = st["W"], st["H"]
        if style in ("beam", "phosphor"):
            ok("осциллограф «%s»: развёртка идёт через весь экран" % style, st["x0"] < W * 0.05 and st["x1"] > W * 0.95, st)
            ok("осциллограф «%s»: волна в пределах экрана по высоте" % style, st["y0"] >= 0 and st["y1"] < H and (st["y1"] - st["y0"]) > H * 0.1, st)
        if style == "circle":
            cx, w, h = (st["x0"] + st["x1"]) / 2, st["x1"] - st["x0"], st["y1"] - st["y0"]
            ok("осциллограф «круг»: фигура по центру и примерно круглая", abs(cx - W / 2) < W * 0.04 and 0.7 < w / max(1, h) < 1.4 and h > H * 0.4, st)
        if style == "xy":
            w, h = st["x1"] - st["x0"], st["y1"] - st["y0"]
            ok("осциллограф «XY»: у моно-тона одинаковые каналы дают вертикальную линию", w < H * 0.16 and h > H * 0.3, st)
        page.screenshot(path=os.path.join(SHOTS, "fx-09-scope-%s.png" % style))
        ev("%s.then(m => m.audio.pause())" % PL)
    # послесвечение: после паузы кадры больше не рисуются, но картинка остаётся (холст не стирается сам)
    ok("«XY»: картинка остаётся на экране после паузы", ev("(%s)('scope')" % STATS)["n"] > 100)

    set_seg("viz", "Вид осциллографа", "beam")
    page.locator("#scope-wrap").click(); page.wait_for_timeout(300)
    ok("нажатие на экран меняет вид: луч → фосфор", ev("document.body.dataset.scope") == "phosphor" and "Фосфор" in ev("document.getElementById('scope-tag').textContent") and ev("document.getElementById('scope-tag').classList.contains('show')"))
    for want in ("circle", "xy", "beam"):
        page.locator("#scope-wrap").click(); page.wait_for_timeout(200)
        ok("нажатие: следующий вид «%s»" % want, ev("document.body.dataset.scope") == want)
    page.wait_for_timeout(700)
    ok("выбранный вид осциллографа сохранён на сервере", call("GET", "/api/state")["settings"].get("scopeStyle") == "beam" and call("GET", "/api/state")["settings"].get("viz") == "scope")
    set_seg("viz", "Вид", "bars"); page.wait_for_timeout(600)
    ok("вид «Столбцы»: панель скрыта, узлы осциллографа убраны", ev("getComputedStyle(document.getElementById('scope-wrap')).display") == "none" and probe().get("scope") is False, probe())
    r = ev(RECTS)
    ok("после возврата обложка снова большая", r["wrap"]["r"] - r["wrap"]["l"] > 300, r)
    ev("%s.then(m => { m.audio.pause(); m.seek(1.6); })" % PL)

    print("Перемешивание без повторов")
    q = ev("""%s.then((m) => { const a = %d, b = %d; m.audio.pause(); if (m.P.shuffle) m.toggleShuffle(); m.play(a, [a, b, a, b]); const q1 = m.P.queue.slice();
      m.audio.pause(); m.next(); m.audio.pause(); const atB = m.P.i; m.toggleShuffle(); const q2 = m.P.queue.slice(), i2 = m.P.i; m.toggleShuffle();
      const q3 = m.P.queue.slice(), i3 = m.P.i; m.audio.pause(); return { q1, atB, q2, i2, q3, i3 }; })""" % (PL, A["id"], B["id"]))
    ok("повторы в списке убираются", q["q1"] == [A["id"], B["id"]], q)
    ok("включение перемешивания не возвращает сыгранные треки в очередь", q["q2"] == [A["id"], B["id"]] and q["i2"] == 1, q)
    ok("выключение тоже", q["q3"] == [A["id"], B["id"]] and q["i3"] == 1, q)
    rounds = ev("""%s.then((m) => { const out = []; for (let k = 0; k < 40; k++) { m.P.shuffle = true; m.P.repeat = 'all'; m.P.orig = [1, 2, 3, 4, 5, 6];
      m.P.queue = [1, 2, 3, 4, 5, 6]; m.P.i = 5; const before = m.P.queue.slice(); m.P.i = 5;
      const q = m.__nextRound ? m.__nextRound() : null; out.push([before.slice(-2), q]); } return out; })""" % PL)
    ok("новый круг перемешивания не начинается с только что сыгранных", all(r[1] and r[1][0] not in r[0] and len(set(r[1])) == 6 for r in rounds), rounds[:3])
    ev("%s.then((m) => { m.P.shuffle = false; m.P.repeat = 'off'; m.play(%d, [%d, %d]); m.audio.pause(); m.seek(1.6); })" % (PL, A["id"], A["id"], B["id"])); page.wait_for_timeout(600)

    print("Быстрая подгонка текста: ±1 с и темп")
    ev("%s.then(m => { m.audio.pause(); m.seek(1.6); })" % PL); page.wait_for_timeout(300)
    off = lambda: ev("%s.then(m => m.track().lyr_off || 0)" % PL)
    page.locator("#off-box .tb", has_text="+1").click(); page.wait_for_timeout(150)
    ok("кнопка «+1»: текст позже на секунду", off() == 1 and ev("document.getElementById('off-val').textContent") == "+1,0 с", off())
    page.locator("#off-box .tb", has_text="−½").click(); page.wait_for_timeout(150)
    ok("кнопка «−½»: на полсекунды назад", off() == 0.5, off())
    page.keyboard.press("BracketLeft"); page.keyboard.press("BracketLeft"); page.wait_for_timeout(150)
    ok("клавиша [ дважды: −2 с", off() == -1.5, off())
    ev("%s.then(m => m.seek(2.2))" % PL); page.wait_for_timeout(200)
    ok("строка следует сдвигу: на 2,2 с при сдвиге −1,5 уже горит вторая строка (без сдвига — первая)", ev("document.querySelector('#ly .ly.now') && document.querySelector('#ly .ly.now').dataset.i") == "1")
    ev("%s.then(m => m.seek(1.6))" % PL)
    page.wait_for_timeout(700)
    ok("сдвиг сохранён у трека на сервере", [t for t in call("GET", "/api/state")["tracks"] if t["id"] == A["id"]][0]["lyr_off"] == -1.5)
    page.locator("#off-val").click(); page.wait_for_timeout(150)
    ok("нажатие на значение сбрасывает сдвиг", off() == 0)
    page.locator("#tempo-box .tb", has_text="+%").click(); page.wait_for_timeout(150)
    k = ev("%s.then(m => m.scaleNow())" % LYM)
    ok("темп «+%»: текст быстрее на 1% (масштаб 1/1,01)", abs(k - 1 / 1.01) < 0.0002 and ev("document.getElementById('tempo-val').textContent") == "101%", k)
    page.keyboard.press("Shift+BracketRight"); page.wait_for_timeout(150)
    ok("Shift+] ещё быстрее", ev("document.getElementById('tempo-val').textContent") == "102%")
    page.locator("#tempo-val").click(); page.wait_for_timeout(700)
    ok("нажатие на темп сбрасывает его", ev("%s.then(m => m.scaleNow())" % LYM) == 1 and [t for t in call("GET", "/api/state")["tracks"] if t["id"] == A["id"]][0]["lyr_scale"] == 1)
    page.screenshot(path=os.path.join(SHOTS, "fx-02d-quick-offset.png"), clip={"x": 560, "y": 0, "width": 800, "height": 80})

    print("Подгонка таймкодов под speed up / slowed")
    t0 = ev("%s.then(m => { m.setScale(0.8); return m.LY.lines.map(l => +l.t.toFixed(3)); })" % LYM)
    ok("строки сдвинуты по масштабу 0,8", t0 == [0.4, 2.8, 4.4], t0)
    page.wait_for_timeout(1000)
    ok("масштаб сохранён у трека на сервере", [t for t in call("GET", "/api/state")["tracks"] if t["id"] == A["id"]][0]["lyr_scale"] == 0.8)
    ev("%s.then(m => m.seek(2.9))" % PL); page.wait_for_timeout(300)
    ok("после подгонки на 2,9 с горит вторая строка (раньше была бы первая)", ev("document.querySelector('#ly .ly.now') && document.querySelector('#ly .ly.now').dataset.i") == "1")
    ev("%s.then(m => m.setScale(1))" % LYM); page.wait_for_timeout(900)

    print("Выбор другой версии текста")
    page.locator('#np-tools button[title^="Другой вариант"]').click()
    page.wait_for_selector(".lv-item", timeout=8000)
    page.wait_for_timeout(300)
    items = page.locator(".lv-item").all_inner_texts()
    ok("список вариантов показан", len(items) >= 2, items)
    ok("в окне видна подгонка таймкодов", page.locator(".lv-scale").inner_text() != "")
    page.screenshot(path=os.path.join(SHOTS, "fx-03-lyrics-versions.png"))
    page.locator(".lv-item", has_text="Other Band").locator("button").click()
    page.wait_for_timeout(900)
    ok("выбранный вариант подставился", "WRONG" in call("GET", "/api/lyrics/%d" % A["id"])["text"])
    page.locator(".lv-item", has_text="Aria Vale").filter(has=page.locator(".chip.src", has_text="LRCLIB")).locator("button:not([disabled])").click()
    page.wait_for_timeout(900)
    ok("можно вернуть правильный", "Rain on the glass" in call("GET", "/api/lyrics/%d" % A["id"])["text"])
    page.fill(".lv-search input", "totally unrelated"); page.keyboard.press("Enter"); page.wait_for_timeout(700)
    ok("ручной поиск работает", page.locator(".lv-item", has_text="Totally Unrelated").count() == 1)
    # ссылка вместо названия в окне версий
    page.fill(".lv-search input", base + "/api/get/5")
    ok("в поле ссылка: кнопка стала «Загрузить»", "Загрузить" in page.inner_text(".lv-search .btn"))
    page.keyboard.press("Enter"); page.wait_for_timeout(1300)
    ok("ссылка на запись применена сразу", "WRONG" in call("GET", "/api/lyrics/%d" % A["id"])["text"])
    ok("после загрузки поле очищено, список обновлён", page.input_value(".lv-search input") == "" and page.locator(".lv-item.cur", has_text="Other Band").count() == 1)
    page.fill(".lv-search input", base + "/api/search?q=neon"); page.keyboard.press("Enter"); page.wait_for_timeout(900)
    ok("ссылка поиска показывает список и ничего не заменяет", page.locator(".lv-item").count() >= 2 and "WRONG" in call("GET", "/api/lyrics/%d" % A["id"])["text"])
    page.locator(".lv-item", has_text="Aria Vale").filter(has=page.locator(".chip.src", has_text="LRCLIB")).locator("button:not([disabled])").click(); page.wait_for_timeout(900)
    ok("выбор из списка по ссылке работает, поиск не ломается от адреса в поле", "Rain on the glass" in call("GET", "/api/lyrics/%d" % A["id"])["text"])
    page.fill(".lv-search input", "https://evil.example/api/get/1"); page.keyboard.press("Enter"); page.wait_for_timeout(600)
    ok("чужой адрес отклонён понятным сообщением", "не ссылка на LRCLIB" in page.inner_text(".lv-status"), page.inner_text(".lv-status"))
    page.keyboard.press("Escape"); page.wait_for_timeout(300)  # закрыть окно версий

    print("Текст по ссылке из окна «Править текст»")
    page.locator('#np-tools button[title="Править текст"]').click()
    page.wait_for_selector(".modal .ly-link", timeout=5000)
    ok("в редакторе есть поле ссылки и кнопка загрузки", page.locator(".modal .btn", has_text="Загрузить по ссылке").count() == 1)
    ok("файл по-прежнему можно загрузить", page.locator(".modal .btn", has_text="Загрузить файл").count() == 1)
    page.locator(".modal .btn", has_text="Загрузить по ссылке").click(); page.wait_for_timeout(300)
    ok("пустая ссылка: сообщение, окно осталось", page.locator(".toast.err").count() >= 1 and page.locator(".modal").count() == 1)
    page.fill(".modal .ly-link", "https://evil.example/api/get/5"); page.locator(".modal .btn", has_text="Загрузить по ссылке").click(); page.wait_for_timeout(500)
    ok("чужой адрес: ошибка, окно осталось, текст цел", page.locator(".modal").count() == 1 and "Rain on the glass" in call("GET", "/api/lyrics/%d" % A["id"])["text"])
    page.fill(".modal .ly-link", base + "/api/get/5"); page.keyboard.press("Enter"); page.wait_for_timeout(1500)
    ok("ссылка на запись: текст заменён, окно закрылось", page.locator(".modal").count() == 0 and "WRONG" in call("GET", "/api/lyrics/%d" % A["id"])["text"])
    ok("текст сразу показан на экране «Сейчас играет»", "WRONG SONG" in page.inner_text("#ly"))
    page.screenshot(path=os.path.join(SHOTS, "fx-03b-lyrics-by-link.png"))
    page.locator('#np-tools button[title="Править текст"]').click(); page.wait_for_selector(".modal .ly-link", timeout=5000)
    page.fill(".modal .ly-link", base + "/api/search?q=neon"); page.locator(".modal .btn", has_text="Загрузить по ссылке").click()
    page.wait_for_selector(".lv-item", timeout=5000)
    ok("ссылка поиска из редактора открывает список выбора", page.locator(".lv-item").count() >= 2 and page.locator(".modal .ly-link").count() == 0)
    page.locator(".lv-item", has_text="Aria Vale").filter(has=page.locator(".chip.src", has_text="LRCLIB")).locator("button:not([disabled])").click(); page.wait_for_timeout(900)
    ok("вернули правильный текст из списка", "Rain on the glass" in call("GET", "/api/lyrics/%d" % A["id"])["text"])
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)  # закрыть «Сейчас играет»

    print("Эквалайзер")
    page.keyboard.press("e"); page.wait_for_timeout(500)
    ok("панель эквалайзера открыта", page.evaluate("document.getElementById('eq-pop').classList.contains('open')") and page.locator("#eq-pop .vb").count() == 10)
    page.screenshot(path=os.path.join(SHOTS, "fx-04-eq.png"))
    page.locator("#eq-pop .chip-btn", has_text="Рок").click(); page.wait_for_timeout(900)
    p = probe()
    ok("пресет «Рок» применён к фильтрам", p["gains"][0] == 4 and p["gains"][9] == 5 and p["gains"][4] == -2, p)
    page.screenshot(path=os.path.join(SHOTS, "fx-04b-eq-rock.png"))
    ok("запас по громкости: предусилитель опущен", 0.5 < p["pre"] < 0.8, p)
    ok("пресет сохранён на сервере", call("GET", "/api/state")["settings"].get("eqPreset") == "rock" and call("GET", "/api/state")["settings"].get("eqOn") is True)
    page.locator("#eq-pop .vb").nth(5).focus()
    page.keyboard.press("ArrowUp"); page.keyboard.press("ArrowUp"); page.keyboard.press("ArrowUp"); page.wait_for_timeout(700)
    p = probe()
    ok("стрелки двигают полосу 1 кГц (−1 + 1,5 = +0,5 дБ)", p["gains"][5] == 0.5, p)
    ok("ручная правка → пресет «свой»", call("GET", "/api/state")["settings"].get("eqPreset") == "custom")
    box = page.locator("#eq-pop .vb-track").nth(3).bounding_box()
    page.mouse.click(box["x"] + box["width"] / 2, box["y"] + 1); page.wait_for_timeout(700)
    ok("клик у верха полосы даёт +12 дБ", probe()["gains"][3] == 12, probe())
    page.locator("#eq-pop .vb").nth(3).dblclick(); page.wait_for_timeout(600)
    ok("двойной клик возвращает полосу в 0", probe()["gains"][3] == 0)
    page.locator("#eq-pop .chip-btn", has_text="Хип-хоп").click(); page.wait_for_timeout(700)
    ok("другой пресет заменяет прежний", probe()["gains"][0] == 6)
    page.locator('#eq-pop .switch[aria-label="Эквалайзер включён"]').click(); page.wait_for_timeout(700)
    p = probe()
    ok("выключенный эквалайзер не меняет звук", all(g == 0 for g in p["gains"]) and abs(p["pre"] - 1) < 0.01, p)
    page.locator('#eq-pop .switch[aria-label="Эквалайзер включён"]').click(); page.wait_for_timeout(500)
    page.locator("#eq-pop .btn", has_text="Сбросить").click(); page.wait_for_timeout(700)
    ok("«Сбросить» возвращает плоскую кривую", all(g == 0 for g in probe()["gains"]))
    page.locator("#eq-pop .chip-btn", has_text="Супер бас").click(); page.wait_for_timeout(800)
    p = probe()
    ok("«Супер бас»: бас-буст +18 дБ, саб +7,2, ограничитель включён", p["bass"] == 18 and abs(p["sub"] - 7.2) < 0.05 and p["limRatio"] == 20, p)
    ok("«Супер бас»: низ идёт отдельно, остальное опущено лишь немного (≈ −4 дБ)", 0.5 < p["pre"] < 0.75 and p["split"] and p["low"] == 1, p)
    # живая проверка на настоящей цепочке: в неё подаются тоны, замер после ограничителя
    TONES = """async (freqs) => {
      const m = await import('/static/js/audiofx.js'), P = await import('/static/js/player.js'), ctx = m.FX.ctx;
      P.audio.pause();
      const an = ctx.createAnalyser(); an.fftSize = 16384; an.smoothingTimeConstant = 0; m.FX.out.connect(an);
      const osc = freqs.map(([f, a]) => { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = f; g.gain.value = a; o.connect(g); g.connect(m.FX.input); o.start(); return o; });
      await new Promise(r => setTimeout(r, 700));
      const d = new Float32Array(an.frequencyBinCount), hz = ctx.sampleRate / an.fftSize; an.getFloatFrequencyData(d);
      osc.forEach(o => o.stop()); an.disconnect();
      return freqs.map(([f]) => { const i = Math.round(f / hz); return Math.max(d[i - 1], d[i], d[i + 1]); });
    }"""
    def tones(bass, freqs):
        ev("import('/static/js/settings.js').then(m => m.apply({ eqBass: %s }))" % bass); page.wait_for_timeout(400)
        return page.evaluate(TONES, freqs)
    was = ev("import('/static/js/player.js').then(m => [m.audio.paused, m.audio.currentTime])")
    snap = {k: call("GET", "/api/state")["settings"].get(k) for k in ("eqPreset", "eqGains", "eqBass")}
    ev("import('/static/js/settings.js').then(m => m.apply({ eqPreset: 'flat', eqGains: [0,0,0,0,0,0,0,0,0,0] }))")
    MIX = [[55, 0.25], [440, 0.25]]
    t0, t18 = tones(0, MIX), tones(18, MIX)
    ok("бас +18: тон 55 Гц громче минимум на 8 дБ", t18[0] - t0[0] >= 8, (t0, t18))
    ok("бас +18: тон 440 Гц (голос, гитары) тише не больше чем на 3,5 дБ", t0[1] - t18[1] <= 3.5, (t0, t18))
    # раздел на низ и остальное ровный: при едва включённом басе звук около 150 Гц не меняется
    FL = [[100, 0.05], [150, 0.05], [200, 0.05], [300, 0.05]]
    f0, f1 = tones(0, FL), tones(0.2, FL)
    ok("раздел низа ровный: на 100–300 Гц разница меньше 1 дБ", all(abs(a - b) < 1 for a, b in zip(f0, f1)), (f0, f1))
    page.evaluate("([p, t]) => import('/static/js/player.js').then(m => { m.audio.currentTime = t; if (!p) m.audio.play(); })", was)
    page.evaluate("(v) => import('/static/js/settings.js').then(m => m.apply(v))", snap); page.wait_for_timeout(300)
    ev("import('/static/js/settings.js').then(m => m.apply({ eqBass: 18 }))")
    bass = page.locator("#eq-pop .bass-row input[type=range]")
    bass.evaluate("(el) => { el.value = 30; el.dispatchEvent(new Event('input')); }"); page.wait_for_timeout(600)
    ok("бас-буст можно поднять до +30 дБ", probe()["bass"] == 30 and "+30 дБ" in page.inner_text("#eq-pop .bass-row"), probe())
    page.screenshot(path=os.path.join(SHOTS, "fx-04d-superbass.png"))
    ok("бас-буст сохраняется в настройках", call("GET", "/api/state")["settings"].get("eqBass") == 30)
    page.locator("#eq-pop .bass-row .switch").click(); page.wait_for_timeout(600)
    p = probe()
    ok("выключатель бас-буста: подъём снят, звук идёт напрямую", p["bass"] == 0 and not p["split"], p)
    page.locator("#eq-pop .btn", has_text="Сбросить").click(); page.wait_for_timeout(500)
    ok("у каждого пресета 10 значений в пределах ±12 дБ", ev("%s.then(m => m.PRESETS.every(p => p[2].length === 10 && p[2].every(v => Math.abs(v) <= 12)) && m.PRESETS.length >= 15)" % FXM))
    page.keyboard.press("Escape"); page.wait_for_timeout(300)

    print("Свой эквалайзер у конкретного трека")
    page.keyboard.press("e"); page.wait_for_timeout(400)
    page.locator("#eq-pop .chip-btn", has_text="Рок").click(); page.wait_for_timeout(500)
    page.locator('#eq-pop .eq-scope button[data-v="own"]').click(); page.wait_for_timeout(900)
    tr = {t["id"]: t for t in call("GET", "/api/state")["tracks"]}
    ok("«Только для этого трека»: эквалайзер сохранён у трека", tr[A["id"]]["fx"] and tr[A["id"]]["fx"]["eq"]["preset"] == "rock" and tr[B["id"]]["fx"] is None, tr[A["id"]]["fx"])
    ok("на кнопке эквалайзера отметка «свой»", ev("document.getElementById('b-eq').classList.contains('own')"))
    page.locator("#eq-pop .chip-btn", has_text="Электроника").click(); page.wait_for_timeout(900)
    tr = {t["id"]: t for t in call("GET", "/api/state")["tracks"]}
    ok("правка меняет эквалайзер трека, общий не трогает", tr[A["id"]]["fx"]["eq"]["preset"] == "edm" and call("GET", "/api/state")["settings"].get("eqPreset") == "rock", [tr[A["id"]]["fx"]["eq"]["preset"], call("GET", "/api/state")["settings"].get("eqPreset")])
    own_gains = probe()["gains"]
    page.keyboard.press("Escape")
    page.locator(".row", has_text="Группа крови").first.click(); page.wait_for_timeout(900)
    ev("%s.then(m => m.audio.pause())" % PL)
    ok("другой трек играет с общим эквалайзером (рок)", probe()["gains"][:4] == [4, 3, 2, -1], probe()["gains"])
    page.keyboard.press("e"); page.wait_for_timeout(400)
    ok("у другого трека в панели выбрано «Для всех треков»", ev("document.querySelector('#eq-pop .eq-scope .on').dataset.v") == "all")
    page.keyboard.press("Escape")
    page.locator(".row", has_text="Neon Rain").first.click(); page.wait_for_timeout(900)
    ev("%s.then(m => m.audio.pause())" % PL)
    ok("вернулись к треку — его эквалайзер включился сам", probe()["gains"] == own_gains, [probe()["gains"], own_gains])
    page.keyboard.press("e"); page.wait_for_timeout(400)
    ok("в панели снова «Только для этого трека»", ev("document.querySelector('#eq-pop .eq-scope .on').dataset.v") == "own")
    page.screenshot(path=os.path.join(SHOTS, "fx-04c-eq-own.png"))
    page.locator('#eq-pop .eq-scope button[data-v="all"]').click(); page.wait_for_timeout(900)
    ok("«Для всех треков» убирает свой эквалайзер", [t for t in call("GET", "/api/state")["tracks"] if t["id"] == A["id"]][0]["fx"] is None and probe()["gains"][0] == 4)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)

    print("Скорость и эффекты только у выбранных треков")
    page.keyboard.press("f"); page.wait_for_timeout(500)
    ok("панель скорости открыта", ev("document.getElementById('fx-pop').classList.contains('open')"))
    page.screenshot(path=os.path.join(SHOTS, "fx-05-speed.png"))
    page.locator("#fx-pop .chip-btn", has_text="Speed up").click(); page.wait_for_timeout(700)
    r = ev("%s.then(m => [m.audio.playbackRate, m.audio.preservesPitch])" % PL)
    ok("speed up: скорость 1,25, тон меняется вместе со скоростью", r == [1.25, False], r)
    ok("значок скорости в панели плеера", ev("document.getElementById('fx-chip').textContent") == "×1,25")
    page.wait_for_timeout(700)
    st = {t["id"]: t for t in call("GET", "/api/state")["tracks"]}
    ok("у этого трека fx сохранён, у другого нет", st[A["id"]]["fx"] and st[A["id"]]["fx"]["rate"] == 1.25 and st[B["id"]]["fx"] is None, [st[A["id"]]["fx"], st[B["id"]]["fx"]])
    page.keyboard.press("Escape")
    page.locator(".row", has_text="Группа крови").first.click(); page.wait_for_timeout(900)
    r = ev("%s.then(m => [m.audio.playbackRate, m.audio.preservesPitch, m.track().title])" % PL)
    ok("другой трек играет с обычной скоростью", r[0] == 1 and r[1] is True and r[2] == "Группа крови", r)
    ok("значок скорости у него скрыт", ev("document.getElementById('fx-chip').hidden"))
    ev("%s.then(m => m.audio.pause())" % PL)
    ok("в списке у трека с эффектом есть метка", page.locator(".row", has_text="Neon Rain").locator(".fx-tag").count() == 1 and page.locator(".row", has_text="Группа крови").locator(".fx-tag").count() == 0)
    page.locator(".row", has_text="Neon Rain").first.click(); page.wait_for_timeout(900)
    r = ev("%s.then(m => [m.audio.playbackRate, m.track().title])" % PL)
    ok("вернулись к первому: скорость снова 1,25", r == [1.25, "Neon Rain"], r)
    ev("%s.then(m => m.audio.pause())" % PL)
    page.keyboard.press("f"); page.wait_for_timeout(400)
    page.locator("#fx-pop .chip-btn", has_text="Slowed + reverb").click(); page.wait_for_timeout(900)
    r = ev("%s.then(m => [m.audio.playbackRate, m.audio.preservesPitch])" % PL); p = probe()
    ok("slowed + reverb: скорость 0,8, реверберация подключена", r[0] == 0.8 and p["wetOn"] and abs(p["wet"] - 0.36) < 0.02, [r, p])
    ev("""(() => { const t = document.querySelector('#fx-pop .switch'); t.click(); })()""")
    page.wait_for_timeout(500)
    r = ev("%s.then(m => m.audio.preservesPitch)" % PL)
    ok("выключатель «менять тон» работает (тон сохраняется)", r is True, r)
    page.screenshot(path=os.path.join(SHOTS, "fx-06-slowed-reverb.png"))
    page.locator("#fx-pop .btn", has_text="Вернуть обычное").click(); page.wait_for_timeout(1200)
    r = ev("%s.then(m => [m.audio.playbackRate, m.audio.preservesPitch])" % PL); p = probe()
    ok("«Вернуть обычное»: скорость 1, реверберация убрана", r == [1, True] and p["wet"] == 0, [r, p])
    ok("fx снят на сервере", [t for t in call("GET", "/api/state")["tracks"] if t["id"] == A["id"]][0]["fx"] is None)
    ev("%s.then(m => m.setVolume(0.5))" % PL); page.wait_for_timeout(500)
    ok("громкость 50% ползунка в графе = 12,5%", abs(probe()["master"] - 0.125) < 0.005, probe())
    ev("%s.then(m => m.setVolume(0))" % PL); page.wait_for_timeout(500)
    ok("громкость 0 → тишина", probe()["master"] == 0)
    page.keyboard.press("Escape")

    print("Меню трека")
    page.locator(".row", has_text="Группа крови").first.locator('[data-act="more"]').click(); page.wait_for_timeout(300)
    labels = page.locator('[role="menuitem"]').all_inner_texts()
    ok("в меню есть speed up/slowed и выбор версии текста", any("Скорость" in l for l in labels) and any("Другой вариант текста" in l for l in labels), labels)
    page.locator('[role="menuitem"]', has_text="Скорость").click(); page.wait_for_timeout(500)
    ok("окно скорости для не играющего трека", page.locator(".modal .fx-ctl").count() == 1)
    page.locator(".modal .chip-btn", has_text="Nightcore").click(); page.wait_for_timeout(900)
    st = {t["id"]: t for t in call("GET", "/api/state")["tracks"]}
    ok("nightcore сохранён именно у выбранного трека", st[B["id"]]["fx"] and st[B["id"]]["fx"]["rate"] == 1.4 and st[A["id"]]["fx"] is None)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)

    print("Экономия в фоне")
    page.keyboard.press("Control+,"); page.wait_for_timeout(450)
    page.locator('.s-tab[data-k="sys"]').click(); page.wait_for_timeout(200)
    page.locator(".s-row", has_text="Экономия в фоне").locator(".switch").click(); page.wait_for_timeout(200)
    page.keyboard.press("Escape"); page.wait_for_timeout(700)
    ok("настройка сохранена", call("GET", "/api/state")["settings"].get("autoEco") is True)
    ok("пока окно активно, экономии нет", ev("document.documentElement.dataset.low") == "0")
    ev("Document.prototype.hasFocus = () => false; window.dispatchEvent(new Event('blur'))"); page.wait_for_timeout(1900)
    ok("окно в фоне → включился режим экономии", ev("document.documentElement.dataset.low") == "1" and ev("import('/static/js/theme.js').then(m => m.isLow())"))
    ok("выбор пользователя не изменён (в настройках экономия выключена)", call("GET", "/api/state")["settings"].get("lowRam") is False and ev("import('/static/js/theme.js').then(m => m.current().lowRam)") is False)
    ev("Document.prototype.hasFocus = () => true; window.dispatchEvent(new Event('focus'))"); page.wait_for_timeout(300)
    ok("вернулись к окну → экономия выключилась", ev("document.documentElement.dataset.low") == "0")
    ev("Document.prototype.hasFocus = () => false; window.dispatchEvent(new Event('blur'))"); page.wait_for_timeout(300)
    ev("Document.prototype.hasFocus = () => true; window.dispatchEvent(new Event('focus'))"); page.wait_for_timeout(1700)
    ok("короткое переключение (меньше 1,5 с) не включает экономию", ev("document.documentElement.dataset.low") == "0")
    page.keyboard.press("Control+,"); page.wait_for_timeout(450)
    page.locator('.s-tab[data-k="sys"]').click(); page.wait_for_timeout(200)
    page.locator(".s-row", has_text="Экономия в фоне").locator(".switch").click(); page.wait_for_timeout(200)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    ev("Document.prototype.hasFocus = () => false; window.dispatchEvent(new Event('blur'))"); page.wait_for_timeout(1900)
    ok("с выключенной настройкой фон ничего не меняет", ev("document.documentElement.dataset.low") == "0")
    ev("Document.prototype.hasFocus = () => true; window.dispatchEvent(new Event('focus'))")

    print("Громкость у каждого трека")
    eff = lambda: ev("Promise.all([import('/static/js/player.js'), import('/static/js/audiofx.js')]).then(([p, f]) => [p.level(), f.probe().master])")
    ev("%s.then(m => m.setVolume(0.6))" % PL); page.wait_for_timeout(300)
    ok("режим по умолчанию: общая громкость", page.inner_text("#b-volmode") == "Все" and abs(eff()[0] - 0.6) < 1e-6)
    page.locator("#b-volmode").click(); page.wait_for_timeout(800)
    ok("переключатель: «Трек»", page.inner_text("#b-volmode") == "Трек" and call("GET", "/api/state")["settings"].get("volPerTrack") is True)
    cur_id = ev("%s.then(m => m.track().id)" % PL)
    ev("%s.then(m => m.setVolume(0.3))" % PL); page.wait_for_timeout(900)
    st = {t["id"]: t for t in call("GET", "/api/state")["tracks"]}
    ok("громкость запомнилась у трека, общая не изменилась", abs(st[cur_id]["vol"] - 0.3) < 1e-6 and ev("%s.then(m => m.P.vol)" % PL) == 0.6, [st[cur_id]["vol"]])
    other = [i for i in st if i != cur_id][0]
    page.evaluate("id => import('/static/js/player.js').then(m => { m.play(id); m.audio.pause(); })", other); page.wait_for_timeout(500)
    ok("у другого трека — общая громкость", abs(eff()[0] - 0.6) < 1e-6, eff())
    page.evaluate("id => import('/static/js/player.js').then(m => { m.play(id); m.audio.pause(); })", cur_id); page.wait_for_timeout(500)
    ok("вернулись — снова своя громкость трека", abs(eff()[0] - 0.3) < 1e-6 and "own" in page.get_attribute("#b-volmode", "class"), eff())
    page.locator("#b-volmode").click(); page.wait_for_timeout(400)
    ok("переключили на «Все»: играет общая громкость, своя у трека сохранилась", abs(eff()[0] - 0.6) < 1e-6 and abs([t for t in call("GET", "/api/state")["tracks"] if t["id"] == cur_id][0]["vol"] - 0.3) < 1e-6, eff())
    page.locator("#b-volmode").click(); page.wait_for_timeout(300)
    ok("снова «Трек»: своя громкость вернулась", abs(eff()[0] - 0.3) < 1e-6)
    page.locator("#b-volmode").click(button="right"); page.wait_for_timeout(900)
    ok("правый щелчок убирает свою громкость трека", [t for t in call("GET", "/api/state")["tracks"] if t["id"] == cur_id][0]["vol"] is None and abs(eff()[0] - 0.6) < 1e-6)
    page.locator("#b-volmode").click(); page.wait_for_timeout(300)

    print("Пространство: ширина, эхо, звук по кругу")
    page.keyboard.press("h"); page.wait_for_timeout(500)
    ok("панель «Пространство» открывается клавишей H", ev("document.getElementById('sp-pop').classList.contains('open')"))
    page.locator("#sp-pop .chip-btn", has_text="8D").click(); page.wait_for_timeout(800)
    p = probe()["space"]
    ok("«8D»: звук вращается (HRTF подключён), один круг за 8 с", p["hrtf"] and p["orbit"] > 0.9 and abs(p["orbitHz"] - 0.125) < 0.001, p)
    page.locator("#sp-pop .chip-btn", has_text="Эхо в горах").click(); page.wait_for_timeout(800)
    p = probe()["space"]
    ok("«Эхо в горах»: эхо 450 мс", p["echo"] > 0.3 and abs(p["echoTime"] - 0.45) < 0.01, p)
    page.wait_for_timeout(500)
    ok("круг выключен — HRTF отключён (не тратит процессор)", probe()["space"]["hrtf"] is False, probe())
    page.screenshot(path=os.path.join(SHOTS, "fx-10-space.png"))
    ok("общее пространство сохранено в настройках", call("GET", "/api/state")["settings"].get("spEcho") == 0.5)
    page.locator('#sp-pop .eq-scope button[data-v="own"]').click(); page.wait_for_timeout(900)
    cur_id = ev("%s.then(m => m.track().id)" % PL)
    st = {t["id"]: t for t in call("GET", "/api/state")["tracks"]}
    ok("«Только для этого трека»: пространство сохранено у трека", st[cur_id]["fx"] and st[cur_id]["fx"].get("space", {}).get("echo") == 0.5, st[cur_id]["fx"])
    page.locator("#sp-pop .chip-btn", has_text="Широкая сцена").click(); page.wait_for_timeout(900)
    ok("правка меняет пространство трека, общее не трогает", [t for t in call("GET", "/api/state")["tracks"] if t["id"] == cur_id][0]["fx"]["space"]["width"] == 0.7 and call("GET", "/api/state")["settings"].get("spEcho") == 0.5)
    other = [i for i in st if i != cur_id][0]
    page.evaluate("id => import('/static/js/player.js').then(m => { m.play(id); m.audio.pause(); })", other); page.wait_for_timeout(700)
    ok("другой трек играет с общим пространством (эхо)", probe()["space"]["echo"] > 0.3, probe())
    page.evaluate("id => import('/static/js/player.js').then(m => { m.play(id); m.audio.pause(); })", cur_id); page.wait_for_timeout(700)
    ok("вернулись — у трека своё (широкая сцена, без эха)", probe()["space"]["echo"] < 0.01 and probe()["space"]["side"] > 1.4, probe())
    page.locator('#sp-pop .eq-scope button[data-v="all"]').click(); page.wait_for_timeout(700)
    page.locator("#sp-pop .chip-btn", has_text="Выкл").click(); page.wait_for_timeout(700)
    p = probe()["space"]
    ok("«Выкл»: звук без изменений", p["echo"] < 0.01 and abs(p["side"] - 1) < 0.01 and p["orbit"] < 0.01, p)
    page.keyboard.press("Escape")

    print("Свой фон: картинка и GIF")
    import base64
    gif = base64.b64decode("R0lGODlhAgACAIEAAP8AAAD/AAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQIFAAAACwAAAAAAgACAAAIBQABBAgIACH5BAgUAAAALAAAAAACAAIAgQAAAP8AAAAAAAAAAAAIBQAFBAgIADs=")
    page.keyboard.press("Control+,"); page.wait_for_timeout(500)
    page.locator('.s-tab[data-k="bg"]').click(); page.wait_for_timeout(300)
    page.locator(".s-body input[type=file]").set_input_files(files=[{"name": "bg.gif", "mimeType": "image/gif", "buffer": gif}])
    page.wait_for_timeout(1400)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    st = call("GET", "/api/state")["settings"]
    ok("GIF загружен и выбран фоном", st.get("bgStyle") == "image" and st.get("bgGif", "").startswith("gif-") and st.get("bgKind") == "gif", (st.get("bgStyle"), st.get("bgKind")))
    bgi = ev("getComputedStyle(document.querySelector('#ambient .bg-img')).backgroundImage")
    ok("на фоне анимированный GIF", "/api/wallpapers/gif-" in bgi, bgi)
    page.keyboard.press("Control+,"); page.wait_for_timeout(400)
    page.locator('.s-tab[data-k="sys"]').click(); page.wait_for_timeout(200)
    page.locator(".s-row", has_text="Режим экономии памяти").locator(".switch").click(); page.wait_for_timeout(1200)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    bgi = ev("getComputedStyle(document.querySelector('#ambient .bg-img')).backgroundImage")
    ok("в режиме экономии — неподвижный первый кадр", bgi.startswith('url("blob:'), bgi)
    page.keyboard.press("Control+,"); page.wait_for_timeout(400)
    page.locator('.s-tab[data-k="sys"]').click(); page.wait_for_timeout(200)
    page.locator(".s-row", has_text="Режим экономии памяти").locator(".switch").click(); page.wait_for_timeout(800)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    ok("экономия выключена — снова GIF", "/api/wallpapers/" in ev("getComputedStyle(document.querySelector('#ambient .bg-img')).backgroundImage"))

    print("Устойчивость: браузер не даёт запустить Web Audio")
    for label, script in (
        ("контекста нет вообще", "window.AudioContext = function () { throw new Error('Web Audio отключён'); }; window.webkitAudioContext = undefined;"),
        ("контекст «уснул» и не просыпается", "window.AudioContext = class { constructor() { this.state = 'suspended'; } resume() { return new Promise(() => {}); } close() { this.state = 'closed'; } createMediaElementSource() { window.__srcCreated = true; throw new Error('не должен вызываться'); } }; window.webkitAudioContext = undefined;"),
    ):
        c2 = br.new_context(viewport={"width": 1360, "height": 860})
        c2.add_init_script(script)
        pg = c2.new_page()
        pg.on("pageerror", lambda e: problems.append("pageerror: " + str(e)))
        pg.goto(URL + "/"); pg.wait_for_selector(".row", timeout=10000)
        pg.locator(".row", has_text="Neon Rain").first.click(); pg.wait_for_timeout(700)
        pg.keyboard.press("l"); pg.wait_for_timeout(2500)
        st = pg.evaluate("import('/static/js/audiofx.js').then(m => [m.FX.state, m.FX.error])")
        t1 = pg.evaluate("import('/static/js/player.js').then(m => m.audio.currentTime)")
        ok("(%s) звук идёт как обычно" % label, t1 > 0.8, t1)
        ok("(%s) состояние графа честно «не запущен»" % label, st[0] == "failed" and st[1], st)
        ok("(%s) причина видна на экране визуализатора" % label, not pg.evaluate("document.getElementById('viz-note').hidden") and "не запустился" in pg.inner_text("#viz-note"))
        ok("(%s) источник из элемента не создавался, звук не пропал" % label, pg.evaluate("window.__srcCreated") is None)
        pg.evaluate("import('/static/js/player.js').then(m => m.setVolume(0.5))")
        ok("(%s) громкость работает напрямую через элемент" % label, abs(pg.evaluate("import('/static/js/player.js').then(m => m.audio.volume)") - 0.125) < 0.001)
        pg.locator("#b-eq").click(); pg.wait_for_timeout(1200)
        ok("(%s) эквалайзер сообщает о проблеме, а не молчит" % label, pg.locator("#eq-pop .pop-note:not(.soft):not([hidden])").count() == 1)
        if label.startswith("контекста нет"):
            pg.screenshot(path=os.path.join(SHOTS, "fx-07-graph-unavailable.png"))
        c2.close()
    br.close()

bad = [p for p in problems if not p.startswith("console.warning")]
print()
if bad:
    print("ПРОБЛЕМЫ:")
    for p in bad:
        print("  -", p)
    sys.exit(1)
print("ЭФФЕКТЫ И ТЕКСТ ОК. Снимки: " + SHOTS)
