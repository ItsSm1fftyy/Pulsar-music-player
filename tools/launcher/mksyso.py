"""Собирает rsrc_windows_amd64.syso (COFF-объект с ресурсом иконки) для Go-линковщика."""
import struct, sys
pngs = [open(p, "rb").read() for p in sys.argv[2:]]
from PIL import Image
import io
sizes = [Image.open(io.BytesIO(d)).size[0] for d in pngs]
# каждое изображение — RT_ICON; маленькие кладём как BMP (DIB), чтобы работали и старые оболочки, 256 — как PNG
def dib(png):
    im = Image.open(io.BytesIO(png)).convert("RGBA"); w, h = im.size
    px = im.tobytes("raw", "BGRA")
    rows = [px[y * w * 4:(y + 1) * w * 4] for y in range(h)][::-1]
    mask_row = ((w + 31) // 32) * 4
    hdr = struct.pack("<IiiHHIIiiII", 40, w, h * 2, 1, 32, 0, w * h * 4 + mask_row * h, 0, 0, 0, 0)
    return hdr + b"".join(rows) + b"\0" * (mask_row * h)
images = [d if s >= 256 else dib(d) for d, s in zip(pngs, sizes)]
grp = struct.pack("<HHH", 0, 1, len(images))
for i, (img, s) in enumerate(zip(images, sizes)):
    grp += struct.pack("<BBBBHHIH", s % 256, s % 256, 0, 0, 1, 32, len(img), i + 1)
# дерево: тип -> имя/номер -> язык -> данные
tree = [(3, [(i + 1, img) for i, img in enumerate(images)]), (14, [(1, grp)])]
LANG = 0x0409
def dirhdr(n): return struct.pack("<IIHHHH", 0, 0, 0, 0, 0, n)
# считаем раскладку
off = 16 + 8 * len(tree)            # корень
l2 = []                              # смещения каталогов второго уровня
for _, items in tree:
    l2.append(off); off += 16 + 8 * len(items)
l3 = []
for _, items in tree:
    row = []
    for _ in items:
        row.append(off); off += 16 + 8
    l3.append(row)
de = []
for _, items in tree:
    row = []
    for _ in items:
        row.append(off); off += 16
    de.append(row)
data_off = []
off = (off + 7) & ~7
for _, items in tree:
    row = []
    for _, blob in items:
        row.append(off); off += (len(blob) + 7) & ~7
    data_off.append(row)
buf = bytearray(off)
def put(o, b): buf[o:o + len(b)] = b
put(0, dirhdr(len(tree)))
for k, (t, items) in enumerate(tree):
    put(16 + 8 * k, struct.pack("<II", t, 0x80000000 | l2[k]))
    put(l2[k], dirhdr(len(items)))
    for j, (rid, blob) in enumerate(items):
        put(l2[k] + 16 + 8 * j, struct.pack("<II", rid, 0x80000000 | l3[k][j]))
        put(l3[k][j], dirhdr(1)); put(l3[k][j] + 16, struct.pack("<II", LANG, de[k][j]))
        put(de[k][j], struct.pack("<IIII", data_off[k][j], len(blob), 0, 0))
        put(data_off[k][j], blob)
relocs = [de[k][j] for k in range(len(tree)) for j in range(len(tree[k][1]))]
raw = bytes(buf)
sec_raw = 20 + 40
rel_ptr = sec_raw + len(raw)
sym_ptr = rel_ptr + 10 * len(relocs)
out = struct.pack("<HHIIIHH", 0x8664, 1, 0, sym_ptr, 1, 0, 0)
out += struct.pack("<8sIIIIIIHHI", b".rsrc", 0, 0, len(raw), sec_raw, rel_ptr, 0, len(relocs), 0, 0x40000040)
out += raw
for r in relocs: out += struct.pack("<IIH", r, 0, 3)  # IMAGE_REL_AMD64_ADDR32NB
out += struct.pack("<8sIhHBB", b".rsrc", 0, 1, 0, 3, 0)
out += struct.pack("<I", 4)
open(sys.argv[1], "wb").write(out)
print("syso", len(out), "images", sizes)
