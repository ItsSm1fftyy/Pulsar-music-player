"""Островок поверх всех окон (только Windows).

Браузер так не умеет: у его окон есть рамка, и поверх других программ они не держатся. Поэтому островок рисует сама
Windows: слоистое окно с прозрачностью и GDI+, без сторонних библиотек. Страница плеера присылает трек, положение и вид
(update), а нажатия забирает долгим запросом (events). Окно живёт в своём потоке: Windows отдаёт события только тому
потоку, который окно создал.
"""
import base64
import binascii
import sys
import threading
import time
import traceback

SUPPORTED = sys.platform == "win32"
POLL = 15.0        # столько секунд ждёт запрос страницы, если нажатий нет
LOST = 6.0         # страница молчит дольше: её закрыли, островок прячется
MODES = ("mini", "track", "line")
SIZES = {"s": 0.84, "m": 1.0, "l": 1.25}


# ================================================================ состояние: общее для сервера и окна
def _num(v, lo, hi, default):
    try:
        v = float(v)
    except (TypeError, ValueError):
        return default
    return min(hi, max(lo, v)) if v == v else default


def _color(v, default):
    """'#rrggbbaa' → 0xAARRGGBB"""
    try:
        n = int(str(v).lstrip("#"), 16)
        return ((n & 0xFF) << 24) | (n >> 8) if len(str(v)) == 9 else default
    except ValueError:
        return default


def clean(d):
    """Всё, что прислала страница, приводится к ожидаемым типам и размерам."""
    def text(k, n):
        return " ".join(str(d.get(k) or "").split())[:n]
    lines = []
    for x in (d.get("lines") if isinstance(d.get("lines"), list) else [])[:3000]:
        if isinstance(x, list) and len(x) == 2:
            lines.append((_num(x[0], -60, 1e6, 0.0), " ".join(str(x[1] or "").split())[:300]))
    try:
        cover = base64.b64decode(str(d.get("cover") or "")[:400_000], validate=True)
    except (binascii.Error, ValueError):
        cover = b""
    return {
        "on": bool(d.get("on")), "show": bool(d.get("show")), "play": bool(d.get("play")),
        "pos": _num(d.get("pos"), 0, 1e6, 0.0), "dur": _num(d.get("dur"), 0, 1e6, 0.0), "rate": _num(d.get("rate"), 0.1, 8, 1.0),
        "title": text("title", 300), "artist": text("artist", 300), "win": str(d.get("win") or "")[:400],
        "lines": sorted(lines), "cover": cover,
        "mode": d.get("mode") if d.get("mode") in MODES else "track",
        "size": SIZES.get(str(d.get("size")), SIZES["s"]), "opacity": _num(d.get("opacity"), 0.2, 1, 0.9),
        "edge": d.get("edge") if d.get("edge") in ("t", "b", "l", "r") else "b", "f": _num(d.get("f"), 0, 1, 1.0),
        "mon": text("mon", 60), "away": bool(d.get("away")), "full": bool(d.get("full")), "pass": bool(d.get("pass")), "anim": d.get("anim") is not False,
        "bg": _color(d.get("bg"), 0xFF050507), "fg": _color(d.get("fg"), 0xFFF5F5F7), "dim": _color(d.get("dim"), 0x94F5F5F7),
        "acc": _color(d.get("acc"), 0xFFF5F5F7), "cv": _color(d.get("cv"), 0xFF3A3A42),
        "t_open": text("t_open", 60) or "Velvet Needle", "t_off": text("t_off", 60) or "×", "at": time.monotonic(),
    }


def position(st, now=None):
    """Где сейчас трек: страница присылает положение только при переменах, дальше считаем сами."""
    p = st["pos"] + ((now or time.monotonic()) - st["at"]) * st["rate"] if st["play"] else st["pos"]
    return min(p, st["dur"]) if st["dur"] else p


def line_at(lines, pos):
    """(строка текста, когда начнётся следующая). До первой строки и в проигрыше строки нет."""
    cur, nxt = "", None
    for t, s in lines:
        if t > pos:
            nxt = t
            break
        cur = s
    return cur, nxt


def place(work, w, h, edge, f, m):
    """Левый верхний угол островка: у края edge, f — доля вдоль края (0 — начало, 1 — конец)."""
    left, top, right, bottom = work
    if edge in "tb":
        return round(left + m + f * max(0, right - left - 2 * m - w)), (top + m if edge == "t" else bottom - m - h)
    return (left + m if edge == "l" else right - m - w), round(top + m + f * max(0, bottom - top - 2 * m - h))


def snap(work, x, y, w, h, m):
    """К какому краю прилипнуть после перетаскивания: (край, доля вдоль него). К углам и середине тянет чуть сильнее."""
    left, top, right, bottom = work
    edge = min((y - top, "t"), (bottom - y - h, "b"), (x - left, "l"), (right - x - w, "r"))[1]
    a, room = (x - left - m, right - left - 2 * m - w) if edge in "tb" else (y - top - m, bottom - top - 2 * m - h)
    f = min(1.0, max(0.0, a / room if room > 0 else 0.0))
    for stop, d in ((0.0, 0.05), (0.5, 0.03), (1.0, 0.05)):
        if abs(f - stop) < d:
            f = stop
    return edge, round(f, 4)


class Hub:
    """Связь страницы и окна. Нажатия получает та страница, которая последней прислала трек."""

    def __init__(self):
        self.cv = threading.Condition()
        self.state, self.owner, self.cmds, self.seq = None, "", [], 0
        self.waiting, self.seen, self.window = 0, 0.0, None

    def update(self, client, d):
        st = clean(d)
        with self.cv:
            if not st["on"] and client != self.owner:
                return  # выключила страница, которая островком не управляет
            self.state, self.owner, self.seen = st, client, time.monotonic()
            if SUPPORTED and st["on"] and (self.window is None or not self.window.is_alive()):
                self.window = Window(self)
                self.window.start()
            win = self.window
        if win:
            win.wake()

    def push(self, do, arg=None):
        with self.cv:
            self.seq += 1
            self.cmds = self.cmds[-20:] + [(self.seq, self.owner, do, arg)]
            self.cv.notify_all()

    def events(self, client, since, timeout=POLL):
        end = time.monotonic() + timeout
        with self.cv:
            self.waiting += 1
            try:
                while True:
                    got = [[c[2], c[3]] for c in self.cmds if c[0] > since and c[1] == client]
                    left = end - time.monotonic()
                    if got or left <= 0:
                        return {"v": self.seq, "cmds": got}
                    self.cv.wait(left)
            finally:
                self.waiting -= 1
                self.seen = time.monotonic()

    def alive(self):
        return self.waiting > 0 or time.monotonic() - self.seen < LOST

    def stop(self):
        win = self.window
        if win and win.is_alive():
            win.close()
            win.join(1.5)


HUB = Hub()


# ================================================================ окно
if SUPPORTED:
    import ctypes as C
    from ctypes import wintypes as W

    LRESULT = C.c_ssize_t
    WNDPROC = C.WINFUNCTYPE(LRESULT, W.HWND, W.UINT, W.WPARAM, W.LPARAM)
    ENUMPROC = C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
    HOOKPROC = C.WINFUNCTYPE(None, W.HANDLE, W.DWORD, W.HWND, W.LONG, W.LONG, W.DWORD, W.DWORD)
    MONPROC = C.WINFUNCTYPE(W.BOOL, W.HANDLE, W.HDC, C.POINTER(W.RECT), W.LPARAM)
    P, F, I = C.c_void_p, C.c_float, C.c_int

    class WNDCLASS(C.Structure):
        _fields_ = [("style", W.UINT), ("proc", WNDPROC), ("cls", I), ("extra", I), ("inst", W.HINSTANCE), ("icon", W.HANDLE),
                    ("cursor", W.HANDLE), ("brush", W.HANDLE), ("menu", W.LPCWSTR), ("name", W.LPCWSTR)]

    class BLEND(C.Structure):
        _fields_ = [("op", C.c_ubyte), ("flags", C.c_ubyte), ("alpha", C.c_ubyte), ("fmt", C.c_ubyte)]

    class BITMAPINFO(C.Structure):
        _fields_ = [("size", W.DWORD), ("w", W.LONG), ("h", W.LONG), ("planes", W.WORD), ("bits", W.WORD), ("comp", W.DWORD),
                    ("img", W.DWORD), ("xp", W.LONG), ("yp", W.LONG), ("used", W.DWORD), ("imp", W.DWORD), ("colors", W.DWORD * 3)]

    class MONITORINFO(C.Structure):
        _fields_ = [("size", W.DWORD), ("mon", W.RECT), ("work", W.RECT), ("flags", W.DWORD), ("name", W.WCHAR * 32)]

    class TRACK(C.Structure):
        _fields_ = [("size", W.DWORD), ("flags", W.DWORD), ("hwnd", W.HWND), ("time", W.DWORD)]

    class CURSORINFO(C.Structure):
        _fields_ = [("size", W.DWORD), ("flags", W.DWORD), ("cursor", W.HANDLE), ("pt", W.POINT)]

    class GPINPUT(C.Structure):
        _fields_ = [("ver", C.c_uint32), ("cb", P), ("no_thread", W.BOOL), ("no_codecs", W.BOOL)]

    class RECTF(C.Structure):
        _fields_ = [("x", F), ("y", F), ("w", F), ("h", F)]

    class POINTF(C.Structure):
        _fields_ = [("x", F), ("y", F)]

    def _bind(dll, table):
        """Свои экземпляры библиотек с описанными типами: без них 64-битные дескрипторы обрезаются до 32 бит."""
        lib = C.WinDLL(dll, use_last_error=True)
        for name, res, args in table:
            fn = getattr(lib, name)
            fn.restype, fn.argtypes = res, args
        return lib

    U = _bind("user32", [
        ("RegisterClassW", W.ATOM, [C.POINTER(WNDCLASS)]), ("UnregisterClassW", W.BOOL, [W.LPCWSTR, W.HINSTANCE]),
        ("CreateWindowExW", W.HWND, [W.DWORD, W.LPCWSTR, W.LPCWSTR, W.DWORD, I, I, I, I, W.HWND, W.HANDLE, W.HINSTANCE, P]),
        ("DefWindowProcW", LRESULT, [W.HWND, W.UINT, W.WPARAM, W.LPARAM]), ("DestroyWindow", W.BOOL, [W.HWND]),
        ("GetMessageW", I, [C.POINTER(W.MSG), W.HWND, W.UINT, W.UINT]), ("DispatchMessageW", LRESULT, [C.POINTER(W.MSG)]),
        ("PostMessageW", W.BOOL, [W.HWND, W.UINT, W.WPARAM, W.LPARAM]), ("PostQuitMessage", None, [I]),
        ("SetTimer", P, [W.HWND, P, W.UINT, P]), ("KillTimer", W.BOOL, [W.HWND, P]), ("ShowWindow", W.BOOL, [W.HWND, I]),
        ("SetWindowPos", W.BOOL, [W.HWND, W.HWND, I, I, I, I, W.UINT]), ("GetWindowLongW", W.LONG, [W.HWND, I]),
        ("SetWindowLongW", W.LONG, [W.HWND, I, W.LONG]), ("GetDC", W.HDC, [W.HWND]), ("ReleaseDC", I, [W.HWND, W.HDC]),
        ("UpdateLayeredWindow", W.BOOL, [W.HWND, W.HDC, C.POINTER(W.POINT), C.POINTER(W.SIZE), W.HDC, C.POINTER(W.POINT), W.DWORD,
                                         C.POINTER(BLEND), W.DWORD]),
        ("GetCursorInfo", W.BOOL, [C.POINTER(CURSORINFO)]), ("GetWindow", W.HWND, [W.HWND, W.UINT]),
        ("GetCursorPos", W.BOOL, [C.POINTER(W.POINT)]), ("SetCapture", W.HWND, [W.HWND]), ("ReleaseCapture", W.BOOL, []),
        ("TrackMouseEvent", W.BOOL, [C.POINTER(TRACK)]), ("LoadCursorW", W.HANDLE, [W.HINSTANCE, P]), ("SetCursor", W.HANDLE, [W.HANDLE]),
        ("MonitorFromPoint", W.HANDLE, [W.POINT, W.DWORD]), ("GetMonitorInfoW", W.BOOL, [W.HANDLE, C.POINTER(MONITORINFO)]),
        ("EnumDisplayMonitors", W.BOOL, [W.HDC, C.POINTER(W.RECT), MONPROC, W.LPARAM]), ("GetForegroundWindow", W.HWND, []),
        ("GetWindowRect", W.BOOL, [W.HWND, C.POINTER(W.RECT)]), ("GetClassNameW", I, [W.HWND, W.LPWSTR, I]),
        ("GetWindowTextW", I, [W.HWND, W.LPWSTR, I]), ("EnumWindows", W.BOOL, [ENUMPROC, W.LPARAM]), ("IsWindowVisible", W.BOOL, [W.HWND]),
        ("IsIconic", W.BOOL, [W.HWND]), ("SetForegroundWindow", W.BOOL, [W.HWND]),
        ("CreatePopupMenu", W.HANDLE, []),
        ("AppendMenuW", W.BOOL, [W.HANDLE, W.UINT, P, W.LPCWSTR]), ("DestroyMenu", W.BOOL, [W.HANDLE]),
        ("SetWinEventHook", W.HANDLE, [W.DWORD, W.DWORD, W.HMODULE, HOOKPROC, W.DWORD, W.DWORD, W.DWORD]), ("UnhookWinEvent", W.BOOL, [W.HANDLE]),
        ("TrackPopupMenu", I, [W.HANDLE, W.UINT, I, I, I, W.HWND, P])])
    G = _bind("gdi32", [
        ("CreateCompatibleDC", W.HDC, [W.HDC]), ("DeleteDC", W.BOOL, [W.HDC]), ("SelectObject", W.HANDLE, [W.HDC, W.HANDLE]),
        ("DeleteObject", W.BOOL, [W.HANDLE]),
        ("CreateDIBSection", W.HANDLE, [W.HDC, C.POINTER(BITMAPINFO), W.UINT, C.POINTER(P), W.HANDLE, W.DWORD])])
    K = _bind("kernel32", [("GetModuleHandleW", W.HMODULE, [W.LPCWSTR])])
    SHL = _bind("shlwapi", [("SHCreateMemStream", P, [C.c_char_p, W.UINT])])
    GP = _bind("gdiplus", [
        ("GdiplusStartup", I, [C.POINTER(P), C.POINTER(GPINPUT), P]), ("GdiplusShutdown", None, [P]),
        ("GdipCreateBitmapFromScan0", I, [I, I, I, I, P, C.POINTER(P)]), ("GdipCreateBitmapFromStream", I, [P, C.POINTER(P)]),
        ("GdipDisposeImage", I, [P]), ("GdipGetImageGraphicsContext", I, [P, C.POINTER(P)]), ("GdipDeleteGraphics", I, [P]),
        ("GdipSetSmoothingMode", I, [P, I]), ("GdipSetTextRenderingHint", I, [P, I]), ("GdipSetInterpolationMode", I, [P, I]),
        ("GdipSetPixelOffsetMode", I, [P, I]), ("GdipGraphicsClear", I, [P, W.DWORD]), ("GdipSetClipRect", I, [P, F, F, F, F, I]),
        ("GdipResetClip", I, [P]), ("GdipFlush", I, [P, I]), ("GdipCreateSolidFill", I, [W.DWORD, C.POINTER(P)]), ("GdipDeleteBrush", I, [P]),
        ("GdipCreateTexture", I, [P, I, C.POINTER(P)]), ("GdipTranslateTextureTransform", I, [P, F, F, I]),
        ("GdipScaleTextureTransform", I, [P, F, F, I]), ("GdipCreatePath", I, [I, C.POINTER(P)]), ("GdipDeletePath", I, [P]),
        ("GdipAddPathArc", I, [P, F, F, F, F, F, F]), ("GdipClosePathFigure", I, [P]), ("GdipFillPath", I, [P, P, P]),
        ("GdipDrawPath", I, [P, P, P]), ("GdipCreatePen1", I, [W.DWORD, F, I, C.POINTER(P)]), ("GdipDeletePen", I, [P]),
        ("GdipDrawArc", I, [P, P, F, F, F, F, F, F]), ("GdipFillPolygon", I, [P, P, C.POINTER(POINTF), I, I]),
        ("GdipDrawImageRect", I, [P, P, F, F, F, F]), ("GdipCreateFontFamilyFromName", I, [W.LPCWSTR, P, C.POINTER(P)]),
        ("GdipGetGenericFontFamilySansSerif", I, [C.POINTER(P)]), ("GdipDeleteFontFamily", I, [P]),
        ("GdipCreateFont", I, [P, F, I, I, C.POINTER(P)]), ("GdipDeleteFont", I, [P]),
        ("GdipStringFormatGetGenericTypographic", I, [C.POINTER(P)]), ("GdipCloneStringFormat", I, [P, C.POINTER(P)]),
        ("GdipDeleteStringFormat", I, [P]), ("GdipSetStringFormatFlags", I, [P, I]), ("GdipSetStringFormatTrimming", I, [P, I]),
        ("GdipSetStringFormatLineAlign", I, [P, I]),
        ("GdipDrawString", I, [P, W.LPCWSTR, I, P, C.POINTER(RECTF), P, P]),
        ("GdipMeasureString", I, [P, W.LPCWSTR, I, P, C.POINTER(RECTF), P, C.POINTER(RECTF), P, P])])

    WS_POPUP, EX_LAYERED, EX_TOPMOST, EX_TOOL, EX_NOACTIVATE, EX_THROUGH = 0x80000000, 0x80000, 0x8, 0x80, 0x8000000, 0x20
    WM_WAKE, WM_BYE, TIMER = 0x8001, 0x8002, 1
    PARGB = 0xE200B
    TEXT_W, LINE_W, BIG = 230, 320, (344, 64)   # наибольшая ширина подписи, строки текста и размер раскрытого островка
    MARGIN = 10
    BROWSERS = ("MozillaWindowClass", "Chrome_WidgetWin_1")
    BTN = {"prev": 112, "toggle": 77, "next": 42}  # середины кнопок, отсчёт от правого края

    def _new(fn, *args):
        out = P()
        return out if fn(*args, C.byref(out)) == 0 else P()

    def _fade(argb, k):
        return (int((argb >> 24) * max(0.0, min(1.0, k))) << 24) | (argb & 0xFFFFFF)

    def _mix(a, b, p):
        return a + (b - a) * p

    class Window(threading.Thread):
        def __init__(self, hub):
            super().__init__(daemon=True, name="overlay")
            self.hub, self.hwnd, self.st = hub, None, hub.state
            self.ready = threading.Event()

        # ---- вызывается из других потоков
        def wake(self):
            if self.ready.wait(3) and self.hwnd:
                U.PostMessageW(self.hwnd, WM_WAKE, 0, 0)

        def close(self):
            if self.ready.wait(3) and self.hwnd:
                U.PostMessageW(self.hwnd, WM_BYE, 0, 0)

        # ---- поток окна
        def run(self):
            token = P()
            try:
                try:  # иначе на экране с масштабом 125% и больше Windows растянула бы готовую картинку
                    fn = C.WinDLL("user32").SetThreadDpiAwarenessContext
                    fn.restype, fn.argtypes = P, [P]
                    fn(P(-4))
                except AttributeError:
                    pass
                GP.GdiplusStartup(C.byref(token), C.byref(GPINPUT(1, None, False, False)), None)
                self.setup()
                self.ready.set()
                self.sync()
                msg = W.MSG()
                while U.GetMessageW(C.byref(msg), None, 0, 0) > 0:
                    U.DispatchMessageW(C.byref(msg))
            except Exception:  # noqa: BLE001  островок не должен мешать плееру
                traceback.print_exc()
            finally:
                self.hwnd = None
                self.ready.set()
                self.free()
                if token:
                    GP.GdiplusShutdown(token)

        def setup(self):
            self.k = 0.0
            self.p = self.vis = 0.0          # раскрыт (0..1), виден (0..1)
            self.want_p = self.want_vis = 0
            self.cw = 0.0                    # ширина свёрнутого островка, меняется плавно
            self.off = (0.0, 0.0, 1.0)       # доезд до края после перетаскивания: сдвиг и сколько прошло
            self.hover = self.shown = self.through = self.game = False
            self.hover_at = self.leave_at = self.last = self.top_at = 0.0
            self.down = self.drag = None
            self.hot, self.key, self.cover_raw = "", None, None
            self.front, self.win_at = None, 0.0  # окно плеера, когда его видели впереди, и когда сменился его заголовок
            self.xy, self.wh = (0, 0), (1, 1)
            self.dc = self.dib = self.old = None
            self.bmp = self.g = self.src = P()
            self.covers, self.fonts, self.widths = {}, {}, {}
            fmt = _new(GP.GdipStringFormatGetGenericTypographic)
            self.fmt = _new(GP.GdipCloneStringFormat, fmt)
            GP.GdipSetStringFormatFlags(self.fmt, 0x1000)      # одна строка
            GP.GdipSetStringFormatTrimming(self.fmt, 3)        # не поместилось — многоточие
            GP.GdipSetStringFormatLineAlign(self.fmt, 1)       # по середине высоты
            self.inst = K.GetModuleHandleW(None)
            self.cls = "VelvetNeedleOverlay%d" % id(self)
            self.proc = WNDPROC(self.wndproc)                  # ссылку держим сами: Windows про сборщик мусора не знает
            self.arrow, self.hand = U.LoadCursorW(None, P(32512)), U.LoadCursorW(None, P(32649))
            wc = WNDCLASS(0, self.proc, 0, 0, self.inst, None, self.arrow, None, None, self.cls)
            U.RegisterClassW(C.byref(wc))
            self.hwnd = U.CreateWindowExW(EX_LAYERED | EX_TOPMOST | EX_TOOL | EX_NOACTIVATE, self.cls, "Velvet Needle", WS_POPUP,
                                          0, 0, 1, 1, None, None, self.inst, None)
            if not self.hwnd:
                raise C.WinError(C.get_last_error())
            # Windows сама сообщает, что вперёд вышло другое окно: островок прячется и появляется сразу, без опроса
            self.on_front = HOOKPROC(lambda *_: self.hwnd and self.tick(check=True))
            self.hook = U.SetWinEventHook(3, 3, None, self.on_front, 0, 0, 2)

        def free(self):
            if getattr(self, "hook", None):
                U.UnhookWinEvent(self.hook)
            for f in ("free_canvas", "free_covers", "free_fonts"):
                try:
                    getattr(self, f)()
                except Exception:  # noqa: BLE001
                    pass
            U.UnregisterClassW(getattr(self, "cls", ""), getattr(self, "inst", None))

        # ---------------------------------------------------------------- холст, шрифты, обложка
        def free_canvas(self):
            if self.g:
                GP.GdipDeleteGraphics(self.g)
            if self.bmp:
                GP.GdipDisposeImage(self.bmp)
            if self.dc:
                G.SelectObject(self.dc, self.old)
                G.DeleteObject(self.dib)
                G.DeleteDC(self.dc)
            self.g, self.bmp, self.dc = P(), P(), None

        def free_fonts(self):
            for font in self.fonts.values():
                GP.GdipDeleteFont(font)
            self.fonts, self.widths = {}, {}

        def free_covers(self, src=True):
            for bmp in self.covers.values():
                GP.GdipDisposeImage(bmp)
            self.covers = {}
            if src and self.src:
                GP.GdipDisposeImage(self.src)
                self.src = P()

        def scale_to(self, k):
            """Другой экран или размер: холст, шрифты и обложки готовятся под новый масштаб."""
            if abs(k - self.k) < 0.001:
                return
            self.k, self.key = k, None
            self.free_canvas()
            self.free_fonts()
            self.free_covers(src=False)
            w, h = int((LINE_W + 60) * k) + 4, int(BIG[1] * k) + 4
            info, bits = BITMAPINFO(40, w, -h, 1, 32, 0, 0, 0, 0, 0, 0), P()
            screen = U.GetDC(None)
            self.dc = G.CreateCompatibleDC(screen)
            U.ReleaseDC(None, screen)
            self.dib = G.CreateDIBSection(self.dc, C.byref(info), 0, C.byref(bits), None, 0)
            self.old = G.SelectObject(self.dc, self.dib)
            self.bmp = _new(GP.GdipCreateBitmapFromScan0, w, h, w * 4, PARGB, bits)
            self.g = _new(GP.GdipGetImageGraphicsContext, self.bmp)
            for fn, v in ((GP.GdipSetSmoothingMode, 4), (GP.GdipSetTextRenderingHint, 4), (GP.GdipSetPixelOffsetMode, 4), (GP.GdipSetInterpolationMode, 7)):
                fn(self.g, v)

        def font(self, bold, px):
            key = (bold, round(px, 1))
            if key not in self.fonts:
                fam = _new(GP.GdipCreateFontFamilyFromName, "Segoe UI Semibold" if bold else "Segoe UI", None)
                fam = fam or _new(GP.GdipGetGenericFontFamilySansSerif)
                self.fonts[key] = _new(GP.GdipCreateFont, fam, px, 0, 2)
            return self.fonts[key]

        def measure(self, s, bold, px):
            key = (s, bold, round(px, 1))
            if key not in self.widths:
                if len(self.widths) > 400:
                    self.widths = {}
                box = RECTF()
                GP.GdipMeasureString(self.g, s, len(s), self.font(bold, px), C.byref(RECTF(0, 0, 9999, 999)), self.fmt, C.byref(box), None, None)
                self.widths[key] = box.w + 1.5
            return self.widths[key]

        def load_cover(self, raw):
            if raw == self.cover_raw:
                return
            self.cover_raw, self.key = raw, None
            self.free_covers()
            stream = SHL.SHCreateMemStream(raw, len(raw)) if raw else None
            if not stream:
                return
            img = _new(GP.GdipCreateBitmapFromStream, stream)
            if img:
                self.src = self.scaled(img, 160)
                GP.GdipDisposeImage(img)
            C.WINFUNCTYPE(C.c_ulong)(2, "Release")(P(stream))

        def scaled(self, img, side):
            out = _new(GP.GdipCreateBitmapFromScan0, side, side, 0, PARGB, None)
            g = _new(GP.GdipGetImageGraphicsContext, out)
            GP.GdipSetInterpolationMode(g, 7)
            GP.GdipSetPixelOffsetMode(g, 4)
            GP.GdipDrawImageRect(g, img, 0, 0, side, side)
            GP.GdipDeleteGraphics(g)
            return out

        # ---------------------------------------------------------------- рисование
        def fill(self, argb, shape):
            brush = _new(GP.GdipCreateSolidFill, argb)
            shape(brush)
            GP.GdipDeleteBrush(brush)

        def rounded(self, x, y, w, h, r, use):
            r = max(0.1, min(r, w / 2, h / 2))
            path, d = _new(GP.GdipCreatePath, 0), 2 * r
            for ax, ay, a in ((x, y, 180), (x + w - d, y, 270), (x + w - d, y + h - d, 0), (x, y + h - d, 90)):
                GP.GdipAddPathArc(path, ax, ay, d, d, a, 90)
            GP.GdipClosePathFigure(path)
            use(path)
            GP.GdipDeletePath(path)

        def box(self, argb, x, y, w, h, r):
            if argb >> 24:
                self.rounded(x, y, w, h, r, lambda path: self.fill(argb, lambda b: GP.GdipFillPath(self.g, b, path)))

        def poly(self, argb, pts):
            arr = (POINTF * len(pts))(*[POINTF(*p) for p in pts])
            self.fill(argb, lambda b: GP.GdipFillPolygon(self.g, b, arr, len(pts), 0))

        def text(self, s, bold, px, argb, x, y, w, h):
            if s and argb >> 24 and w > 1:
                r = RECTF(x, y, w, h)
                self.fill(argb, lambda b: GP.GdipDrawString(self.g, s, len(s), self.font(bold, px), C.byref(r), self.fmt, b))

        def glyph(self, name, cx, cy, s, argb):
            """Значки из тех же точек, что и в плеере (квадрат 24×24)."""
            def at(*pts):
                return [(cx + (x - 12) * s, cy + (y - 12) * s) for x, y in pts]
            if name == "pause":
                self.poly(argb, at((7, 5), (10.5, 5), (10.5, 19), (7, 19)))
                self.poly(argb, at((13.5, 5), (17, 5), (17, 19), (13.5, 19)))
            elif name == "play":
                self.poly(argb, at((8, 5.5), (19, 12), (8, 18.5)))
            else:
                m = 1 if name == "next" else -1
                self.poly(argb, at(*[(12 + m * (x - 12), y) for x, y in ((6, 6), (15, 12), (6, 18))]))
                self.poly(argb, at(*[(12 + m * (x - 12), y) for x, y in ((17, 6), (19, 6), (19, 18), (17, 18))]))

        def draw_cover(self, x, y, side, r):
            st = self.st
            if self.src:
                small, big = max(1, round(24 * self.k)), max(1, round(48 * self.k))
                want = small if side <= small + 0.5 else big
                if want not in self.covers:
                    self.covers[want] = self.scaled(self.src, want)
                tex = _new(GP.GdipCreateTexture, self.covers[want], 3)
                GP.GdipTranslateTextureTransform(tex, x, y, 0)
                GP.GdipScaleTextureTransform(tex, side / want, side / want, 0)
                self.rounded(x, y, side, side, r, lambda path: GP.GdipFillPath(self.g, tex, path))
                GP.GdipDeleteBrush(tex)
                return
            self.box(st["cv"], x, y, side, side, r)
            for q, a in ((0.56, 0.55), (0.2, 0.9)):  # пластинка, как в самом плеере
                pen = _new(GP.GdipCreatePen1, _fade(0xFFFFFFFF, a), max(1.0, side * 0.05), 2)
                d = side * q
                GP.GdipDrawArc(self.g, pen, x + (side - d) / 2, y + (side - d) / 2, d, d, 0, 360)
                GP.GdipDeletePen(pen)

        def label(self):
            """Подпись свёрнутого островка: [(текст, жирный, ширина, приглушённый)], общая ширина."""
            st, k, px = self.st, self.k, 12.5 * self.k
            if st["mode"] == "mini":
                return [], 0
            if st["mode"] == "line" and st["lines"]:
                s = line_at(st["lines"], position(st))[0] or "♪"
                w = min(LINE_W * k, self.measure(s, True, px))
                return [(s, True, w, False)], w
            cap, gap = TEXT_W * k, 7 * k
            tw = min(cap, self.measure(st["title"], True, px))
            out, w, room = [(st["title"], True, tw, False)], tw, cap - tw - gap
            if st["artist"] and room > 56 * k:
                aw = min(room, self.measure(st["artist"], False, px))
                out.append((st["artist"], False, aw, True))
                w += gap + aw
            return out, w

        def small_w(self, text_w):
            return (4 + 24 + 8) * self.k + text_w + 13 * self.k if text_w else 32 * self.k

        def draw(self):
            st, k, g = self.st, self.k, self.g
            parts, tw = self.label()
            e = 1 - (1 - self.p) ** 3 if self.want_p else self.p ** 2 * (3 - 2 * self.p)
            w, h = round(_mix(self.cw, BIG[0] * k, e)), round(_mix(32, BIG[1], e) * k)
            pos = position(st)
            done = min(1.0, pos / st["dur"]) if st["dur"] else 0.0
            key = (w, h, round(e, 3), tuple(parts), round(done * 300 * k), st["play"], self.hot, st["bg"], st["fg"], st["acc"], st["title"], st["artist"])
            if key != self.key:
                self.key = key
                GP.GdipGraphicsClear(g, 0)
                r = min(h / 2, _mix(16, 18, e) * k)
                self.box(st["bg"], 0, 0, w, h, r)
                line = max(1.0, round(k))
                pen = _new(GP.GdipCreatePen1, _fade(st["fg"], 0.13), line, 2)
                self.rounded(line / 2, line / 2, w - line, h - line, r - line / 2, lambda path: GP.GdipDrawPath(g, pen, path))
                GP.GdipDeletePen(pen)
                pad, side = _mix(4, 8, e) * k, _mix(24, 48, e) * k
                small, large = max(0.0, 1 - 2.2 * e), max(0.0, 2.2 * e - 1.2)
                ring = 2 * k
                cov = side - 2 * ring * small      # вокруг маленькой обложки идёт кольцо: сколько трека прошло
                cx = pad + ring * small
                self.draw_cover(cx, cx, cov, _mix(12, 10, e) * k)
                if small > 0:
                    for argb, sweep in ((_fade(st["fg"], 0.16 * small), 360), (_fade(st["acc"], small), 360 * done)):
                        if sweep > 0.5:
                            pen = _new(GP.GdipCreatePen1, argb, 1.6 * k, 2)
                            GP.GdipDrawArc(g, pen, pad + k * 0.3, pad + k * 0.3, side - k * 0.6, side - k * 0.6, -90, sweep)
                            GP.GdipDeletePen(pen)
                    if not st["play"]:
                        self.box(_fade(0x99000000, small), cx, cx, cov, cov, cov / 2)
                        self.glyph("pause", cx + cov / 2, cx + cov / 2, cov / 40, _fade(0xFFFFFFFF, small))
                GP.GdipSetClipRect(g, 0, 0, w - 8 * k, h, 0)
                x = (4 + 24 + 8) * k
                for s, bold, pw, dim in parts:
                    self.text(s, bold, 12.5 * k, _fade(st["dim" if dim else "fg"], small), x, -0.5 * k, pw + 2, 32 * k)
                    x += pw + 7 * k
                GP.GdipResetClip(g)
                if large > 0:
                    self.draw_big(w, large, done)
                GP.GdipFlush(g, 1)
            self.wh = (w, h)
            self.show(w, h, _mix(st["opacity"], 1.0, e) * self.vis)

        def draw_big(self, w, a, done):
            st, k = self.st, self.k
            tx, tw = 66 * k, w - (66 + 126) * k
            self.text(st["title"], True, 13.5 * k, _fade(st["fg"], a), tx, 9 * k, tw, 19 * k)
            self.text(st["artist"], False, 12 * k, _fade(st["dim"], a), tx, 27 * k, tw, 17 * k)
            for name, right in BTN.items():
                cx, cy = w - right * k + 14 * k, 27 * k
                if self.hot == name:
                    self.box(_fade(st["fg"], 0.13 * a), cx - 16 * k, cy - 16 * k, 32 * k, 32 * k, 16 * k)
                self.glyph(("pause" if st["play"] else "play") if name == "toggle" else name, cx, cy, 0.78 * k, _fade(st["fg"], a))
            x0, x1, y, t = 66 * k, w - 16 * k, 51 * k, (4 if self.hot == "seek" else 3) * k
            self.box(_fade(st["fg"], 0.18 * a), x0, y - t / 2, x1 - x0, t, t / 2)
            if done > 0:
                self.box(_fade(st["acc"], a), x0, y - t / 2, max(t, (x1 - x0) * done), t, t / 2)

        def show(self, w, h, alpha):
            if self.drag:
                x, y = self.xy
            else:
                x, y = place(self.work, w, h, self.st["edge"], self.st["f"], MARGIN * self.k)
                ox, oy, q = self.off
                if q < 1:
                    q = (1 - q) ** 3
                    x, y = round(x + ox * q), round(y + oy * q)
            self.xy = x, y = round(x), round(y)
            pt, size, zero = W.POINT(x, y), W.SIZE(w, h), W.POINT(0, 0)
            U.UpdateLayeredWindow(self.hwnd, None, C.byref(pt), C.byref(size), self.dc, C.byref(zero), 0,
                                  C.byref(BLEND(0, 0, int(255 * max(0.0, min(1.0, alpha))), 1)), 2)

        # ---------------------------------------------------------------- экран и другие окна
        def find_monitor(self):
            """Экран, на котором островок оставили в прошлый раз; если его отключили — главный."""
            found = []

            def each(mon, _dc, _rc, _lp):
                info = MONITORINFO(C.sizeof(MONITORINFO))
                if U.GetMonitorInfoW(mon, C.byref(info)):
                    found.append((info.name == self.st["mon"], info.flags & 1, mon, info))
                return True
            U.EnumDisplayMonitors(None, None, MONPROC(each), 0)
            if found:
                self.use_monitor(*max(found, key=lambda x: x[:2])[2:])

        def use_monitor(self, mon, info):
            r, s = info.work, info.mon
            self.work, self.screen, self.mon_name = (r.left, r.top, r.right, r.bottom), (s.left, s.top, s.right, s.bottom), info.name
            dpi = W.UINT(96)
            try:
                fn = C.WinDLL("shcore").GetDpiForMonitor
                fn.argtypes = [W.HANDLE, I, C.POINTER(W.UINT), C.POINTER(W.UINT)]
                fn(mon, 0, C.byref(dpi), C.byref(W.UINT()))
            except (OSError, AttributeError):
                pass
            self.scale_to((dpi.value or 96) / 96 * self.st["size"])

        def fullscreen(self):
            """Впереди окно во весь экран (игра, видео): без заголовка и закрывает весь экран вместе с панелью задач."""
            fg = U.GetForegroundWindow()
            if not fg or fg == self.hwnd:
                return False
            name, r = C.create_unicode_buffer(64), W.RECT()
            U.GetClassNameW(fg, name, 64)
            if name.value in ("Progman", "WorkerW") or not U.GetWindowRect(fg, C.byref(r)):
                return False
            s = self.screen
            return r.left <= s[0] and r.top <= s[1] and r.right >= s[2] and r.bottom >= s[3] and U.GetWindowLongW(fg, -16) & 0xC00000 != 0xC00000

        def is_player(self, hwnd):
            """Окно плеера узнаём по заголовку: его задаёт страница, браузер может дописать к нему своё имя."""
            name, title = C.create_unicode_buffer(64), C.create_unicode_buffer(600)
            U.GetClassNameW(hwnd, name, 64)
            if name.value not in BROWSERS or not self.st["win"]:
                return 0
            U.GetWindowTextW(hwnd, title, 600)
            return len(title.value) if title.value.startswith(self.st["win"]) else 0

        def player_front(self, now):
            fg = U.GetForegroundWindow()
            if fg and self.is_player(fg):
                self.front = fg
                return True
            # новый трек: заголовок окна меняется чуть позже, чем страница его присылает
            return bool(fg) and fg == self.front and now - self.win_at < 1

        def covered(self):
            """Островок закрыло другое окно «поверх всех» (так делают многие игры): пора подняться выше. Меню и панель
            задач, которая прячется сама, не перекрываем: они на экране недолго, и там часы и значки."""
            (x, y), (w, h) = self.xy, self.wh
            other, r, name, found = U.GetWindow(self.hwnd, 3), W.RECT(), C.create_unicode_buffer(64), False
            while other:
                if U.IsWindowVisible(other) and U.GetWindowRect(other, C.byref(r)) and r.left < x + w and r.right > x and r.top < y + h and r.bottom > y:
                    U.GetClassNameW(other, name, 64)
                    if name.value in ("Shell_TrayWnd", "Shell_SecondaryTrayWnd", "#32768"):
                        return False
                    found = True
                other = U.GetWindow(other, 3)
            return found

        def cursor_hidden(self):
            info = CURSORINFO(C.sizeof(CURSORINFO))
            return bool(U.GetCursorInfo(C.byref(info))) and not info.flags & 1

        def pass_mouse(self, on):
            """Пропускать ли нажатия сквозь островок."""
            if on == self.through:
                return
            self.through = on
            ex = U.GetWindowLongW(self.hwnd, -20)
            U.SetWindowLongW(self.hwnd, -20, ex | EX_THROUGH if on else ex & ~EX_THROUGH)
            if on:
                self.hover, self.want_p, self.hot = False, 0, ""

        def open_player(self):
            found = []

            def each(hwnd, _lp):
                n = self.is_player(hwnd) if U.IsWindowVisible(hwnd) else 0
                if n:
                    found.append((n, hwnd))
                return True
            U.EnumWindows(ENUMPROC(each), 0)
            if found:
                hwnd = min(found)[1]
                if U.IsIconic(hwnd):
                    U.ShowWindow(hwnd, 9)
                U.SetForegroundWindow(hwnd)

        # ---------------------------------------------------------------- время
        def sync(self):
            """Пришло новое состояние."""
            old, st = self.st, self.hub.state
            self.st = st
            if st["win"] != old["win"]:
                self.win_at = time.monotonic()
            if not self.drag:
                self.find_monitor()
            self.load_cover(st["cover"])
            self.tick()

        def tick(self, check=False):
            now, st = time.monotonic(), self.st
            self.game = self.fullscreen()
            # игра спрятала курсор и сама читает мышь: выстрел не должен попасть в островок
            self.pass_mouse(st["pass"] or (self.game and not self.down and self.cursor_hidden()))
            dt, self.last = min(0.05, now - self.last), now
            alive = self.hub.alive()
            want = st["on"] and alive and st["show"] and not (st["away"] and self.player_front(now)) and not (st["full"] and self.game)
            self.want_vis = 1 if want else 0
            if self.hover and not self.drag and now - self.hover_at > 0.12:
                self.want_p = 1
            elif not self.hover and not self.down and now - self.leave_at > 0.3:
                self.want_p, self.hot = 0, ""
            text_w = self.label()[1]
            target = self.small_w(text_w)
            if not st["anim"] or not self.shown:
                self.p, self.cw, self.off = float(self.want_p), target, (0.0, 0.0, 1.0)
                if not st["anim"]:
                    self.vis = float(self.want_vis)

            def go(v, to, sec):
                step = dt / sec
                return min(to, v + step) if to > v else max(to, v - step)
            self.p, self.vis = go(self.p, self.want_p, 0.2), go(self.vis, self.want_vis, 0.16)
            self.cw = target if abs(target - self.cw) < 0.6 else self.cw + (target - self.cw) * min(1.0, dt * 16)
            if self.off[2] < 1:
                self.off = (self.off[0], self.off[1], min(1.0, self.off[2] + dt / 0.22))
            if self.vis > 0 or self.shown:
                self.draw()
            if self.vis > 0 and not self.shown:
                self.shown = True
                U.ShowWindow(self.hwnd, 4)
            elif self.vis <= 0 and self.shown and not self.want_vis:
                self.shown = False
                U.ShowWindow(self.hwnd, 0)
            if self.shown and (check or now - self.top_at > (0.3 if self.game else 2)):
                self.top_at = now
                if self.covered():
                    U.SetWindowPos(self.hwnd, W.HWND(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x200)
            moving = self.p != self.want_p or self.vis != self.want_vis or abs(self.cw - target) > 0.01 or self.off[2] < 1
            self.arm(now, moving, alive)

        def arm(self, now, moving, alive):
            """Следующее пробуждение: пока ничего не меняется, окно спит и процессор не тратит."""
            st, ms = self.st, 2000
            if not st["on"] or not alive:
                if not moving:
                    U.KillTimer(self.hwnd, P(TIMER))
                    return
            if moving:
                ms = 10
            elif (self.hover and not self.want_p) or (not self.hover and self.want_p):
                ms = 40
            elif now - self.win_at < 1:
                ms = 200
            elif self.shown and st["play"]:
                if st["dur"]:
                    ms = min(ms, st["dur"] / st["rate"] / (300 if self.p else 90) * 1000)
                if st["mode"] == "line" and st["lines"]:
                    pos = position(st, now)
                    nxt = line_at(st["lines"], pos)[1]
                    if nxt is not None:
                        ms = min(ms, (nxt - pos) / st["rate"] * 1000 + 15)
            if self.game and self.shown:
                ms = min(ms, 400)
            U.SetTimer(self.hwnd, P(TIMER), int(max(10, ms)), None)

        # ---------------------------------------------------------------- мышь
        def hit(self, x, y):
            """Что под указателем: кнопка, полоса или '' (остальное открывает плеер)."""
            if self.p < 0.6:
                return ""
            k, w = self.k, self.wh[0]
            for name, right in BTN.items():
                if abs(x - (w - right * k + 14 * k)) <= 17.5 * k and abs(y - 27 * k) <= 18 * k:
                    return name
            return "seek" if 44 * k <= y and 60 * k <= x <= w - 10 * k else ""

        def cursor(self):
            pt = W.POINT()
            U.GetCursorPos(C.byref(pt))
            return pt.x, pt.y

        def on_move(self):
            cx, cy = self.cursor()
            now = time.monotonic()
            if not self.hover:
                self.hover, self.hover_at = True, now
                U.TrackMouseEvent(C.byref(TRACK(C.sizeof(TRACK), 2, self.hwnd, 0)))
                self.arm(now, False, True)
            if self.down:
                x0, y0, wx, wy, _ = self.down
                if not self.drag and abs(cx - x0) + abs(cy - y0) > 5 * self.k:
                    self.drag, self.hot = (x0 - wx, y0 - wy), ""
                if self.drag:
                    self.xy = (cx - self.drag[0], cy - self.drag[1])
                    self.draw()
                return
            hot = self.hit(cx - self.xy[0], cy - self.xy[1])
            if hot != self.hot:
                self.hot = hot
                self.draw()

        def on_up(self):
            down, drag, self.down, self.drag = self.down, self.drag, None, None
            U.ReleaseCapture()
            if not down:
                return
            cx, cy = self.cursor()
            if drag:
                (x, y), (w, h) = self.xy, self.wh
                info = MONITORINFO(C.sizeof(MONITORINFO))
                mon = U.MonitorFromPoint(W.POINT(round(x + w / 2), round(y + h / 2)), 2)
                if U.GetMonitorInfoW(mon, C.byref(info)):
                    self.use_monitor(mon, info)
                self.st["edge"], self.st["f"] = snap(self.work, x, y, w, h, MARGIN * self.k)
                self.st["mon"] = self.mon_name
                tx, ty = place(self.work, w, h, self.st["edge"], self.st["f"], MARGIN * self.k)
                self.off = (x - tx, y - ty, 0.0)
                self.leave_at = time.monotonic()
                self.hub.push("moved", {"edge": self.st["edge"], "f": self.st["f"], "mon": self.mon_name})
                self.tick()
                return
            what = self.hit(cx - self.xy[0], cy - self.xy[1])
            if what != down[4]:
                return  # нажали на одно, отпустили над другим
            if what == "seek":
                k, w = self.k, self.wh[0]
                part = (cx - self.xy[0] - 66 * k) / max(1.0, w - (66 + 16) * k)
                self.hub.push("seek", round(min(1.0, max(0.0, part)) * self.st["dur"], 2))
            elif what:
                self.hub.push(what)
            elif self.p >= 0.6:
                self.open_player()
            else:
                self.want_p, self.hover_at = 1, 0.0
                self.tick()

        def menu(self):
            m = U.CreatePopupMenu()
            U.AppendMenuW(m, 0, P(1), self.st["t_open"])
            U.AppendMenuW(m, 0, P(2), self.st["t_off"])
            x, y = self.cursor()
            U.SetForegroundWindow(self.hwnd)  # иначе меню не закроется нажатием мимо него
            what = U.TrackPopupMenu(m, 0x100 | 0x80, x, y, 0, self.hwnd, None)
            U.DestroyMenu(m)
            if what == 1:
                self.open_player()
            elif what == 2:
                self.hub.push("off")

        def wndproc(self, hwnd, msg, wp, lp):
            try:
                if msg == 0x113:                       # WM_TIMER
                    self.tick()
                    return 0
                if msg == WM_WAKE:
                    self.sync()
                    return 0
                if msg == 0x200:                       # WM_MOUSEMOVE
                    self.on_move()
                    return 0
                if msg == 0x2A3:                       # WM_MOUSELEAVE
                    self.hover, self.leave_at = False, time.monotonic()
                    self.arm(self.leave_at, False, True)
                    return 0
                if msg == 0x201:                       # WM_LBUTTONDOWN
                    x, y = self.cursor()
                    self.down = (x, y, self.xy[0], self.xy[1], self.hit(x - self.xy[0], y - self.xy[1]))
                    U.SetCapture(hwnd)
                    return 0
                if msg == 0x202:                       # WM_LBUTTONUP
                    self.on_up()
                    return 0
                if msg == 0x215 and self.down:         # WM_CAPTURECHANGED: мышь отобрало другое окно
                    self.down = self.drag = None
                if msg == 0x205:                       # WM_RBUTTONUP
                    self.menu()
                    return 0
                if msg == 0x21:                        # WM_MOUSEACTIVATE: нажатие не забирает фокус у игры или документа
                    return 3
                if msg == 0x20:                        # WM_SETCURSOR
                    U.SetCursor(self.hand if self.hot else self.arrow)
                    return 1
                if msg in (0x7E, 0x1A, 0x2E0):         # другой экран, панель задач или масштаб
                    U.PostMessageW(hwnd, WM_WAKE, 0, 0)
                elif msg == WM_BYE:
                    U.DestroyWindow(hwnd)
                    return 0
                elif msg == 0x2:                       # WM_DESTROY
                    U.PostQuitMessage(0)
                    return 0
            except Exception:  # noqa: BLE001
                traceback.print_exc()
            return U.DefWindowProcW(hwnd, msg, wp, lp)
