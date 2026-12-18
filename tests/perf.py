"""Замер нагрузки: процессор и память браузера в разных режимах (нужны playwright и ffmpeg).  python tests/perf.py"""
import json, os, subprocess, sys, tempfile, threading, time, urllib.request
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT); sys.path.insert(0, ROOT + "/tests")
tmp = tempfile.mkdtemp(prefix="perf-")
import mock_services as ms
fix = ms.make_fixtures(tmp + "/fix")
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i",
  "aevalsrc=0.30*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*0.5*t))+0.18*sin(2*PI*330*t)+0.08*sin(2*PI*880*t)|0.30*sin(2*PI*220*t+1.1)+0.18*sin(2*PI*495*t)+0.08*sin(2*PI*660*t):d=120",
  "-c:a", "libmp3lame", "-b:a", "128k", fix["tone"]], check=True)
base, _ = ms.start()
os.environ.update(PULSAR_DATA=tmp + "/data", PULSAR_SC_SITE=base, PULSAR_SC_API=base, PULSAR_LRC=base, PULSAR_NETEASE=base, PULSAR_OVH=base,
                  PULSAR_YTDLP="%s %s" % (sys.executable, ROOT + "/tests/fake_ytdlp.py"), FAKE_TONE=fix["tone"], FAKE_CLIP=fix["clip"])
from pulsar import app
srv = app.create_server(0); URL = "http://127.0.0.1:%d" % srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
def call(m, p, b=None):
    r = urllib.request.Request(URL + p, data=json.dumps(b).encode() if b is not None else None, method=m, headers={"X-Pulsar": "1", "Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(r, timeout=30).read().decode() or "null")
for sid in ("1001", "1002", "1003", "1004"):
    call("POST", "/api/sc/add", {"sc_id": sid})
for _ in range(150):
    if call("GET", "/api/jobs")["active"] == 0: break
    time.sleep(.2)
t = call("GET", "/api/state")["tracks"][0]
lines = "\n".join("[%02d:%05.2f] Line number %d with several words to sing along" % (int(i * 2.5 // 60), (i * 2.5) % 60, i) for i in range(48))
call("PUT", "/api/lyrics/%d" % t["id"], {"text": lines})
CLK = os.sysconf("SC_CLK_TCK")
def chrome_cpu():
    tot, rss = 0, 0
    for pid in os.listdir("/proc"):
        if not pid.isdigit(): continue
        try:
            cmd = open("/proc/%s/cmdline" % pid, "rb").read()
            if b"chrom" not in cmd and b"headless_shell" not in cmd: continue
            st = open("/proc/%s/stat" % pid).read().rsplit(")", 1)[1].split()
            tot += int(st[11]) + int(st[12])
            try:  # PSS: общие страницы делятся между процессами, сумма ближе к тому, что показывает диспетчер задач
                rss += int([l for l in open("/proc/%s/smaps_rollup" % pid) if l.startswith("Pss:")][0].split()[1]) * 1024
            except (OSError, IndexError):
                rss += int(open("/proc/%s/statm" % pid).read().split()[1]) * 4096
        except OSError: pass
    return tot / CLK, rss / 2**20
from playwright.sync_api import sync_playwright
W = int(os.environ.get("SEC", "8"))
with sync_playwright() as pw:
    from pulsar import launcher
    br = pw.chromium.launch(args=[f for f in launcher.LEAN_FLAGS if not f.startswith("--renderer")] if os.environ.get("LEAN", "1") == "1" else ["--autoplay-policy=no-user-gesture-required"])
    pg = br.new_context(viewport={"width": 1360, "height": 860}).new_page()
    cdp = pg.context.new_cdp_session(pg); cdp.send("Performance.enable")
    def metrics():
        return {m["name"]: m["value"] for m in cdp.send("Performance.getMetrics")["metrics"]}
    pg.goto(URL + "/"); pg.wait_for_selector(".home, .row"); pg.wait_for_timeout(1500)
    def measure(name):
        pg.wait_for_timeout(1500)
        c0, _ = chrome_cpu(); m0 = metrics(); t0 = time.time()
        pg.wait_for_timeout(W * 1000)
        c1, rss = chrome_cpu(); m1 = metrics(); dt = time.time() - t0
        d = lambda k: (m1.get(k, 0) - m0.get(k, 0)) / dt * 100
        print("%-34s CPU всего %5.1f%%  | главный поток: задачи %5.1f%% скрипт %4.1f%% стили %4.1f%% раскладка %4.1f%%  | память %4.0f МБ" % (
            name, (c1 - c0) / dt * 100, d("TaskDuration"), d("ScriptDuration"), d("RecalcStyleDuration"), d("LayoutDuration"), rss))
    SET = lambda p: pg.evaluate("p => import('/static/js/settings.js').then(m => m.apply(p))", p)
    only = os.environ.get("ONLY", "")
    def run(name, patch=None, before=None):
        if patch: SET(patch)
        if before: before()
        if only and only not in name: return
        measure(name)
    play = lambda: pg.evaluate("Promise.all([import('/static/js/player.js'), import('/static/js/store.js')]).then(([p, s]) => p.play(s.S.tracks[0].id, s.S.tracks.map(t => t.id)))")
    pause = lambda: pg.evaluate("import('/static/js/player.js').then(m => m.audio.pause())")
    if os.environ.get("BEAT") == "0":  # сравнение: полоски под бит выключены
        SET({"beatBars": False})
    run("пауза, по умолчанию")
    run("играет, по умолчанию", before=play)
    run("играет, стекло без преломления", {"glassRefract": False})
    run("играет, матовое стекло", {"glassStyle": "frosted"})
    run("играет, сплошное", {"glassStyle": "solid"})
    run("играет, островок", {"glassStyle": "liquid", "glassRefract": True, "island": True})
    run("играет, 3D шар", {"island": False, "bgStyle": "sphere"})
    run("играет, 3D волна", {"bgStyle": "wave"})
    run("пауза, 3D шар", {"bgStyle": "sphere"}, before=pause)
    run("играет, сияние", {"bgStyle": "aurora"}, before=play)
    SET({"bgStyle": "flat"})
    pg.keyboard.press("l"); pg.wait_for_timeout(800)
    for mode in ("bars", "ring", "scope", "off"):
        run("играет, текст + " + mode, {"viz": mode})
    run("караоке: без свечения", {"lyricsGlow": False})
    run("караоке: без заливки слов", {"lyricsFill": "off"})
    run("караоке: без текста", {"lyricsOn": False})
    SET({"lyricsGlow": True, "lyricsFill": "words", "lyricsOn": True, "viz": "bars"})
    run("пауза, экран открыт", before=pause)
    heap = pg.evaluate("performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1")
    print("JS heap: %s МБ" % heap)
    br.close()
