"""Имитация командной строки yt-dlp для проверки запасного пути (настоящий yt-dlp тут недоступен)."""
import json
import os
import shutil
import sys

a = sys.argv[1:]
if "--version" in a:
    print("2099.01.01")
    sys.exit(0)
tone = os.environ["FAKE_TONE"]
url = a[-1]
if url.startswith("scsearch"):
    q = url.split(":", 1)[1]
    print(json.dumps({"id": 1006, "title": "Fallback Hit for " + q, "url": "https://soundcloud.com/aria-vale/track-1006",
                      "uploader": "Aria Vale", "duration": 6}))
    sys.exit(0)
if url.startswith("ytsearch"):  # клип на YouTube
    q = url.split(":", 1)[1]
    if "nothing" in q.lower():
        sys.exit(0)
    tpl = a[a.index("-o") + 1]
    path = tpl.replace("%(ext)s", "webm")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    shutil.copy(os.environ["FAKE_CLIP"], path)
    idx = a[a.index("--playlist-items") + 1] if "--playlist-items" in a else "1"
    print(json.dumps({"id": "yt" + idx, "title": "Clip %s for %s" % (idx, q), "webpage_url": "https://youtube.com/watch?v=yt" + idx}))
    sys.exit(0)
if "-o" in a and "--no-simulate" in a:
    tpl = a[a.index("-o") + 1]
    path = tpl.replace("%(id)s", "1006").replace("%(ext)s", "mp3")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    shutil.copy(tone, path)
    print(json.dumps({"id": 1006, "title": "No Stream Neon", "uploader": "Aria Vale", "duration": 6,
                      "webpage_url": url, "requested_downloads": [{"filepath": path}]}))
    sys.exit(0)
print(json.dumps({"id": 1, "title": "x", "url": url}))
