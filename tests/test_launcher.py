"""Проверка выбора браузера и параметров запуска: python tests/test_launcher.py
Браузеры подменяются пустыми исполняемыми файлами, ничего реально не запускается."""
import json
import os
import stat
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp(prefix="pulsar-launch-")
os.environ["PULSAR_DATA"] = os.path.join(tmp, "data")
os.environ.pop("PULSAR_BROWSER", None)
os.environ.pop("PULSAR_NO_SANDBOX", None)
from pulsar import config, launcher  # noqa: E402

fails = []


def ok(name, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + name + ((" — %s" % (extra,)) if (extra != "" and not cond) else ""))
    if not cond:
        fails.append(name)


def make_bin(folder, *names):
    os.makedirs(folder, exist_ok=True)
    for n in names:
        p = os.path.join(folder, n)
        with open(p, "w") as f:
            f.write("#!/bin/sh\n")
        os.chmod(p, os.stat(p).st_mode | stat.S_IXUSR)


calls, opened = [], []
launcher._spawn = lambda args: calls.append(args) or "proc"
launcher.webbrowser.open = lambda url: opened.append(url)


def setup_linux(*names):
    sys.platform = "linux"  # поиск по PATH есть только на Linux: на Windows и macOS проверяем его с подменённой платформой
    d = os.path.join(tmp, "bin-%d" % len(os.listdir(tmp)))
    make_bin(d, *names)
    os.environ["PATH"] = d
    calls.clear(); opened.clear()


print("Выбор браузера (Linux, поиск по PATH)")
setup_linux("microsoft-edge", "firefox", "google-chrome")
ok("найдены все три", set(launcher.detect()) == {"chrome", "firefox", "edge"}, launcher.detect())
ok("авто: Chrome раньше Firefox и Edge", launcher.choose("auto")[0] == "chrome")
ok("явный выбор Firefox", launcher.choose("firefox")[0] == "firefox")
ok("явный выбор Edge уважается", launcher.choose("edge")[0] == "edge")
ok("неизвестное значение = авто", launcher.choose("netscape")[0] == "chrome")

setup_linux("microsoft-edge", "firefox")
ok("без Chrome авто берёт Firefox, а не Edge", launcher.choose("auto")[0] == "firefox")
ok("выбранный, но не установленный Chrome → запасной по порядку", launcher.choose("chrome")[0] == "firefox")

setup_linux("microsoft-edge")
ok("Edge только если больше ничего нет", launcher.choose("auto")[0] == "edge")

setup_linux("brave-browser", "vivaldi", "chromium")
ok("порядок: Brave, Vivaldi, Chromium", [n for n in launcher.detect()] == ["brave", "vivaldi", "chromium"], list(launcher.detect()))
ok("авто берёт Brave", launcher.choose("auto")[0] == "brave")

setup_linux()
ok("ничего не найдено → (None, None)", launcher.choose("auto") == (None, None))
ok("запасной вариант: обычная вкладка", launcher.open_window("http://x/", "auto") is None and opened == ["http://x/"], opened)

print("Переменная PULSAR_BROWSER")
setup_linux("google-chrome")
fake_ff = os.path.join(tmp, "custom", "firefox")
make_bin(os.path.dirname(fake_ff), "firefox")
os.environ["PULSAR_BROWSER"] = fake_ff
ok("путь к Firefox определяется как Firefox", launcher.choose("auto") == ("firefox", fake_ff), launcher.choose("auto"))
os.environ["PULSAR_BROWSER"] = "google-chrome"
ok("имя в PATH тоже работает", launcher.choose("firefox")[0] == "chromium" and launcher.choose("firefox")[1].lower().endswith("google-chrome"))
os.environ["PULSAR_BROWSER"] = "/нет/такого/файла"
ok("несуществующий путь игнорируется", launcher.choose("auto")[0] == "chrome")
del os.environ["PULSAR_BROWSER"]

print("Параметры запуска")
setup_linux("google-chrome", "firefox", "microsoft-edge")
proc = launcher.open_window("http://127.0.0.1:47600/", "auto")
a = calls[-1]
ok("Chrome: запускается", proc == "proc" and a[0].lower().endswith("google-chrome"), a[:1])
ok("Chrome: режим --app с адресом", "--app=http://127.0.0.1:47600/" in a)
ok("Chrome: свой профиль внутри data", any(x.startswith("--user-data-dir=") and config.DATA in x and x.endswith("browser-chrome") for x in a), a)
ok("Chrome: без --no-sandbox по умолчанию", "--no-sandbox" not in a)
os.environ["PULSAR_NO_SANDBOX"] = "1"
launcher.open_window("http://x/", "chrome")
ok("--no-sandbox по запросу", "--no-sandbox" in calls[-1])
del os.environ["PULSAR_NO_SANDBOX"]

launcher.open_window("http://x/", "edge")
ok("Edge: свой профиль, не общий с Chrome", any(x.endswith("browser-edge") for x in calls[-1]), calls[-1])

launcher.open_window("http://127.0.0.1:47600/", "firefox")
a = calls[-1]
prof = os.path.join(config.DATA, "firefox-profile")
ok("Firefox: отдельный профиль", a[1:3] == ["-profile", prof], a)
ok("Firefox: без -no-remote, иначе второй запуск при открытом окне показывает «Firefox уже запущен»", "-no-remote" not in a)
ok("Firefox: адрес в новом окне", a[-2:] == ["-new-window", "http://127.0.0.1:47600/"], a)
uj = open(os.path.join(prof, "user.js"), encoding="utf-8").read()
ok("user.js: включён userChrome", 'user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);' in uj)
ok("user.js: нет запасных процессов и переводчика", 'user_pref("dom.ipc.processPrelaunch.enabled", false);' in uj and 'user_pref("browser.translations.enable", false);' in uj)
ok("user.js: частота рисования записана всегда (прежняя не застревает)", 'user_pref("layout.frame_rate", %d);' % launcher.frame_rate(launcher.screen_hz()) in uj)
ok("частота рисования: обычный экран не трогаем, быстрый — 60", [launcher.frame_rate(h) for h in (0, 59, 60, 75, 100, 120, 144, 165, 240)] == [-1, -1, -1, -1, -1, 60, 60, 60, 60])
ok("user.js: автовоспроизведение разрешено", 'user_pref("media.autoplay.default", 0);' in uj)
ok("user.js: булевы значения в нижнем регистре, числа без кавычек", 'user_pref("dom.ipc.processCount", 1);' in uj and "True" not in uj and "False" not in uj)
css = open(os.path.join(prof, "chrome", "userChrome.css"), encoding="utf-8").read()
ok("userChrome.css скрывает вкладки и адресную строку", "#TabsToolbar" in css and "#nav-bar" in css and "collapse" in css)

print("Выбор из settings.json")
os.makedirs(config.DATA, exist_ok=True)
ok("нет файла → auto", launcher.saved_choice() == "auto")
with open(config.SETTINGS_PATH, "w", encoding="utf-8") as f:
    json.dump({"browser": "firefox", "theme": "x"}, f)
ok("читается ключ browser", launcher.saved_choice() == "firefox")
calls.clear()
launcher.open_window("http://x/")
ok("open_window без аргумента берёт выбор из настроек", calls and calls[-1][1] == "-profile", calls)
with open(config.SETTINGS_PATH, "w", encoding="utf-8") as f:
    f.write("{не json")
ok("битый файл → auto", launcher.saved_choice() == "auto")

print("Ошибка запуска")
def boom(args):
    raise OSError("нет прав")
launcher._spawn = boom
opened.clear()
ok("OSError → обычная вкладка", launcher.open_window("http://x/", "chrome") is None and opened == ["http://x/"])
launcher._spawn = lambda args: calls.append(args) or "proc"

print("Windows: пути в Program Files и LOCALAPPDATA")
root = os.path.join(tmp, "win")
pf, pf86, local = (os.path.join(root, n) for n in ("pf", "pf86", "local"))
make_bin(os.path.join(pf86, "Mozilla Firefox"), "firefox.exe")
make_bin(os.path.join(local, "Google", "Chrome", "Application"), "chrome.exe")
make_bin(os.path.join(pf86, "Microsoft", "Edge", "Application"), "msedge.exe")
real_platform = sys.platform
saved_env = {k: os.environ.get(k) for k in ("PROGRAMFILES", "PROGRAMW6432", "PROGRAMFILES(X86)", "LOCALAPPDATA")}
try:
    sys.platform = "win32"
    os.environ.update({"PROGRAMFILES": pf, "PROGRAMW6432": pf, "PROGRAMFILES(X86)": pf86, "LOCALAPPDATA": local})
    found = launcher.detect()
    ok("Chrome из LOCALAPPDATA, Firefox и Edge из Program Files (x86)", set(found) == {"chrome", "firefox", "edge"}, found)
    ok("Windows: авто берёт Chrome, а не Edge", launcher.choose("auto")[0] == "chrome")
    launcher.open_window("http://x/", "firefox")
    ok("Windows: Firefox запускается с -wait-for-browser", calls[-1][1] == "-wait-for-browser", calls[-1])
finally:
    sys.platform = real_platform
    for k, v in saved_env.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v

print()
if fails:
    print("ПРОВАЛЕНО: %d" % len(fails))
    sys.exit(1)
print("ЗАПУСК ОКНА ОК")
