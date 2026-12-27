"""Полоски и сфера движутся по настоящему звуку: бас прыгает в такт бочке, ровный верх стоит ровно."""
import json, os, subprocess, sys, tempfile, threading, time, urllib.request
import numpy as np, wave
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "tests"))
tmp = tempfile.mkdtemp(prefix="pulsar-beat-")
# трек: бочка 55 Гц дважды в секунду + ровный тон 3 кГц
SR = 44100; t = np.arange(SR * 30) / SR; tb = t % 0.5
x = 0.7 * np.sin(2 * np.pi * (50 + 60 * np.exp(-tb * 30)) * tb) * np.exp(-tb * 9) + 0.12 * np.sin(2 * np.pi * 3000 * t)
w = wave.open(os.path.join(tmp, "k.wav"), "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes((x * 30000).astype("<i2").tobytes()); w.close()
KICK = os.path.join(tmp, "kick.mp3")
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", os.path.join(tmp, "k.wav"), "-b:a", "160k", KICK], check=True)
import mock_services as ms
fix = ms.make_fixtures(os.path.join(tmp, "fix"))
base, _ = ms.start()
os.environ.update(PULSAR_DATA=os.path.join(tmp, "data"), PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base, PULSAR_OVH=base,
                  PULSAR_YTDLP='"%s" "%s"' % (sys.executable, os.path.join(ROOT, "tests", "fake_ytdlp.py")), FAKE_TONE=KICK, FAKE_CLIP=fix["clip"])
ms.FIX["tone"] = KICK
from pulsar import app
FAILS = []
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
call("POST", "/api/sc/add", {"sc_id": "1001", "title": "Kick"})
for _ in range(200):
    if call("GET", "/api/jobs")["active"] == 0: break
    time.sleep(0.1)
tid = call("GET", "/api/state")["tracks"][0]["id"]
SAMPLE = """async () => {
  const out = [];
  for (let k = 0; k < 60; k++) {
    const bars = [...document.querySelectorAll('.row.cur .eq i')].map(i => { const m = /scaleY\\(([\\d.]+)\\)/.exec(i.style.transform); return m ? +m[1] : null; });
    out.push(bars); await new Promise(r => setTimeout(r, 50));
  }
  return out;
}"""
from playwright.sync_api import sync_playwright
with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"]); pg = br.new_page(viewport={"width": 1280, "height": 800}); pg.goto(URL); pg.wait_for_timeout(1500)
    pg.evaluate("location.hash = '#/library'"); pg.wait_for_timeout(1200)
    pg.evaluate("(id) => import('/static/js/player.js').then(m => m.play(id, [id]))", tid); pg.wait_for_timeout(2500)
    pr = pg.evaluate("import('/static/js/beat.js').then(m => m.probe())")
    ok("модуль ритма запущен и видит полоски", pr["running"] and pr["n"] >= 2, pr)
    s = pg.evaluate(SAMPLE)
    bass = [r[0] for r in s if r and r[0] is not None]; high = [r[2] for r in s if r and len(r) > 2 and r[2] is not None]
    ok("полоски получают высоту из звука", len(bass) >= 50, s[:5])
    if bass:
        # сколько раз за 3 секунды бас подпрыгнул: бочка бьёт 2 раза в секунду → около 6
        ups = sum(1 for a, b in zip(bass, bass[1:]) if b - a > 0.3)
        ok("бас подпрыгивает в такт бочке (≈ 6 ударов за 3 с)", 4 <= ups <= 8, (ups, bass))
        ok("бас ходит от низа до верха", max(bass) > 0.85 and min(bass) < 0.5, (min(bass), max(bass)))
        ok("ровный тон 3 кГц держит верхнюю полоску ровно и высоко", min(high) > 0.7 and max(high) - min(high) < 0.3, (min(high), max(high)))
    anims = pg.evaluate("[...document.querySelectorAll('.is-eq i, .row .eq i')].map(i => getComputedStyle(i).animationName)")
    ok("готовой CSS-анимации у полосок больше нет", all(a == "none" for a in anims), anims)
    row = pg.evaluate("[...document.querySelectorAll('.row.cur .eq i')].map(i => i.style.transform)")
    ok("у играющей строки полоски тоже под бит", len(row) == 3 and all("scaleY" in x for x in row), row)
    pg.evaluate("import('/static/js/player.js').then(m => m.audio.pause())"); pg.wait_for_timeout(500)
    p2 = pg.evaluate("import('/static/js/beat.js').then(m => m.probe())")
    st = pg.evaluate("[...document.querySelectorAll('.row.cur .eq i')].map(i => i.style.transform)")
    ok("на паузе ритм останавливается, полоски опускаются", not p2["running"] and all(x == "" for x in st), (p2, st))
    pg.evaluate("import('/static/js/settings.js').then(m => m.apply({ beatBars: false }))")
    pg.evaluate("import('/static/js/player.js').then(m => m.audio.play())"); pg.wait_for_timeout(800)
    p3 = pg.evaluate("import('/static/js/beat.js').then(m => m.probe())")
    ok("настройка «Полоски под бит» выключает движение", not p3["running"], p3)
    br.close()
print("РИТМ ОК" if not FAILS else "ПРОБЛЕМЫ: %s" % FAILS)
sys.exit(1 if FAILS else 0)
