"""Пути, адреса внешних сервисов и хранилище настроек."""
import json
import os
import threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.abspath(os.environ.get("PULSAR_DATA") or os.path.join(ROOT, "data"))
MUSIC = os.path.join(DATA, "music")
COVERS = os.path.join(DATA, "covers")
LYRICS = os.path.join(DATA, "lyrics")
TMP = os.path.join(DATA, "tmp")
PREVIEW = os.path.join(DATA, "preview")   # треки, которые слушали без скачивания (кэш)
CLIPS = os.path.join(DATA, "clips")       # клипы для фона экрана «Сейчас играет»
WEB = os.path.join(ROOT, "web")
DB_PATH = os.path.join(DATA, "library.db")
SETTINGS_PATH = os.path.join(DATA, "settings.json")

# Адреса можно подменить переменными окружения (так тесты идут на заглушки).
SC_SITE = os.environ.get("PULSAR_SC_SITE", "https://soundcloud.com").rstrip("/")
SC_API = os.environ.get("PULSAR_SC_API", "https://api-v2.soundcloud.com").rstrip("/")
# каталоги, откуда берутся названия и состав плейлистов (звук — с SoundCloud или YouTube)
YTM = os.environ.get("PULSAR_YTM", "https://music.youtube.com").rstrip("/")
SPOTIFY = os.environ.get("PULSAR_SPOTIFY", "https://open.spotify.com").rstrip("/")
LRC_BASE = os.environ.get("PULSAR_LRC", "https://lrclib.net").rstrip("/")
# дополнительные источники текстов: NetEase (с таймингами) и lyrics.ovh (без таймингов)
NETEASE_BASE = os.environ.get("PULSAR_NETEASE", "https://music.163.com").rstrip("/")
OVH_BASE = os.environ.get("PULSAR_OVH", "https://api.lyrics.ovh").rstrip("/")

DEFAULT_PORT = int(os.environ.get("PULSAR_PORT", "47600"))
VERSION = "1.5.0"

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
UA_LRC = "VelvetNeedle/%s (local music player)" % VERSION

AUDIO_EXT = {".mp3", ".m4a", ".aac", ".flac", ".ogg", ".oga", ".opus", ".wav", ".webm"}
MIME = {
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac",
    ".flac": "audio/flac", ".ogg": "audio/ogg", ".oga": "audio/ogg",
    ".opus": "audio/ogg", ".wav": "audio/wav", ".webm": "audio/webm",
}


def ensure_dirs():
    for d in (DATA, MUSIC, COVERS, LYRICS, TMP, PREVIEW, CLIPS):
        os.makedirs(d, exist_ok=True)


class Settings:
    """Настройки интерфейса лежат в одном JSON. Сервер знает только пару ключей,
    остальное хранит как есть, чтобы интерфейс мог добавлять новые опции."""

    def __init__(self):
        self.lock = threading.Lock()
        self.data = {}
        try:
            with open(SETTINGS_PATH, "r", encoding="utf-8") as f:
                d = json.load(f)
            if isinstance(d, dict):
                self.data = d
        except (OSError, ValueError):
            pass

    def get(self, key, default=None):
        with self.lock:
            return self.data.get(key, default)

    def all(self):
        with self.lock:
            return dict(self.data)

    def replace(self, new):
        if not isinstance(new, dict):
            return
        raw = json.dumps(new, ensure_ascii=False)
        if len(raw) > 200_000:
            return
        with self.lock:
            self.data = new
            tmp = SETTINGS_PATH + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                f.write(raw)
            os.replace(tmp, SETTINGS_PATH)
