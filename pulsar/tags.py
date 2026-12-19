"""Минимальное чтение тегов (ID3, FLAC, MP4) и запись ID3 без внешних библиотек."""
import os
import struct

_BR_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
_BR_V1_L2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0]
_BR_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]
_SR = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000]}


def _syncsafe(b):
    return ((b[0] & 0x7F) << 21) | ((b[1] & 0x7F) << 14) | ((b[2] & 0x7F) << 7) | (b[3] & 0x7F)


def _fix_latin(raw):
    """Старые русские mp3 часто хранят cp1251 под видом latin-1."""
    if all(c < 0x80 for c in raw):
        return raw.decode("ascii")
    cp = raw.decode("cp1251", "replace")
    letters = [c for c in cp if c.isalpha()]
    if letters and sum(1 for c in letters if "Ѐ" <= c <= "ӿ") / len(letters) >= 0.6:
        return cp
    return raw.decode("latin-1")


def _text(b):
    if not b:
        return ""
    enc, raw = b[0], b[1:]
    if enc == 0:
        s = _fix_latin(raw.split(b"\x00")[0])
    else:
        codec = {1: "utf-16", 2: "utf-16-be", 3: "utf-8"}.get(enc, "utf-8")
        s = raw.decode(codec, "replace")
    return s.split("\x00")[0].strip()


def _image(b):
    """Достаёт картинку из тела APIC/PIC по сигнатуре, не разбирая описание."""
    cands = [i for i in (b.find(b"\xff\xd8\xff", 0, 1500), b.find(b"\x89PNG", 0, 1500)) if i >= 0]
    return b[min(cands):] if cands else None


def _unsync(b):
    """Обратное преобразование «unsynchronisation»: после каждого FF в тег вставлен лишний ноль."""
    return b.replace(b"\xff\x00", b"\xff")


def _id3(f, info):
    h = f.read(10)
    ver, flags, size = h[3], h[5], _syncsafe(h[6:10])
    data = f.read(size)
    if flags & 0x80 and ver < 4:  # в 2.2 и 2.3 так закодирован весь тег: без этого обложка читалась битой
        data = _unsync(data)
    pos = 0
    if flags & 0x40 and ver >= 3 and len(data) >= 4:
        pos = _syncsafe(data[0:4]) if ver == 4 else int.from_bytes(data[0:4], "big") + 4
    hdr = 6 if ver == 2 else 10
    while pos + hdr <= len(data):
        if ver == 2:
            fid = data[pos:pos + 3].decode("latin-1")
            fsz = int.from_bytes(data[pos + 3:pos + 6], "big")
        else:
            fid = data[pos:pos + 4].decode("latin-1")
            fsz = _syncsafe(data[pos + 4:pos + 8]) if ver == 4 else int.from_bytes(data[pos + 4:pos + 8], "big")
        if not fid.strip("\x00") or fsz <= 0:
            break
        body = data[pos + hdr:pos + hdr + fsz]
        if ver == 4:  # в 2.4 — каждый кадр отдельно, у кадра может быть ещё и поле с длиной
            ff = data[pos + 9]
            if ff & 0x01:
                body = body[4:]
            if ff & 0x02:
                body = _unsync(body)
        pos += hdr + fsz
        if fid in ("TIT2", "TT2") and not info["title"]:
            info["title"] = _text(body)
        elif fid in ("TPE1", "TP1") and not info["artist"]:
            info["artist"] = _text(body)
        elif fid in ("TALB", "TAL") and not info["album"]:
            info["album"] = _text(body)
        elif fid in ("APIC", "PIC") and not info["cover"]:
            info["cover"] = _image(body)
    return 10 + size


def _mp3_duration(f, start, total):
    f.seek(start)
    buf = f.read(8192)
    i = 0
    while i + 4 <= len(buf):
        if buf[i] == 0xFF and (buf[i + 1] & 0xE0) == 0xE0:
            b1, b2, b3 = buf[i + 1], buf[i + 2], buf[i + 3]
            ver = (b1 >> 3) & 3          # 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
            layer = (b1 >> 1) & 3        # 1 = L3, 2 = L2
            bri, sri = (b2 >> 4) & 15, (b2 >> 2) & 3
            if ver == 1 or layer not in (1, 2) or bri in (0, 15) or sri == 3:
                i += 1
                continue
            sr = _SR[ver][sri]
            if ver == 3:
                br = (_BR_V1_L3 if layer == 1 else _BR_V1_L2)[bri] * 1000
                spf = 1152
            else:
                br = _BR_V2_L3[bri] * 1000
                spf = 576 if layer == 1 else 1152
            mono = (b3 >> 6) == 3
            side = (17 if mono else 32) if ver == 3 else (9 if mono else 17)
            tag = buf[i + 4 + side:i + 8 + side]
            if tag in (b"Xing", b"Info") and len(buf) >= i + 4 + side + 12:
                fl = int.from_bytes(buf[i + 8 + side:i + 12 + side], "big")
                if fl & 1:
                    frames = int.from_bytes(buf[i + 12 + side:i + 16 + side], "big")
                    return frames * spf / sr
            vb = buf[i + 36:i + 40]
            if vb == b"VBRI" and len(buf) >= i + 50:
                frames = int.from_bytes(buf[i + 46:i + 50], "big")
                return frames * spf / sr
            if br:
                return max(0, total - i - start) * 8.0 / br
            return 0.0
        i += 1
    return 0.0


def _flac(f, info):
    f.seek(4)
    while True:
        h = f.read(4)
        if len(h) < 4:
            break
        last, typ, ln = h[0] & 0x80, h[0] & 0x7F, int.from_bytes(h[1:4], "big")
        if typ in (0, 4, 6) and ln < 40_000_000:
            body = f.read(ln)
        else:
            f.seek(ln, 1)
            body = b""
        if typ == 0 and len(body) >= 18:
            v = int.from_bytes(body[10:18], "big")
            sr, total = (v >> 44) & 0xFFFFF, v & 0xFFFFFFFFF
            if sr:
                info["duration"] = total / sr
        elif typ == 4 and len(body) >= 8:
            p = 4 + struct.unpack("<I", body[:4])[0]
            n = struct.unpack("<I", body[p:p + 4])[0]
            p += 4
            for _ in range(n):
                if p + 4 > len(body):
                    break
                cl = struct.unpack("<I", body[p:p + 4])[0]
                kv = body[p + 4:p + 4 + cl].decode("utf-8", "replace")
                p += 4 + cl
                k, _, v = kv.partition("=")
                k = k.upper()
                if k == "TITLE" and not info["title"]:
                    info["title"] = v.strip()
                elif k in ("ARTIST", "ALBUMARTIST") and not info["artist"]:
                    info["artist"] = v.strip()
                elif k == "ALBUM" and not info["album"]:
                    info["album"] = v.strip()
        elif typ == 6 and not info["cover"]:
            try:
                p = 4
                ml = struct.unpack(">I", body[p:p + 4])[0]
                p += 4 + ml
                dl = struct.unpack(">I", body[p:p + 4])[0]
                p += 4 + dl + 16
                dn = struct.unpack(">I", body[p:p + 4])[0]
                info["cover"] = body[p + 4:p + 4 + dn]
            except (struct.error, IndexError):
                pass
        if last:
            break


def _mp4_items(buf, start, end, info, depth=0):
    pos = start
    while pos + 8 <= end:
        size, name = struct.unpack(">I4s", buf[pos:pos + 8])
        hdr = 8
        if size == 1 and pos + 16 <= end:
            size = struct.unpack(">Q", buf[pos + 8:pos + 16])[0]
            hdr = 16
        if size < hdr:
            break
        body_s, body_e = pos + hdr, min(pos + size, end)
        if name in (b"moov", b"udta", b"ilst", b"trak") and depth < 6:
            _mp4_items(buf, body_s, body_e, info, depth + 1)
        elif name == b"meta" and depth < 6:
            _mp4_items(buf, body_s + 4, body_e, info, depth + 1)
        elif name == b"mvhd":
            ver = buf[body_s]
            if ver == 1 and body_e - body_s >= 32:
                ts, du = struct.unpack(">IQ", buf[body_s + 20:body_s + 32])
            elif body_e - body_s >= 20:
                ts, du = struct.unpack(">II", buf[body_s + 12:body_s + 20])
            else:
                ts, du = 0, 0
            if ts and du not in (0xFFFFFFFF, 0xFFFFFFFFFFFFFFFF):  # все единицы — «длина неизвестна»
                info["duration"] = du / ts
        elif name in (b"\xa9nam", b"\xa9ART", b"\xa9alb", b"covr"):
            d = body_s
            if d + 16 <= body_e and buf[d + 4:d + 8] == b"data":
                payload = buf[d + 16:body_e]
                if name == b"covr":
                    info["cover"] = info["cover"] or payload
                else:
                    key = {b"\xa9nam": "title", b"\xa9ART": "artist", b"\xa9alb": "album"}[name]
                    info[key] = info[key] or payload.decode("utf-8", "replace").strip()
        pos += size


def _boxes(buf, start, end):
    """Блоки mp4 внутри buf[start:end]: (имя, начало содержимого, конец)."""
    while start + 8 <= end:
        size, name = struct.unpack(">I4s", buf[start:start + 8])
        hdr = 8
        if size == 1 and start + 16 <= end:
            size = struct.unpack(">Q", buf[start + 8:start + 16])[0]
            hdr = 16
        elif size == 0:
            size = end - start
        if size < hdr:
            return
        yield name, start + hdr, min(start + size, end)
        start += size


def _fragment_track(buf):
    """Звуковая дорожка файла, нарезанного на фрагменты: (номер, тиков в секунде, длина сэмпла по умолчанию).
    None, если файл обычный: у него вся длина в заголовке."""
    moov = next(_boxes(buf, 0, len(buf)))
    kids = list(_boxes(buf, moov[1], moov[2]))
    defaults = {}
    for name, s, e in kids:
        if name == b"mvex":
            for n, a, _ in _boxes(buf, s, e):
                if n == b"trex":
                    tid, _, dur = struct.unpack(">III", buf[a + 4:a + 16])
                    defaults[tid] = dur
    if not defaults:
        return None
    for name, s, e in kids:
        if name != b"trak":
            continue
        tid = scale = 0
        sound = False
        for n, a, b in _boxes(buf, s, e):
            if n == b"tkhd":
                p = a + (20 if buf[a] == 1 else 12)
                tid = struct.unpack(">I", buf[p:p + 4])[0]
            elif n == b"mdia":
                for m, c, _ in _boxes(buf, a, b):
                    if m == b"mdhd":
                        p = c + (20 if buf[c] == 1 else 12)
                        scale = struct.unpack(">I", buf[p:p + 4])[0]
                    elif m == b"hdlr":
                        sound = buf[c + 8:c + 12] == b"soun"
        if sound and tid and scale:
            return tid, scale, defaults.get(tid, 0)
    return None


def _fragment_ticks(buf, track):
    """Сколько тиков звука в одном фрагменте (блок moof)."""
    tid, _, default = track
    ticks = 0
    moof = next(_boxes(buf, 0, len(buf)))
    for name, s, e in _boxes(buf, moof[1], moof[2]):
        if name != b"traf":
            continue
        dur = default
        for n, a, b in _boxes(buf, s, e):
            flags = struct.unpack(">I", buf[a:a + 4])[0] & 0xFFFFFF
            if n == b"tfhd":
                if struct.unpack(">I", buf[a + 4:a + 8])[0] != tid:
                    break
                p = a + 8 + (8 if flags & 0x01 else 0) + (4 if flags & 0x02 else 0)
                if flags & 0x08:
                    dur = struct.unpack(">I", buf[p:p + 4])[0]
            elif n == b"trun":
                count = struct.unpack(">I", buf[a + 4:a + 8])[0]
                if not flags & 0x100:
                    ticks += count * dur
                    continue
                p = a + 8 + (4 if flags & 0x01 else 0) + (4 if flags & 0x04 else 0)
                step = 4 * bin(flags & 0xF00).count("1")  # длина, размер, флаги, сдвиг: что из этого записано
                for q in range(p, min(p + count * step, b - 3), step):
                    ticks += struct.unpack(">I", buf[q:q + 4])[0]
    return ticks


def _mp4(f, info):
    f.seek(0, 2)
    total = f.tell()
    pos = 0
    track, ticks = None, 0
    while pos + 8 <= total:
        f.seek(pos)
        h = f.read(16)
        size, name = struct.unpack(">I4s", h[:8])
        if size == 1:
            size = struct.unpack(">Q", h[8:16])[0]
        elif size == 0:
            size = total - pos
        if size < 8:
            break
        if name == b"moov" and size < 64_000_000:
            f.seek(pos)
            buf = f.read(size)
            _mp4_items(buf, 0, size, info)
            track = _fragment_track(buf)
            if not track:
                break
        elif name == b"moof" and track and size < 64_000_000:
            # SoundCloud отдаёт AAC кусками, общей длины в заголовке нет: складываем длину кусков
            f.seek(pos)
            ticks += _fragment_ticks(f.read(size), track)
            info["duration"] = max(info["duration"], ticks / track[1])
        pos += size


def read_tags(path):
    info = {"title": "", "artist": "", "album": "", "duration": 0.0, "cover": None}
    try:
        total = os.path.getsize(path)
        with open(path, "rb") as f:
            head = f.read(12)
            f.seek(0)
            if head[:3] == b"ID3":
                end = _id3(f, info)
                info["duration"] = _mp3_duration(f, end, total)
            elif head[:4] == b"fLaC":
                _flac(f, info)
            elif head[4:8] == b"ftyp":
                _mp4(f, info)
            elif path.lower().endswith(".mp3"):
                info["duration"] = _mp3_duration(f, 0, total)
    except (OSError, ValueError, IndexError, struct.error):
        pass
    return info


def guess_from_name(path):
    """«Артист - Название.mp3» → (артист, название)."""
    stem = os.path.splitext(os.path.basename(path))[0].replace("_", " ").strip()
    for sep in (" - ", " – ", " — "):
        if sep in stem:
            a, b = stem.split(sep, 1)
            if a.strip() and b.strip():
                return a.strip(), b.strip()
    return "", stem


def image_ext(data):
    return "png" if data[:4] == b"\x89PNG" else "jpg"


def build_id3(title, artist, album, cover=None):
    """ID3v2.3: чтобы скачанные файлы выглядели нормально и в других плеерах."""
    def frame(fid, body):
        return fid + struct.pack(">I", len(body)) + b"\x00\x00" + body

    def txt(s):
        return b"\x01" + s.encode("utf-16")

    frames = b""
    if title:
        frames += frame(b"TIT2", txt(title))
    if artist:
        frames += frame(b"TPE1", txt(artist))
    if album:
        frames += frame(b"TALB", txt(album))
    if cover:
        mime = b"image/png" if cover[:4] == b"\x89PNG" else b"image/jpeg"
        frames += frame(b"APIC", b"\x00" + mime + b"\x00\x03\x00" + cover)
    if not frames:
        return b""
    n = len(frames)
    size = bytes([(n >> 21) & 0x7F, (n >> 14) & 0x7F, (n >> 7) & 0x7F, n & 0x7F])
    return b"ID3\x03\x00\x00" + size + frames


# ---------------------------------------------------------------- настоящий формат файла
def _id3_len(head):
    """Длина ID3v2-тега в начале файла (0, если тега нет)."""
    if len(head) >= 10 and head[:3] == b"ID3":
        return 10 + _syncsafe(head[6:10]) + (10 if head[5] & 0x10 else 0)
    return 0


def sniff_ext(head):
    """Расширение по содержимому, а не по имени: mp3, m4a, opus, ogg, webm, flac, wav, aac. None — не узнали."""
    if head[:4] == b"OggS":
        return "opus" if b"OpusHead" in head[:200] else "ogg"
    if head[4:8] == b"ftyp":
        return "m4a"
    if head[:4] == b"\x1a\x45\xdf\xa3":
        return "webm"
    if head[:4] == b"fLaC":
        return "flac"
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "wav"
    if len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xF6) == 0xF0:
        return "aac"  # ADTS: у mp3 в этих битах слой ≠ 0
    if head[:3] == b"ID3" or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0):
        return "mp3"
    return None


def foreign_behind_id3(path):
    """Файл начинается с ID3, а за ним не mp3 (например, AAC в обёртке MP4). Так получалось, когда трек
    из SoundCloud приходил не в mp3, а плеер дописывал к нему mp3-тег. Возвращает (длина тега, настоящее
    расширение) или None. Браузер такой файл не открывает."""
    try:
        with open(path, "rb") as f:
            head = f.read(10)
            n = _id3_len(head)
            if not n:
                return None
            f.seek(n)
            body = f.read(256)
    except OSError:
        return None
    ext = sniff_ext(body)
    return (n, ext) if ext and ext not in ("mp3",) else None


def strip_prefix(src, dest, skip):
    """Копирует файл без первых skip байт."""
    with open(src, "rb") as a, open(dest, "wb") as b:
        a.seek(skip)
        while True:
            chunk = a.read(1 << 20)
            if not chunk:
                break
            b.write(chunk)
