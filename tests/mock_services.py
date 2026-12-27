"""Заглушки SoundCloud (site + api-v2 + CDN) и LRCLIB для проверки без интернета."""
import json
import os
import re
import shutil
import struct
import subprocess
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CID = {"valid": "0123456789abcdef0123456789abcdef"}
CTL = {"search_fail": False, "calls": []}
FIX = {}


def tracks_db(base):
    def t(i, title, user, dur, policy="ALLOW", tcs="prog", art=True, album=None):
        media = []
        if tcs in ("prog", "both"):
            media.append({"url": "%s/media/%d/progressive" % (base, i), "preset": "mp3_0_1",
                          "format": {"protocol": "progressive", "mime_type": "audio/mpeg"}})
        if tcs in ("hls", "both"):
            media.append({"url": "%s/media/%d/hls" % (base, i), "preset": "mp3_0_1",
                          "format": {"protocol": "hls", "mime_type": "audio/mpeg"}})
        return {"kind": "track", "id": i, "title": title, "user": {"username": user, "avatar_url": "%s/art/u%d-large.jpg" % (base, i)},
                "full_duration": int(dur * 1000), "duration": int(dur * 1000) if policy != "SNIP" else 30000,
                "artwork_url": ("%s/art/%d-large.jpg" % (base, i)) if art else None,
                "permalink_url": "https://soundcloud.com/%s/track-%d" % (user.lower().replace(" ", "-"), i),
                "playback_count": 1000 * i, "policy": policy, "track_authorization": "auth%d" % i,
                "publisher_metadata": {"album_title": album} if album else {},
                "media": {"transcodings": media}}
    return {
        1001: t(1001, "Neon Rain", "Aria Vale", 6, album="Night Tapes"),
        1002: t(1002, "Ghost Signal - Midnight Drive (Official Video)", "Label X", 6, tcs="hls"),
        1003: t(1003, "Кино - Группа крови", "kino-archive", 6, tcs="both"),
        1004: t(1004, "Preview Only", "Some Artist", 200, policy="SNIP"),
        1005: t(1005, "Blocked Track", "Some Artist", 100, policy="BLOCK"),
        1006: t(1006, "No Stream Neon", "Aria Vale", 6, tcs="none", art=False),
        # для «Моей волны» и поиска исполнителей: треки, которых нет в библиотеке
        2001: t(2001, "Velvet Static", "Lumen Drift", 6),
        2002: t(2002, "Lumen Drift - Glass Harbour", "lumen-drift", 6),
        2003: t(2003, "Paper Moons", "Okra Tide", 6, tcs="hls"),
        2004: t(2004, "Low Orbit", "Okra Tide", 6),
        2005: t(2005, "Okra Tide - Salt", "okratide", 6),
        2006: t(2006, "Snippet Only", "Lumen Drift", 200, policy="SNIP"),
        2007: t(2007, "Night Ferry", "Mira Kell", 6),
    }


USERS = {
    "777": {"id": 777, "username": "Aria Vale", "followers_count": 12000, "track_count": 2, "permalink_url": "https://soundcloud.com/aria-vale", "city": "Riga",
            "full_name": "Ария Вейл", "description": "Пишу музыку по ночам.\nКонцерты и новости — в профиле.", "followings_count": 80, "playlist_count": 2,
            "likes_count": 1, "verified": True, "created_at": "2016-03-01T10:00:00Z", "country_code": "LV"},
    "778": {"id": 778, "username": "Lumen Drift", "followers_count": 4100, "track_count": 3, "permalink_url": "https://soundcloud.com/lumen-drift", "city": ""},
}
USER_TRACKS = {"777": [1001, 1003], "778": [2001, 2002, 2006]}


LRC = [
    {"id": 1, "trackName": "Neon Rain", "artistName": "Aria Vale", "albumName": "Night Tapes", "duration": 6,
     "instrumental": False, "plainLyrics": "Rain on the glass\nNeon in my eyes",
     "syncedLyrics": "[00:00.50] Rain on the glass\n[00:02.00] Neon in my eyes\n[00:04.00] ♪"},
    {"id": 2, "trackName": "Midnight Drive", "artistName": "Ghost Signal", "albumName": "", "duration": 6,
     "instrumental": False, "plainLyrics": "Drive all night\nDon't look back", "syncedLyrics": None},
    {"id": 3, "trackName": "Группа крови", "artistName": "Кино", "albumName": "Группа крови", "duration": 6,
     "instrumental": False, "plainLyrics": "Тёплое место",
     "syncedLyrics": "[00:01.00] Тёплое место\n[00:03.00] Но улицы ждут"},
    {"id": 5, "trackName": "Neon Rain", "artistName": "Other Band", "albumName": "", "duration": 200,
     "instrumental": False, "plainLyrics": "WRONG SONG", "syncedLyrics": "[00:01.00] WRONG SONG\n[00:05.00] WRONG"},
    {"id": 4, "trackName": "Totally Unrelated Song", "artistName": "Nobody", "albumName": "", "duration": 300,
     "instrumental": False, "plainLyrics": "la la", "syncedLyrics": "[00:01.00] la la"},
    {"id": 6, "trackName": "Instrumental Piece", "artistName": "Nobody", "albumName": "", "duration": 90,
     "instrumental": True, "plainLyrics": None, "syncedLyrics": None},
    {"id": 7, "trackName": "Silent Page", "artistName": "Nobody", "albumName": "", "duration": 90,
     "instrumental": False, "plainLyrics": "", "syncedLyrics": None},
]


NETEASE = [
    {"id": 9001, "name": "Ночной город", "artist": "Тень", "ms": 6000,
     "lrc": "[00:00.00] 作词 : Тень\n[00:00.10] 作曲 : Тень\n[00:01.00] Свет фонарей\n[00:03.00] Город не спит"},
    {"id": 9002, "name": "Ночной город", "artist": "Чужая группа", "ms": 240000, "lrc": "[00:01.00] ЧУЖОЙ\n[00:02.00] ТЕКСТ"},
    {"id": 9003, "name": "Neon Rain", "artist": "Aria Vale", "ms": 6000, "lrc": "[00:00.50] NE line one\n[00:02.00] NE line two"},
    # как на настоящем сайте: песня есть, а вместо текста только авторы, фраза «инструментальная музыка» или ничего
    {"id": 9004, "name": "Neon Rain", "artist": "Aria Vale", "ms": 6000, "lrc": "[00:00.00-1] 作词 : Aria Vale\n[00:00.00-1] 作曲 : Aria Vale\n"},
    {"id": 9005, "name": "Neon Rain", "artist": "Aria Vale", "ms": 6000, "lrc": "[99:00.00]纯音乐，请欣赏"},
    {"id": 9006, "name": "Neon Rain", "artist": "Aria Vale", "ms": 6000, "lrc": None},
    {"id": 9007, "name": "Neon Rain", "artist": "Aria Vale", "ms": 6000, "lrc": "простой текст\nбез таймингов"},
    {"id": 9008, "name": "Neon Rain", "artist": "Aria Vale", "ms": 6000, "code": -460},  # сайт ограничил запросы
]
OVH = {("Тень", "Только слова"): "Paroles de la chanson Только слова par Тень\r\nпервая строка\nвторая строка"}


# ---------------------------------------------------------------- YouTube Music и Spotify: только то, что читает плеер
YT = [  # номер, название, исполнитель, альбом, длина, обычное видео?
    ("AAAAAAAAA01", "Neon Rain", "Aria Vale", "Night Tapes", "0:06", False),
    ("AAAAAAAAA02", "Midnight Drive (feat. Somebody)", "Ghost Signal", "Roads", "0:06", False),
    ("AAAAAAAAA03", "Лунный кот", "Нет Такого", "Крыши", "0:06", False),
    ("AAAAAAAAA04", "Preview Only", "Some Artist", "Label", "3:20", False),
    ("AAAAAAAAA05", "Okra Tide - Salt [Official Video]", "okra uploads", "", "0:06", True),
    ("AAAAAAAAA06", "Velvet Static (Live)", "Lumen Drift", "Live", "0:06", False),
]
YT_LISTS = {"PLlist000001": ("Вечерний список", [0, 1], [2, 3, 0, 5]), "OLAK5uy_album": ("", [0, 1], [])}
SP = {"trk001": ("Neon Rain", "Aria Vale", 6000), "trk002": ("Glass Harbour", "Lumen Drift,\xa0Mira Kell", 6000), "trk003": ("Нигде нет", "Никто", 6000),
      "trk004": ("Группа крови - Remastered 2011", "Кино", 6000)}


def _runs(text, **extra):
    return {"runs": [dict({"text": x}, **extra) for x in ([text] if text else [])]}


def _yt_row(i, base, kind="search"):
    vid, title, artist, album, dur, video = YT[i]
    watch = {"navigationEndpoint": {"watchEndpoint": {"videoId": vid, "watchEndpointMusicSupportedConfigs": {
        "watchEndpointMusicConfig": {"musicVideoType": "MUSIC_VIDEO_TYPE_OMV" if video else "MUSIC_VIDEO_TYPE_ATV"}}}}}

    def col(name, runs):
        return {name: {"text": runs}}
    flex = [_runs(title, **watch)]
    if kind == "search":
        flex += [{"runs": [{"text": x} for x in (artist, " • ", album, " • ", dur) if x]}, _runs("12M plays")]
    elif kind == "list":
        flex += [_runs(artist), _runs("")]
    else:
        flex += [_runs(""), _runs("5M plays")]  # в альбоме исполнитель написан только в шапке
    row = {"flexColumns": [col("musicResponsiveListItemFlexColumnRenderer", r) for r in flex], "playlistItemData": {"videoId": vid},
           "thumbnail": {"musicThumbnailRenderer": {"thumbnail": {"thumbnails": [{"url": "%s/art/yt%d=w60-h60-l90-rj" % (base, i), "width": 60}]}}}}
    if kind != "search":
        row["fixedColumns"] = [col("musicResponsiveListItemFixedColumnRenderer", _runs(dur))]
    return {"musicResponsiveListItemRenderer": row}


def _more(token):
    return {"continuationItemRenderer": {"continuationEndpoint": {"continuationCommand": {"token": token}}}}


def youtube(p, d, base):
    CTL.setdefault("yt", []).append((p, d))
    if p == "search" and d.get("params", "").startswith("EgeK"):
        return {"contents": [{"musicResponsiveListItemRenderer": {
            "flexColumns": [{"musicResponsiveListItemFlexColumnRenderer": {"text": _runs(x)}} for x in ("Вечерний список", "Мира • 73K views")],
            "navigationEndpoint": {"browseEndpoint": {"browseId": "VLPLlist000001"}},
            "thumbnail": {"musicThumbnailRenderer": {"thumbnail": {"thumbnails": [{"url": base + "/art/ytl=w544-h544", "width": 544}]}}}}}]}
    if p == "search":
        if d.get("continuation") == "more-search":
            return {"onResponseReceivedCommands": [_yt_row(4, base), _yt_row(0, base)]}
        words = d.get("query", "").lower().split()
        rows = [_yt_row(i, base) for i, y in enumerate(YT) if any(w in (y[1] + " " + y[2]).lower() for w in words)]
        return {"contents": {"musicShelfRenderer": {"contents": rows, "continuations": [{"nextContinuationData": {"continuation": "more-search"}}] if "all" in words else []}}}
    if p == "browse" and d.get("continuation"):
        return {"onResponseReceivedActions": [_yt_row(i, base, "list") for i in YT_LISTS[d["continuation"]][2]]}
    if p == "browse":
        bid = d.get("browseId", "")
        if bid == "MPREalbum":
            return {"header": {"musicResponsiveHeaderRenderer": {"title": _runs("Night Tapes"), "straplineTextOne": _runs("Aria Vale"),
                                                                 "thumbnail": {"thumbnails": [{"url": base + "/art/alb=w544-h544", "width": 544}]}}},
                    "contents": {"musicShelfRenderer": {"contents": [_yt_row(0, base, "album")]}}}
        if bid[2:] in YT_LISTS:
            name, first, rest = YT_LISTS[bid[2:]]
            out = {"contents": {"musicPlaylistShelfRenderer": {"contents": [_yt_row(i, base, "list") for i in first] + ([_more(bid[2:])] if rest else [])}}}
            if name:
                out["header"] = {"musicResponsiveHeaderRenderer": {"title": _runs(name), "thumbnail": {"thumbnails": [{"url": base + "/art/ytl=w544-h544", "width": 544}]}}}
            else:
                out["menu"] = {"browseEndpoint": {"browseId": "MPREalbum"}}
            return out
        return {"contents": {}}
    if p == "next":
        y = next((y for y in YT if y[0] == d.get("videoId")), None)
        return {"contents": [{"playlistPanelVideoRenderer": {"videoId": y[0], "title": _runs(y[1]), "lengthText": _runs(y[4]),
                                                             "longBylineText": {"runs": [{"text": y[2] + " • " + y[3] + " • 2020"}]},
                                                             "thumbnail": {"thumbnails": [{"url": base + "/art/yt=w544-h544", "width": 544}]}}}]} if y else {"contents": []}


def spotify(kind, xid, base):
    def item(k):
        t = SP[k]
        return {"uri": "spotify:track:" + k, "title": t[0], "subtitle": t[1], "duration": t[2], "entityType": "track"}
    art = {"image": [{"url": base + "/art/sp-small", "maxWidth": 64}, {"url": base + "/art/sp-big", "maxWidth": 640}]}
    e = None
    if kind == "track" and xid in SP:
        e = {"type": "track", "name": SP[xid][0], "title": SP[xid][0], "artists": [{"name": a.strip()} for a in SP[xid][1].split(",")], "duration": SP[xid][2], "visualIdentity": art, "trackList": []}
    elif (kind, xid) == ("playlist", "mix1"):
        e = {"type": "playlist", "name": "Утро", "title": "Утро", "coverArt": {"sources": [{"url": base + "/art/sp-big"}]},
             "trackList": [item(k) for k in ("trk001", "trk002", "trk003", "trk004")] + [{"uri": "spotify:episode:ep1", "title": "Подкаст", "subtitle": "x", "duration": 1}]}
    elif (kind, xid) == ("playlist", "big1"):
        e = {"type": "playlist", "name": "Большой", "trackList": [{"uri": "spotify:track:t%05d" % i, "title": "T%d" % i, "subtitle": "A", "duration": 1000} for i in range(100)]}
    elif (kind, xid) == ("album", "alb1"):
        e = {"type": "album", "name": "Glass", "visualIdentity": art, "trackList": [item("trk002")]}
    props = {"state": {"data": {"entity": e}}} if e else {"status": 404}
    return '<html><script id="__NEXT_DATA__" type="application/json">%s</script></html>' % json.dumps({"props": {"pageProps": props}})


def mp3_silence(seconds):
    """Тишина в mp3: кадры MPEG1 Layer III, 64 кбит/с, 44,1 кГц, моно (208 байт, 1152 сэмпла)."""
    return (b"\xff\xfb\x50\xc0" + bytes(204)) * round(seconds * 44100 / 1152)


def fake_m4a(seconds, title="", artist=""):
    """Заголовок MP4 с длительностью. Звука нет: серверу важны только сигнатура и атом mvhd."""
    def box(name, body):
        return struct.pack(">I4s", len(body) + 8, name) + body
    def tag(name, text):
        return box(name, box(b"data", struct.pack(">II", 1, 0) + text.encode())) if text else b""
    udta = box(b"udta", box(b"meta", bytes(4) + box(b"ilst", tag(b"\xa9nam", title) + tag(b"\xa9ART", artist)))) if title else b""
    mvhd = bytes(12) + struct.pack(">II", 1000, int(seconds * 1000)) + bytes(80)
    return box(b"ftyp", b"M4A \0\0\2\0isomiso2") + box(b"moov", box(b"mvhd", mvhd) + udta) + box(b"mdat", bytes(20000))


def make_flac(path, seconds, title, artist):
    """Заголовок FLAC с длительностью и тегами, без звука."""
    rate = 44100
    info = bytes(10) + ((rate << 44) | (1 << 41) | (15 << 36) | int(seconds * rate)).to_bytes(8, "big") + bytes(16)
    tags = [b"TITLE=" + title.encode(), b"ARTIST=" + artist.encode()]
    vc = struct.pack("<I", 0) + struct.pack("<I", len(tags)) + b"".join(struct.pack("<I", len(t)) + t for t in tags)
    with open(path, "wb") as f:
        f.write(b"fLaC" + b"\x00" + len(info).to_bytes(3, "big") + info + b"\x84" + len(vc).to_bytes(3, "big") + vc + bytes(3000))


def make_m4a(path, seconds, title, artist):
    with open(path, "wb") as f:
        f.write(fake_m4a(seconds, title, artist))


def fragmented_m4a(seconds, parts=4, how="sample", rate=44100):
    """AAC, нарезанный на куски, как его отдаёт SoundCloud: в заголовке длина 0, звук в блоках moof + mdat.
    how — где записана длина сэмпла: sample (у каждого), tfhd (у куска), trex (одна на весь файл)."""
    def box(name, *body):
        body = b"".join(body)
        return struct.pack(">I", len(body) + 8) + name + body

    def u32(*v):
        return struct.pack(">%dI" % len(v), *v)
    total = round(seconds * rate / 1024)
    moov = box(b"moov", box(b"mvhd", u32(0, 0, 0, 1000, 0), b"\0" * 80),
               box(b"trak", box(b"tkhd", u32(7, 0, 0, 1), b"\0" * 68),
                   box(b"mdia", box(b"mdhd", u32(0, 0, 0, rate, 0), b"\x55\xc4\0\0"), box(b"hdlr", u32(0, 0), b"soun", b"\0" * 13))),
               box(b"mvex", box(b"trex", u32(0, 1, 1, 1024 if how == "trex" else 0, 0, 0))))
    out = box(b"ftyp", b"isom\0\0\0\0isom") + moov
    for i in range(parts):
        n = total * (i + 1) // parts - total * i // parts
        tfhd = box(b"tfhd", u32(0x020008, 1, 1024)) if how == "tfhd" else box(b"tfhd", u32(0x020000, 1))
        row = [1024, 4] if how == "sample" else [4]
        trun = box(b"trun", u32(0x000301 if how == "sample" else 0x000201, n, 0), u32(*(row * n)))
        out += box(b"styp", b"msdh\0\0\0\0") + box(b"moof", box(b"mfhd", u32(0, i + 1)), box(b"traf", tfhd, trun)) + box(b"mdat", b"\0" * 4 * n)
    return out


def make_aac(path, seconds=8):
    if not shutil.which("ffmpeg"):
        with open(path, "wb") as f:
            f.write(fake_m4a(seconds))
        return
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=%d" % seconds,
                    "-c:a", "aac", "-b:a", "96k", path], check=True)


def _plain_fixtures(folder):
    """Без ffmpeg: сервер не раскодирует ни звук, ни картинки, поэтому хватает правильных сигнатур и размеров."""
    def put(name, data):
        with open(os.path.join(folder, name), "wb") as f:
            f.write(data)

    def jpg(n):
        return b"\xff\xd8\xff\xe0" + b"A" * (n - 6) + b"\xff\xd9"
    put("tone.mp3", mp3_silence(6))
    put("seg0.mp3", mp3_silence(3))
    put("seg1.mp3", mp3_silence(3))
    put("cover.jpg", jpg(2000))
    put("big.jpg", jpg(9000))
    put("clip.webm", b"\x1a\x45\xdf\xa3" + b"\0" * 5000)


def make_fixtures(folder):
    os.makedirs(folder, exist_ok=True)
    if not shutil.which("ffmpeg"):
        _plain_fixtures(folder)
        FIX.update({"folder": folder, "tone": os.path.join(folder, "tone.mp3"), "cover": os.path.join(folder, "cover.jpg"),
                    "big": os.path.join(folder, "big.jpg"), "clip": os.path.join(folder, "clip.webm")})
        return FIX
    tone = os.path.join(folder, "tone.mp3")

    def ff(*a):
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error"] + list(a), check=True)
    ff("-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:a", "libmp3lame", "-b:a", "64k", tone)
    ff("-i", tone, "-f", "segment", "-segment_time", "3", "-c", "copy", os.path.join(folder, "seg%d.mp3"))
    cover = os.path.join(folder, "cover.jpg")
    ff("-f", "lavfi", "-i", "color=c=0xd0407a:s=500x500", "-frames:v", "1", cover)
    clip = os.path.join(folder, "clip.webm")
    ff("-f", "lavfi", "-i", "testsrc=size=320x180:rate=12:duration=6", "-c:v", "libvpx-vp9", "-b:v", "150k", "-an", clip)
    big = os.path.join(folder, "big.jpg")
    ff("-f", "lavfi", "-i", "color=c=0x2060d0:s=1600x1600", "-frames:v", "1", big)
    FIX.update(folder=folder, tone=tone, cover=cover, big=big, clip=clip)
    return FIX


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def out(self, code, body, ctype="application/json"):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        d = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        p = urllib.parse.urlparse(self.path).path
        CTL["calls"].append(p)
        if CTL.get("yt_fail"):
            return self.out(CTL["yt_fail"], {"error": "yt"})
        if p.startswith("/youtubei/v1/"):
            return self.out(200, youtube(p.rsplit("/", 1)[1], d, "http://%s" % self.headers["Host"]))
        self.out(404, {"error": "unknown " + p})

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        p = u.path
        base = "http://%s" % self.headers["Host"]
        CTL["calls"].append(p)
        db = tracks_db(base)
        # ---- сайт
        if p == "/":
            return self.out(200, b'<html><script crossorigin src="/assets/a.js"></script>'
                                 b'<script crossorigin src="/assets/b.js"></script></html>', "text/html")
        if p == "/assets/a.js":
            return self.out(200, b"var x=1;", "application/javascript")
        if p == "/assets/b.js":
            return self.out(200, ('var e={api:"x",client_id:"%s",z:1};' % CID["valid"]).encode(), "application/javascript")
        # ---- CDN и обложки
        if p.startswith("/art/") and CTL.get("no_art"):
            return self.out(503, {"error": "art"})
        if p.startswith("/art/"):
            src = FIX["big"] if "t500x500" in p else FIX["cover"]
            return self.out(200, open(src, "rb").read(), "image/jpeg")
        m = re.fullmatch(r"/cdn/(\d+)\.mp3", p)
        if m:
            data = open(FIX["tone"], "rb").read()
            if CTL.get("cut", 0) > 0:  # обрыв связи: обещали весь файл, отдали половину
                CTL["cut"] -= 1
                self.send_response(200)
                self.send_header("Content-Type", "audio/mpeg")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data[:len(data) // 2])
                self.close_connection = True
                return
            if CTL.get("slow"):  # медленный CDN: размер известен сразу, данные идут кусками
                self.send_response(200)
                self.send_header("Content-Type", "audio/mpeg")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                step = len(data) // 8 + 1
                for i in range(0, len(data), step):
                    self.wfile.write(data[i:i + step]); self.wfile.flush()
                    time.sleep(0.4)
                return
            return self.out(200, data, "audio/mpeg")
        m = re.fullmatch(r"/cdn/(\d+)\.m3u8", p)
        if m:
            return self.out(200, ("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:3,\n/cdn/seg0.mp3\n#EXTINF:3,\n/cdn/seg1.mp3\n#EXT-X-ENDLIST\n").encode(),
                            "application/vnd.apple.mpegurl")
        m = re.fullmatch(r"/cdn/seg(\d)\.mp3", p)
        if m:
            return self.out(200, open(os.path.join(FIX["folder"], "seg%s.mp3" % m.group(1)), "rb").read(), "audio/mpeg")
        m = re.fullmatch(r"/embed/(\w+)/(\w+)", p)
        if m:
            return self.out(200, spotify(m.group(1), m.group(2), base).encode(), "text/html")
        # ---- LRCLIB
        m = re.fullmatch(r"/api/get/(\d+)", p)
        if m:
            for c in LRC:
                if c["id"] == int(m.group(1)):
                    return self.out(200, c)
            return self.out(404, {"code": 404, "name": "NotFound"})
        if p == "/api/get":
            for c in LRC:
                if c["trackName"].lower() == q.get("track_name", "").lower() and c["artistName"].lower() == q.get("artist_name", "").lower():
                    return self.out(200, c)
            return self.out(404, {"code": 404, "name": "NotFound"})
        if p == "/api/search":
            tn, an, qq = q.get("track_name", "").lower(), q.get("artist_name", "").lower(), q.get("q", "").lower()
            rows = []
            for c in LRC:
                name = c["trackName"].lower()
                if (tn and (tn in name or name in tn)) or (qq and (name in qq or qq in name)):
                    rows.append(c)
            if tn == "unrelated":
                rows = [LRC[3]]
            return self.out(200, rows)
        # ---- NetEase и lyrics.ovh (дополнительные источники текстов)
        if p == "/api/search/get":
            qq = q.get("s", "").lower()
            rows = [n for n in NETEASE if n["name"].lower() in qq]
            return self.out(200, {"code": 200, "result": {"songs": [{"id": n["id"], "name": n["name"], "artists": [{"name": n["artist"]}],
                                                                       "album": {"name": ""}, "duration": n["ms"]} for n in rows], "songCount": len(rows)}})
        if p == "/api/song/lyric":
            for n in NETEASE:
                if str(n["id"]) == q.get("id"):
                    if n.get("code"):
                        return self.out(200, {"code": n["code"], "msg": "Cheating"})
                    if n["lrc"] is None:
                        return self.out(200, {"code": 200, "uncollected": True, "lrc": {"lyric": ""}})
                    return self.out(200, {"code": 200, "lrc": {"lyric": n["lrc"]}})
            return self.out(200, {"code": 200, "nolyric": True})
        m = re.fullmatch(r"/v1/([^/]+)/([^/]+)", p)
        if m:
            a, t = urllib.parse.unquote(m.group(1)), urllib.parse.unquote(m.group(2))
            if (a, t) in OVH:
                return self.out(200, {"lyrics": OVH[(a, t)]})
            return self.out(404, {"error": "No lyrics found"})
        # ---- SoundCloud API
        if self.headers.get("Host") and p.startswith(("/search", "/resolve", "/tracks", "/users", "/media", "/playlists", "/stream")):
            if q.get("client_id") != CID["valid"]:
                return self.out(401, {"error": "bad client_id"})
            if p == "/search/tracks":
                if CTL["search_fail"]:
                    return self.out(500, {"error": "boom"})
                needle = q.get("q", "").lower()
                hits = [t for t in db.values() if any(w in (t["title"] + " " + t["user"]["username"]).lower() for w in needle.split())]
                return self.out(200, {"collection": hits[int(q.get("offset", 0)):int(q.get("offset", 0)) + int(q.get("limit", 20))], "next_href": None})
            if p == "/resolve":
                url = q["url"]
                if url.endswith("/sets/my-set"):
                    return self.out(200, {"kind": "playlist", "title": "My Set", "artwork_url": "%s/art/1001-large.jpg" % base,
                                          "tracks": [db[1001], {"id": 1002, "kind": "track"}, {"id": 1003, "kind": "track"},
                                                     {"id": 1004, "kind": "track"}, {"id": 1005, "kind": "track"}]})
                if url.endswith("/aria-vale"):
                    return self.out(200, {"kind": "user", "id": 777, "username": "Aria Vale", "avatar_url": ""})
                m = re.search(r"track-(\d+)$", url)
                if m and int(m.group(1)) in db:
                    return self.out(200, db[int(m.group(1))])
                return self.out(404, {"error": "nf"})
            if p == "/tracks":
                ids = [int(x) for x in q.get("ids", "").split(",") if x]
                return self.out(200, [db[i] for i in ids if i in db])
            m = re.fullmatch(r"/tracks/(\d+)/related", p)
            if m:
                CTL.setdefault("related", []).append(m.group(1))
                ids = [2001, 2002, 2003, 2004, 2005, 2006, 2007, 1002, 1006]
                return self.out(200, {"collection": [db[i] for i in ids], "next_href": None})
            if p == "/search/users":
                needle = q.get("q", "").lower()
                hits = [dict(u, avatar_url="%s/art/u%s-large.jpg" % (base, k)) for k, u in USERS.items() if any(w in u["username"].lower() for w in needle.split())]
                return self.out(200, {"collection": hits, "next_href": None})
            def pset(i, title, st, ids, year):
                return {"id": i, "title": title, "set_type": st, "is_album": st == "album", "track_count": len(ids), "duration": 6000 * len(ids),
                        "release_date": "%s-05-01T00:00:00Z" % year, "likes_count": 40, "permalink_url": "https://soundcloud.com/aria-vale/sets/s%d" % i,
                        "artwork_url": "%s/art/%d-large.jpg" % (base, ids[0]), "user": {"id": 777, "username": "Aria Vale"},
                        "tracks": [db[ids[0]]] + [{"id": x, "kind": "track"} for x in ids[1:]]}
            SETS = {501: pset(501, "Северные огни", "album", [1001, 1003], 2024), 502: pset(502, "Ночной эфир", "ep", [1003], 2022),
                    601: pset(601, "Для дороги", "", [1001, 1002, 1003], 2023)}
            if p == "/users/777/albums":
                return self.out(200, {"collection": [SETS[501], SETS[502]], "next_href": None})
            if p == "/users/777/playlists_without_albums":
                return self.out(200, {"collection": [SETS[601]], "next_href": None})
            if p == "/stream/users/777/reposts":
                return self.out(200, {"collection": [{"type": "track-repost", "track": db[2001]}, {"type": "playlist-repost", "playlist": SETS[601]}], "next_href": None})
            if p == "/users/777/relatedartists":
                return self.out(200, {"collection": [dict(USERS["778"], avatar_url="%s/art/u778-large.jpg" % base)], "next_href": None})
            m = re.fullmatch(r"/playlists/(\d+)", p)
            if m:
                i = int(m.group(1))
                return self.out(200, SETS[i]) if i in SETS else self.out(404, {})
            m = re.fullmatch(r"/users/(77[78])", p)
            if m:
                return self.out(200, dict(USERS[m.group(1)], avatar_url="%s/art/u%s-large.jpg" % (base, m.group(1))))
            m = re.fullmatch(r"/users/(77[78])/(toptracks|tracks)", p)
            if m and m.group(1) in USER_TRACKS and not (m.group(1) == "777" and m.group(2) == "tracks"):
                return self.out(200, {"collection": [db[i] for i in USER_TRACKS[m.group(1)]], "next_href": None})
            m = re.fullmatch(r"/tracks/(\d+)", p)
            if m:
                i = int(m.group(1))
                return self.out(200, db[i]) if i in db else self.out(404, {})
            m = re.fullmatch(r"/users/777/(tracks|likes)", p)
            if m:
                items = [db[1001], db[1003]]
                if m.group(1) == "likes":
                    items = [{"kind": "like", "track": db[1002]}]
                return self.out(200, {"collection": items, "next_href": None})
            m = re.fullmatch(r"/media/(\d+)/(progressive|hls)", p)
            if m:
                if q.get("track_authorization") != "auth%s" % m.group(1):
                    return self.out(401, {"error": "auth"})
                ext = "mp3" if m.group(2) == "progressive" else "m3u8"
                return self.out(200, {"url": "%s/cdn/%s.%s" % (base, m.group(1), ext)})
        self.out(404, {"error": "unknown " + p})


def start():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return "http://127.0.0.1:%d" % srv.server_address[1], srv
