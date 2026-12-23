"""Pictures inside other files: previews that cameras, CAD and design programs save along."""
import html
import mmap
import re
import struct
import zipfile
from urllib.parse import quote

from .media import Preview, Unfit, human

PNG, JPEG = b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff"
IMAGES = ((PNG, "image/png"), (JPEG, "image/jpeg"), (b"GIF8", "image/gif"), (b"BM", "image/bmp"))
MOST = 80_000_000
# Where design programs keep a preview, best first.
INSIDE = re.compile(r"(^|/)(mergedimage\.png|previews?/(preview|preview-large)\.\w+|preview\.(png|jpe?g|webp)|quicklook/(preview|thumbnail)\.\w+"
                    r"|preview-?(web|micro)?\.jpg|thumbnails?/thumbnail\.\w+|thumbnail\.(png|jpe?g)|docprops/thumbnail\.jpe?g|[^/]*thumbnail[^/]*\.png|meta-inf/thumbnail\.\w+)$", re.I)


def kind_of(data):
    """The type of a picture by its first bytes. Only these are ever sent out of another file."""
    if data[8:12] == b"WEBP":
        return "image/webp"
    if data[:256].lstrip().startswith((b"<svg", b"<?xml")) and b"<svg" in data[:2000]:
        return "image/svg+xml"
    return next((name for magic, name in IMAGES if data.startswith(magic)), None)


def link(ctx, place):
    """The address of something inside a file, for <img>. See Handler.inside."""
    return quote(ctx.path.name, errors="surrogateescape") + "?inside=" + quote(str(place), safe="")


def read(path, place):
    """(type, bytes) of a picture at a place that link() was given, or None."""
    where = re.fullmatch(r"(\d{1,15})\+(\d{1,10})", place)
    if where:
        with path.open("rb") as f:
            f.seek(int(where[1]))
            data = f.read(min(int(where[2]), MOST))
    else:
        with zipfile.ZipFile(path) as z:
            info = z.getinfo(place)
            if info.file_size > MOST:
                return None
            data = z.read(info)
    kind = kind_of(data)
    return (kind, data) if kind else None


def _show(ctx, place, note):
    return Preview(
        f'<div class="stage image" data-note="{html.escape(note)}"><img src="{link(ctx, place)}" alt="{ctx.name}" draggable="false">'
        f'<div class="loader"><i></i><span>Loading picture</span></div>'
        f'<div class="tools"><button data-zoom="out">−</button><output></output><button data-zoom="in">+</button>'
        f'<button data-zoom="fit">Fit</button><button data-zoom="one">1:1</button></div></div>', "full", scripts=("viewers.js",))


def _jpeg_size(data, at):
    """(width, height, whether browsers know this kind) of the JPEG at a place."""
    at += 2
    for _ in range(200):
        if at + 9 > len(data) or data[at] != 0xFF:
            return None
        mark = data[at + 1]
        if mark == 0xFF:
            at += 1
            continue
        if 0xC0 <= mark <= 0xCF and mark not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", data[at + 5:at + 9])
            return width, height, mark in (0xC0, 0xC1, 0xC2)
        if mark == 0xDA:
            return None
        at += 2 + int.from_bytes(data[at + 2:at + 4], "big")
    return None


def _largest(data):
    """The place of the largest PNG or JPEG in a file: (pixels, start, length)."""
    best = (0, 0, 0)
    at = data.find(PNG)
    while at >= 0:
        width, height = struct.unpack(">II", data[at + 16:at + 24]) if at + 24 <= len(data) else (0, 0)
        end = data.find(b"IEND\xaeB`\x82", at)
        if end > 0 and width * height < 4e8:
            best = max(best, (width * height, at, end + 8 - at))
        at = data.find(PNG, at + 8)
    at, tries = data.find(JPEG), 0
    while at >= 0 and tries < 5000:
        size = _jpeg_size(data, at)
        if size and size[2] and size[0] * size[1] > best[0] and size[0] < 30000 and size[1] < 30000:
            best = (size[0] * size[1], at, min(len(data) - at, MOST))
        at, tries = data.find(JPEG, at + 3), tries + 1
    return best


def _search(ctx, smallest):
    if ctx.path.stat().st_size < 100:
        raise Unfit("it is empty")
    with ctx.path.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
        pixels, start, length = _largest(data)
    if pixels < smallest:
        raise Unfit("it holds no preview picture")
    return f"{start}+{length}"


def render_raw(ctx):
    """Photos as the sensor saw them. Cameras add a finished picture, which is at once
    what the photographer saw and far quicker to show."""
    return _show(ctx, _search(ctx, 100_000), "The camera's own picture")


def render_inside(ctx):
    """Files of design and CAD programs that only those programs can fully read."""
    with ctx.path.open("rb") as f:
        head = f.read(4096)
    if head.startswith(b"PK\3\4"):
        with zipfile.ZipFile(ctx.path) as z:
            found = [(i.file_size, i.filename) for i in z.infolist() if INSIDE.search(i.filename) and i.file_size < MOST]
            best = max(found, default=None)
            if not best:
                raise Unfit("it holds no preview picture")
            return _show(ctx, best[1], "Preview saved in the file")
    if head[:7] == b"BLENDER" or head[:4] == b"\x28\xb5\x2f\xfd" or head[:2] == b"\x1f\x8b":
        return _blend(ctx)
    if ctx.ext in ("dwg", "dwt"):
        bitmap = _dwg(ctx.path)
        if bitmap:
            return bitmap
    return _show(ctx, _search(ctx, 1000), "Preview saved in the file")


def _data_picture(ctx, data, kind, note):
    import base64
    shown = _show(ctx, "", note)
    shown.body = re.sub(r'<img src="[^"]*"', lambda m: f'<img src="data:{kind};base64,{base64.b64encode(data).decode()}"', shown.body)
    return shown


def _png(width, height, rgba):
    import zlib

    def chunk(name, data):
        return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))
    rows = b"".join(b"\0" + rgba[y * width * 4:(y + 1) * width * 4] for y in range(height))
    return PNG + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows, 6)) + chunk(b"IEND", b"")


def _blend(ctx):
    """Blender keeps a small picture near the start, as plain pixels, bottom row first."""
    import gzip
    with ctx.path.open("rb") as f:
        head = f.read(4)
    if head[:2] == b"\x1f\x8b":
        opener = gzip.open
    elif head == b"\x28\xb5\x2f\xfd":
        try:
            from compression.zstd import open as opener  # Python 3.14 and later
        except ImportError:
            raise Unfit("it is packed in a way that needs Python 3.14") from None
    else:
        opener = open
    with opener(ctx.path, "rb") as f:
        data = f.read(2_000_000)
    if data[:7] != b"BLENDER":
        raise Unfit("it is not a Blender file")
    at = data.find(b"TEST")
    order = ">" if data[8:9] == b"V" else "<"
    for skip in (24, 20, 32):  # the size of what comes before, in different versions
        if at < 0 or at + skip + 8 > len(data):
            break
        width, height = struct.unpack(order + "ii", data[at + skip:at + skip + 8])
        if 0 < width <= 1024 and 0 < height <= 1024:
            pixels = data[at + skip + 8:at + skip + 8 + width * height * 4]
            rows = [pixels[y * width * 4:(y + 1) * width * 4] for y in range(height)][::-1]
            if len(pixels) == width * height * 4:
                return _data_picture(ctx, _png(width, height, b"".join(rows)), "image/png", "Preview saved in the file")
    raise Unfit("it was saved without a preview picture")


def _dwg(path):
    """AutoCAD drawings say near the start where their preview is."""
    with path.open("rb") as f:
        head = f.read(32)
        if head[:2] != b"AC" or len(head) < 32:
            raise Unfit("it is not a drawing")
        f.seek(int.from_bytes(head[13:17], "little") + 16)
        table = f.read(5 + 9 * 20)
        if len(table) < 5:
            return None
        for i in range(table[4]):
            kind, at, size = struct.unpack("<BII", table[5 + i * 9:14 + i * 9].ljust(9, b"\0"))
            if kind == 6 and 0 < size < MOST:
                return _show(_Named(path), f"{at}+{size}", "Preview saved in the file")
            if kind == 2 and 40 < size < MOST:  # a bitmap without its first 14 bytes
                f.seek(at)
                data = f.read(size)
                bits, used = struct.unpack("<H", data[14:16])[0], struct.unpack("<I", data[32:36])[0]
                colors = (used or 1 << bits) * 4 if bits <= 8 else 0
                bitmap = b"BM" + struct.pack("<IHHI", size + 14, 0, 0, 14 + struct.unpack("<I", data[:4])[0] + colors) + data
                return _data_picture(_Named(path), bitmap, "image/bmp", "Preview saved in the file")
    return None


class _Named:
    def __init__(self, path):
        self.path, self.name = path, html.escape(path.name)


def render_comic(ctx):
    """A zip of pages."""
    with zipfile.ZipFile(ctx.path) as z:
        names = [i.filename for i in z.infolist() if re.search(r"\.(jpe?g|png|webp|gif|avif)$", i.filename, re.I) and "__MACOSX" not in i.filename]
    if not names:
        raise Unfit("it holds no pages")
    names.sort(key=lambda n: [int(p) if p.isdigit() else p.lower() for p in re.split(r"(\d+)", n)])
    pages = "".join(f'<img src="{link(ctx, n)}" loading="lazy" alt="Page {i}">' for i, n in enumerate(names, 1))
    return Preview(f'<article class="comic"><p>{len(names)} pages, {human(ctx.path.stat().st_size)}</p>{pages}</article>')
