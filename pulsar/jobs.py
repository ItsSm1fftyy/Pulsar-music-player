"""Очередь фоновых задач. Потоки живут только пока есть работа — в простое их нет."""
import collections
import threading
import time
import traceback

from . import i18n
from .sc import Cancelled


class Job:
    def __init__(self, jid, kind, title, fn, meta=None):
        self.id = jid
        self.kind = kind
        self.title = title
        self.fn = fn
        self.meta = meta or {}
        self.state = "queued"       # queued, running, done, error, cancelled
        self.progress = 0.0         # 0..1, None — неизвестно
        self.stage = ""
        self.error = ""
        self.result = None
        self.cancel_ev = threading.Event()
        self.ts = time.time()

    def cancelled(self):
        return self.cancel_ev.is_set()

    def view(self):
        # подписи переводятся при показе: на языке окна, даже если задача началась до смены языка
        return {"id": self.id, "kind": self.kind, "title": i18n.tr_msg(self.title), "state": self.state,
                "progress": self.progress, "stage": i18n.tr_msg(self.stage), "error": i18n.tr_msg(self.error),
                "dupe": bool(self.meta.get("dupe")),
                "missing": self.meta.get("missing") or 0,
                "playlist": self.meta.get("playlist"), "sc_id": self.meta.get("sc_id"),
                "track": self.result if isinstance(self.result, int) else None}


class Jobs:
    def __init__(self, limit_fn):
        self.limit_fn = limit_fn
        self.cv = threading.Condition()
        self.queue = collections.deque()
        self.items = collections.OrderedDict()
        self.nworkers = 0
        self.idle = 0               # сколько потоков сейчас ждут работу
        self.next_id = 1

    def add(self, kind, title, fn, **meta):
        with self.cv:
            job = Job(self.next_id, kind, title, fn, meta)
            self.next_id += 1
            self.items[job.id] = job
            self.queue.append(job)
            self._trim()
            self._spawn()
            self.cv.notify()
            return job

    def _limit(self):
        return max(1, self.limit_fn())

    def _spawn(self):
        """Новый поток нужен, когда ждущих меньше, чем задач в очереди: занятые потоки в счёт не идут."""
        while self.nworkers < self._limit() and self.idle < len(self.queue):
            self.nworkers += 1
            self.idle += 1
            threading.Thread(target=self._worker, daemon=True).start()

    def retune(self):
        """Настройка «одновременных загрузок» изменилась: лишние потоки уходят сами, недостающие запускаем сейчас."""
        with self.cv:
            self._spawn()
            self.cv.notify_all()

    def find(self, kind, track):
        """Незаконченная задача этого вида для трека или None."""
        with self.cv:
            return next((j for j in self.items.values() if j.kind == kind and j.meta.get("track") == track
                         and j.state in ("queued", "running")), None)

    def _trim(self):
        done = [j for j in self.items.values() if j.state in ("done", "error", "cancelled")]
        for j in done[:-40]:
            self.items.pop(j.id, None)

    def _next(self):
        """Следующая задача. Поток уже посчитан ждущим. None — работы нет или потоков больше, чем разрешено."""
        with self.cv:
            end = time.monotonic() + 4
            while True:
                left = end - time.monotonic()
                if self.nworkers > self._limit() or (not self.queue and left <= 0):
                    self.nworkers -= 1
                    self.idle -= 1
                    self.cv.notify()  # сигнал о новой задаче мог достаться этому потоку
                    return None
                if self.queue:
                    self.idle -= 1
                    return self.queue.popleft()
                self.cv.wait(left)

    def _worker(self):
        while True:
            job = self._next()
            if job is None:
                return
            try:
                self._run(job)
            finally:
                with self.cv:
                    self.idle += 1

    def _run(self, job):
        if job.cancelled():
            job.state = "cancelled"
            return
        job.state = "running"
        try:
            job.result = job.fn(job)
            job.state = "cancelled" if job.cancelled() else "done"
            job.progress = 1.0
        except Cancelled:
            job.state = "cancelled"
        except Exception as e:  # noqa: BLE001 — задача не должна ронять поток
            job.state = "error"
            job.error = str(e) or type(e).__name__
            if not isinstance(e, (OSError, ValueError)) and type(e).__name__ not in ("SCError", "LyricsError"):
                traceback.print_exc()

    def cancel(self, jid=None):
        with self.cv:
            for j in list(self.items.values()):
                if jid is not None and j.id != jid:
                    continue
                if j.state == "queued":
                    j.state = "cancelled"
                    j.cancel_ev.set()
                    try:
                        self.queue.remove(j)
                    except ValueError:
                        pass
                elif j.state == "running":
                    j.cancel_ev.set()

    def clear_finished(self):
        with self.cv:
            for j in [j for j in self.items.values() if j.state in ("done", "error", "cancelled")]:
                self.items.pop(j.id, None)

    def active(self):
        with self.cv:
            return sum(1 for j in self.items.values() if j.state in ("queued", "running"))

    def views(self):
        with self.cv:
            return [j.view() for j in self.items.values()]
