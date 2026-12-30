"""Открывает окно плеера.

Chrome и другие Chromium-браузеры запускаются в режиме --app (окно без вкладок и адресной строки).
Firefox запускается с отдельным профилем, в котором панели вкладок и адресной строки скрыты.
Edge выбирается в последнюю очередь, только если больше ничего не установлено.
"""
import json
import os
import shutil
import subprocess
import sys
import webbrowser

from . import config

LABELS = {"chrome": "Chrome", "firefox": "Firefox", "brave": "Brave", "vivaldi": "Vivaldi",
          "chromium": "Chromium", "edge": "Edge"}
AUTO_ORDER = ["chrome", "firefox", "brave", "vivaldi", "chromium", "edge"]

# Флаги отключают фоновые службы Chromium (синхронизация, обновления, переводчик, MediaRouter).
# Последняя строка включает в движке режим для слабых компьютеров: меньше запасов картинок и кода, вид тот же.
# Открытое окно с ним занимает примерно на треть меньше памяти (замеры в docs/performance.md).
LEAN_FLAGS = [
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync",
    "--disable-translate", "--disable-background-networking", "--disable-component-update",
    "--disable-breakpad", "--disable-default-apps", "--disable-domain-reliability",
    "--disable-features=Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,CalculateNativeWinOcclusion",
    "--renderer-process-limit=1", "--autoplay-policy=no-user-gesture-required", "--enable-features=OverlayScrollbar",
    "--enable-low-end-device-mode", "--js-flags=--optimize-for-size", "--num-raster-threads=1", "--disable-component-extensions-with-background-pages",
]

_WIN = {  # путь относительно Program Files / LOCALAPPDATA
    "chrome": ("Google", "Chrome", "Application", "chrome.exe"),
    "firefox": ("Mozilla Firefox", "firefox.exe"),
    "brave": ("BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    "vivaldi": ("Vivaldi", "Application", "vivaldi.exe"),
    "chromium": ("Chromium", "Application", "chrome.exe"),
    "edge": ("Microsoft", "Edge", "Application", "msedge.exe"),
}
_WIN_EXE = {"chrome": "chrome.exe", "firefox": "firefox.exe", "edge": "msedge.exe", "brave": "brave.exe"}
_MAC = {
    "chrome": "Google Chrome", "firefox": "Firefox", "brave": "Brave Browser",
    "vivaldi": "Vivaldi", "chromium": "Chromium", "edge": "Microsoft Edge",
}
_MAC_BIN = {"firefox": "firefox"}
_LINUX = {
    "chrome": ["google-chrome", "google-chrome-stable"],
    "firefox": ["firefox", "firefox-esr"],
    "brave": ["brave-browser", "brave"],
    "vivaldi": ["vivaldi", "vivaldi-stable"],
    "chromium": ["chromium", "chromium-browser"],
    "edge": ["microsoft-edge", "microsoft-edge-stable"],
}


def _win_registry(exe):
    try:
        import winreg
    except ImportError:
        return
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\%s" % exe) as k:
                v = winreg.QueryValue(k, None)
                if v:
                    yield v.strip('"')
        except OSError:
            continue


def _paths(name):
    """Возможные пути к исполняемому файлу браузера. Единственное место, зависящее от системы."""
    if sys.platform == "win32":
        for env in ("PROGRAMFILES", "PROGRAMW6432", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
            root = os.environ.get(env)
            if root and name in _WIN:
                yield os.path.join(root, *_WIN[name])
        if name in _WIN_EXE:
            yield from _win_registry(_WIN_EXE[name])
    elif sys.platform == "darwin":
        app = _MAC.get(name)
        if app:
            for base in ("/Applications", os.path.expanduser("~/Applications")):
                yield "%s/%s.app/Contents/MacOS/%s" % (base, app, _MAC_BIN.get(name, app))
    else:
        for n in _LINUX.get(name, []):
            p = shutil.which(n)
            if p:
                yield p


def detect():
    """{'chrome': путь, ...} только для установленных браузеров."""
    found = {}
    for name in AUTO_ORDER:
        for p in _paths(name):
            if p and os.path.isfile(p):
                found[name] = p
                break
    return found


def saved_choice():
    try:
        with open(config.SETTINGS_PATH, "r", encoding="utf-8") as f:
            return str(json.load(f).get("browser") or "auto")
    except (OSError, ValueError, AttributeError):
        return "auto"


def choose(pref="auto"):
    """(имя, путь) браузера для окна или (None, None). Порядок: выбор пользователя, Chrome, Firefox, …, Edge."""
    forced = os.environ.get("PULSAR_BROWSER")
    if forced:
        p = forced if os.path.isfile(forced) else shutil.which(forced)
        if p:
            return ("firefox" if "firefox" in os.path.basename(p).lower() else "chromium"), p
    found = detect()
    if pref in found:
        return pref, found[pref]
    for n in AUTO_ORDER:
        if n in found:
            return n, found[n]
    return None, None


# ---------------------------------------------------------------- Chromium
def _chromium(name, exe, url):
    profile = os.path.join(config.DATA, "browser-" + name)
    os.makedirs(profile, exist_ok=True)
    args = [exe, "--app=" + url, "--user-data-dir=" + profile, "--window-size=1320,840"] + LEAN_FLAGS
    if os.environ.get("PULSAR_NO_SANDBOX"):
        args.append("--no-sandbox")
    return _spawn(args)


# ---------------------------------------------------------------- Firefox
FIREFOX_PREFS = {
    # окно без панелей: userChrome.css подключается этим параметром; системная рамка остаётся для кнопок окна
    "toolkit.legacyUserProfileCustomizations.stylesheets": True,
    "browser.tabs.inTitlebar": 0,
    # тихий запуск
    "browser.shell.checkDefaultBrowser": False,
    "browser.startup.page": 0,
    "browser.startup.homepage_override.mstone": "ignore",
    "browser.aboutwelcome.enabled": False,
    "browser.tabs.warnOnClose": False,
    "browser.sessionstore.resume_from_crash": False,
    "datareporting.policy.dataSubmissionEnabled": False,
    "datareporting.healthreport.uploadEnabled": False,
    "toolkit.telemetry.enabled": False,
    "app.shield.optoutstudies.enabled": False,
    "extensions.pocket.enabled": False,
    "browser.newtabpage.enabled": False,
    "media.autoplay.default": 0,                 # звук без нажатия: плеер продолжает играть после перезапуска
    "media.autoplay.blocking_policy": 0,
    "media.autoplay.block-webaudio": False,      # иначе Web Audio (эквалайзер, визуализатор) стартует «уснувшим»
    "media.autoplay.enabled.user-gestures-needed": False,
    # экономия памяти: один процесс для страниц, без кэша перешедших страниц, небольшой кэш в памяти
    "browser.preferences.defaultPerformanceSettings.enabled": False,
    "dom.ipc.processCount": 1,
    "browser.sessionhistory.max_total_viewers": 0,
    "browser.cache.memory.capacity": 32768,
    # окно открывает одну свою страницу: запасные процессы, переводчик и встроенный ИИ ей не нужны
    "dom.ipc.processPrelaunch.enabled": False,
    "browser.translations.enable": False,
    "browser.ml.enable": False,
}
FIREFOX_CSS = """@namespace url("http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul");
/* Velvet Needle: скрываем вкладки, адресную строку и закладки, остаётся только страница плеера */
#TabsToolbar, #nav-bar, #PersonalToolbar, #toolbar-menubar, #sidebar-main, #sidebar-box { visibility: collapse !important; }
"""


def _js(v):
    return "true" if v is True else "false" if v is False else json.dumps(v)


def screen_hz():
    """Частота самого быстрого экрана или 0, если узнать не вышло."""
    if sys.platform != "win32":
        return 0
    try:
        import ctypes
        from ctypes import wintypes as W

        class DEVMODE(ctypes.Structure):
            _fields_ = [("name", W.WCHAR * 32), ("ver", W.WORD * 2), ("size", W.WORD), ("extra", W.WORD), ("fields", W.DWORD),
                        ("pos", W.LONG * 2), ("orient", W.DWORD * 2), ("print", ctypes.c_short * 5), ("form", W.WCHAR * 32),
                        ("log", W.WORD), ("bits", W.DWORD), ("w", W.DWORD), ("h", W.DWORD), ("flags", W.DWORD), ("hz", W.DWORD),
                        ("rest", W.DWORD * 8)]

        class DEVICE(ctypes.Structure):
            _fields_ = [("size", W.DWORD), ("name", W.WCHAR * 32), ("text", W.WCHAR * 128), ("state", W.DWORD),
                        ("id", W.WCHAR * 128), ("key", W.WCHAR * 128)]
        user, best, i = ctypes.WinDLL("user32"), 0, 0
        while True:
            dev = DEVICE(size=ctypes.sizeof(DEVICE))
            if not user.EnumDisplayDevicesW(None, i, ctypes.byref(dev), 0):
                return best
            i += 1
            mode = DEVMODE(size=ctypes.sizeof(DEVMODE))
            if dev.state & 1 and user.EnumDisplaySettingsW(dev.name, -1, ctypes.byref(mode)):
                best = max(best, mode.hz)
    except (OSError, AttributeError, ValueError):
        return 0


def frame_rate(hz):
    """Сколько раз в секунду Firefox рисует окно. На быстрых экранах (120, 144 Гц и больше) плееру хватает 60:
    видеопроцесс тратит в разы меньше. -1 — вровень с экраном, как обычно."""
    return 60 if hz >= 110 else -1


def write_firefox_profile(profile):
    os.makedirs(os.path.join(profile, "chrome"), exist_ok=True)
    with open(os.path.join(profile, "user.js"), "w", encoding="utf-8") as f:
        f.write("// Создано Velvet Needle. Файл перезаписывается при каждом запуске.\n")
        for k, v in {"layout.frame_rate": frame_rate(screen_hz()), **FIREFOX_PREFS}.items():
            f.write('user_pref("%s", %s);\n' % (k, _js(v)))
    with open(os.path.join(profile, "chrome", "userChrome.css"), "w", encoding="utf-8") as f:
        f.write(FIREFOX_CSS)


def _firefox(exe, url):
    profile = os.path.join(config.DATA, "firefox-profile")
    write_firefox_profile(profile)
    # без -no-remote: иначе второй запуск при открытом плеере кончался окном «Firefox уже запущен».
    # Обычный Firefox пользователя не затрагивается: запросы принимает только окно с этим же профилем.
    args = [exe, "-profile", profile, "-new-window", url]
    if sys.platform == "win32":
        args.insert(1, "-wait-for-browser")  # иначе лаунчер Firefox сразу завершается, а браузер живёт отдельно
    return _spawn(args)


def _spawn(args):
    kw = {}
    if sys.platform != "win32":
        kw["start_new_session"] = True
    return subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kw)


def open_window(url, pref=None):
    """Запускает окно. Возвращает Popen или None, если пришлось открыть обычный браузер."""
    name, exe = choose(pref if pref is not None else saved_choice())
    if not exe:
        webbrowser.open(url)
        return None
    try:
        return _firefox(exe, url) if name == "firefox" else _chromium(name, exe, url)
    except OSError:
        webbrowser.open(url)
        return None
