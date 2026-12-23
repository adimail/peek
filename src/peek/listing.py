"""What is inside archives, disk images and packages. Only the list is read; nothing is unpacked."""
import bz2
import gzip
import html
import itertools
import lzma
import struct
import tarfile
import zipfile
import zlib

from .media import MAX_UNPACKED, Limited, Unfit, article, human, table

MOST = 2000


def render_archive(ctx):
    with ctx.path.open("rb") as f:
        head = f.read(560)
    found = next((read for magic, read in READERS if head.startswith(magic)), None)
    if head[257:262] == b"ustar":
        found = _tar
    if zipfile.is_zipfile(ctx.path):  # also programs and pictures with a zip at their end
        found = _zip
    if not found and ctx.ext in ("iso", "udf"):
        found = _iso
    if not found and ctx.ext in ("tar", "tgz", "tbz", "tbz2", "txz"):
        found = _tar
    if not found:
        raise Unfit("it is not an archive of a known kind")
    entries, total, note = found(ctx)
    more = f", showing the first {len(entries):,}" if total > len(entries) else ""
    rows = [(name, "" if size is None else human(size)) for name, size in entries]
    return article(f"<h2>{ctx.name}</h2><p>{total:,} entr{'y' if total == 1 else 'ies'}{more}{html.escape(note)}</p>{table(rows)}")


def _zip(ctx):
    with zipfile.ZipFile(ctx.path) as z:
        infos = z.infolist()
    note = ", protected with a password" if any(i.flag_bits & 1 for i in infos[:MOST]) else ""
    return [(i.filename, i.file_size) for i in infos[:MOST]], len(infos), note


def _tar(ctx, f=None):
    openers = {b"\x1f\x8b": gzip.open, b"BZ": bz2.open, b"\xfd7": lzma.open}
    entries, note = [], ""
    with ctx.path.open("rb") as g:
        opener = openers.get(g.read(2), open)
    with (f or opener(ctx.path, "rb")) as f:
        # Getting from one name to the next means unpacking all that is between.
        try:
            with tarfile.open(fileobj=Limited(f), mode="r|") as t:
                for m in itertools.islice(t, MOST):
                    entries.append((m.name, m.size))
        except (EOFError, OSError, tarfile.TarError, lzma.LZMAError, zlib.error) as e:
            if not entries:
                raise
            note = f", {e}"
    return entries, len(entries), note


def _packed(ctx):
    """One packed file, or a tar inside one."""
    try:
        return _tar(ctx)
    except tarfile.TarError:
        name = ctx.path.stem
        size = None
        if ctx.ext == "gz" and ctx.path.stat().st_size < 1 << 30:
            with ctx.path.open("rb") as f:
                f.seek(-4, 2)
                size = struct.unpack("<I", f.read(4))[0]
        return [(name, size)], 1, ""


def _zstd(ctx):
    try:
        from compression import zstd
    except ImportError:
        raise Unfit("it is packed in a way that needs Python 3.14") from None
    try:
        return _tar(ctx, zstd.open(ctx.path, "rb"))
    except tarfile.TarError:
        return [(ctx.path.stem, None)], 1, ""


def _rar(ctx):
    entries, count = [], 0
    with ctx.path.open("rb") as f:
        head = f.read(8)
        if head[:7] == b"Rar!\x1a\x07\0":  # version 4 and before
            f.seek(7)
            while len(start := f.read(7)) == 7:
                at = f.tell() - 7
                _, kind, flags, size = struct.unpack("<HBHH", start)
                body = f.read(max(size - 7, 0))
                extra = struct.unpack("<I", body[:4])[0] if flags & 0x8000 and len(body) >= 4 else 0
                if kind == 0x74 and len(body) >= 25:
                    n = struct.unpack("<H", body[19:21])[0]
                    unpacked = struct.unpack("<I", body[4:8])[0]
                    name = body[25 + (8 if flags & 0x100 else 0):][:n].split(b"\0")[0].decode("utf-8", "replace").replace("\\", "/")
                    count += 1
                    if len(entries) < MOST:
                        entries.append((name, unpacked))
                if kind == 0x7B or size < 7 or kind == 0x73 and flags & 0x80:
                    break
                f.seek(at + size + extra)
            return entries, count, ""

        def number(data, at):
            value = shift = 0
            while at < len(data):
                b = data[at]
                at += 1
                value |= (b & 127) << shift
                shift += 7
                if not b & 128 or shift > 63:
                    break
            return value, at
        while len(start := f.read(7)) >= 6:
            at = f.tell() - len(start)
            size, i = number(start, 4)
            f.seek(at + i)
            body = f.read(size)
            kind, i = number(body, 0)
            flags, i = number(body, i)
            extra, i = number(body, i) if flags & 1 else (0, i)
            data, i = number(body, i) if flags & 2 else (0, i)
            if kind == 4:
                return entries, count, "the names are protected with a password"
            if kind == 2:
                about, i = number(body, i)
                unpacked, i = number(body, i)
                _, i = number(body, i)
                i += 4 * bool(about & 2) + 4 * bool(about & 4)
                _, i = number(body, i)
                _, i = number(body, i)
                n, i = number(body, i)
                count += 1
                if len(entries) < MOST:
                    entries.append((body[i:i + n].decode("utf-8", "replace") + "/" * (about & 1), None if about & 1 else unpacked))
            if kind == 5 or not size:
                break
            f.seek(data, 1)
    return entries, count, ""


def _seven(ctx):
    """7z keeps its list at the end, usually packed itself."""
    with ctx.path.open("rb") as f:
        start = f.read(32)
        offset, size = struct.unpack("<QQ", start[12:28])
        if size > 60_000_000:
            raise ValueError("its list is too large")
        f.seek(32 + offset)
        data = f.read(size)
        for _ in range(4):
            if data[:1] != b"\x17":
                break
            data = _unpack_list(f, data)
    if data[:1] != b"\x01":
        raise ValueError("it is damaged")
    return _seven_files(data)


class _Reader:
    def __init__(self, data):
        self.data, self.at = data, 0

    def byte(self):
        self.at += 1
        return self.data[self.at - 1]

    def take(self, n):
        if n < 0 or self.at + n > len(self.data):
            raise ValueError("it is damaged")
        self.at += n
        return self.data[self.at - n:self.at]

    def number(self):
        first, mask, value = self.byte(), 0x80, 0
        for i in range(8):
            if not first & mask:
                return value | (first & mask - 1) << 8 * i
            value |= self.byte() << 8 * i
            mask >>= 1
        return value

    def bits(self, n):
        raw = self.take((n + 7) // 8)
        return [bool(raw[i // 8] & 0x80 >> i % 8) for i in range(n)]

    def maybe(self, n):
        return [True] * n if self.byte() else self.bits(n)


def _streams(r):
    """The part that says how things are packed: (place, packed sizes, folders, sizes of files)."""
    place, packed, folders, files = 0, [], [], []
    while (kind := r.byte()) != 0:
        if kind == 6:
            place, n = r.number(), r.number()
            while (k := r.byte()) != 0:
                if k == 9:
                    packed = [r.number() for _ in range(n)]
                elif k == 10:
                    r.take(4 * sum(r.maybe(n)))
        elif kind == 7:
            while (k := r.byte()) != 0:
                if k == 11:
                    n = r.number()
                    if r.byte() or n > 1_000_000:
                        raise ValueError("it is damaged")
                    for _ in range(n):
                        coders, outs, ins = [], 0, 0
                        for _ in range(r.number()):
                            flags = r.byte()
                            name = r.take(flags & 15)
                            i, o = (r.number(), r.number()) if flags & 16 else (1, 1)
                            coders.append((name, r.take(r.number()) if flags & 32 else b""))
                            ins, outs = ins + i, outs + o
                        for _ in range(outs - 1):
                            r.number(), r.number()
                        left = ins - (outs - 1)
                        if left > 1:
                            [r.number() for _ in range(left)]
                        folders.append([coders, outs, []])
                elif k == 12:
                    for folder in folders:
                        folder[2] = [r.number() for _ in range(folder[1])]
                elif k == 10:
                    r.take(4 * sum(r.maybe(len(folders))))
        elif kind == 8:
            counts, sized = [1] * len(folders), False
            while (k := r.byte()) != 0:
                if k == 13:
                    counts = [r.number() for _ in folders]
                elif k == 9:
                    sized = True
                    for folder, n in zip(folders, counts):
                        sizes = [r.number() for _ in range(n - 1)] if n else []
                        files += sizes + ([folder[2][-1] - sum(sizes)] if n else [])
                elif k == 10:
                    break  # only checksums are left, and the names come later on their own
            if not sized:
                files = [folder[2][-1] for folder, n in zip(folders, counts) if n]
            return place, packed, folders, files, counts, k == 10
    return place, packed, folders, files or [f[2][-1] for f in folders if f[2]], [1] * len(folders), False


def _unpack_list(f, data):
    r = _Reader(data)
    r.byte()
    place, packed, folders, *_ = _streams(r)
    coders, _, sizes = folders[0]
    if len(coders) != 1 or sizes[-1] > MAX_UNPACKED:
        raise Unfit("its list of names is protected with a password")
    name, props = coders[0]
    f.seek(32 + place)
    raw = f.read(packed[0])
    if name == b"\0":
        return raw
    if name == b"\x03\x01\x01":
        lc = props[0] % 9
        pb, lp = divmod(props[0] // 9, 5)
        plan = {"id": lzma.FILTER_LZMA1, "dict_size": max(4096, struct.unpack("<I", props[1:5])[0]), "lc": lc, "lp": lp, "pb": pb}
    elif name == b"\x21":
        plan = {"id": lzma.FILTER_LZMA2, "dict_size": min(1 << 30, (2 | props[0] & 1) << props[0] // 2 + 11)}
    else:
        raise Unfit("its list of names is protected with a password")
    return lzma.LZMADecompressor(lzma.FORMAT_RAW, filters=[plan]).decompress(raw, sizes[-1])


def _seven_files(data):
    r = _Reader(data)
    r.byte()
    sizes, names, empty = [], [], []
    while r.at < len(data) and (kind := r.byte()) != 0:
        if kind == 4:
            *_, sizes, counts, cut = _streams(r)
            if cut:  # past the checksums, to the mark where the files start
                n = sum(counts)
                r.take(4 * sum(r.maybe(n)))
                while r.at < len(data) and r.data[r.at] == 0:
                    r.at += 1
        elif kind == 5:
            count = r.number()
            if count > 5_000_000:
                raise ValueError("it is damaged")
            empty = [False] * count
            while (k := r.number()) != 0:
                body = _Reader(r.take(r.number()))
                if k == 17 and not body.byte():
                    names = body.data[1:].decode("utf-16-le", "replace").split("\0")[:count]
                elif k == 14:
                    empty = body.bits(count)
    if not names:
        raise ValueError("it is damaged")
    left = iter(sizes)
    out = [(name, None if gone else next(left, None)) for name, gone in zip(names, empty)]
    return out[:MOST], len(out), ""


def _iso(ctx):
    """Images of CDs and DVDs."""
    entries, count = [], 0
    with ctx.path.open("rb") as f:
        best, wide = None, False
        for i in range(16, 40):
            f.seek(i * 2048)
            block = f.read(2048)
            if block[1:6] != b"CD001" or block[0] == 255:
                break
            if block[0] == 1 and not best:
                best = block
            if block[0] == 2 and block[88:91] in (b"%/@", b"%/C", b"%/E"):  # longer names
                best, wide = block, True
        if not best:
            raise Unfit("it is not a disk image of a known kind")
        waiting, seen = [(best[156:190], "")], set()
        while waiting and count < 100_000:
            entry, folder = waiting.pop()
            at, size = struct.unpack("<I", entry[2:6])[0], struct.unpack("<I", entry[10:14])[0]
            if at in seen or size > 50_000_000:
                continue
            seen.add(at)
            f.seek(at * 2048)
            data, i, deeper = f.read(size), 0, []
            while i < len(data):
                n = data[i]
                if not n:  # entries do not cross from one block to the next
                    i = (i // 2048 + 1) * 2048
                    continue
                item = data[i:i + n]
                i += n
                if n < 34 or item[33:33 + item[32]] in (b"\0", b"\1"):
                    continue
                name = item[33:33 + item[32]].decode("utf-16-be" if wide else "latin-1", "replace").split(";")[0]
                long = b"" if wide else b"".join(m[5:m[2]] for m in _rock(item[33 + item[32] + (item[32] + 1) % 2:]))
                name = long.decode("utf-8", "replace") or name.rstrip(".")
                count += 1
                if item[25] & 2:
                    deeper.append((item, f"{folder}{name}/"))
                    if len(entries) < MOST:
                        entries.append((f"{folder}{name}/", None))
                elif len(entries) < MOST:
                    entries.append((folder + name, struct.unpack("<I", item[10:14])[0]))
            waiting += reversed(deeper)
    return entries, count, ""


def _rock(more):
    """Long names of the Rock Ridge kind."""
    at = 0
    while at + 4 < len(more) and more[at + 2] >= 4:
        if more[at:at + 2] == b"NM":
            yield more[at:at + more[at + 2]]
        at += more[at + 2]


def _ar(ctx):
    """Static libraries, and Debian packages, which hold two tars."""
    entries, count, files = [], 0, {}
    with ctx.path.open("rb") as f:
        f.seek(8)
        long = b""
        while len(head := f.read(60)) == 60:
            name, size = head[:16].rstrip(), int(head[48:58] or 0)
            at = f.tell()
            if name == b"//":
                long = f.read(size)
            elif name not in (b"/", b"/SYM64/", b"__.SYMDEF", b"__.SYMDEF SORTED"):
                if name[:1] == b"/" and name[1:].isdigit():
                    name = long[int(name[1:]):].split(b"/\n")[0]
                elif name[:3] == b"#1/":
                    name = f.read(int(name[3:])).rstrip(b"\0")
                name = name.rstrip(b"/").decode("utf-8", "replace")
                files[name] = (at, size)
                if not name.startswith("__.SYMDEF"):
                    count += 1
                    if len(entries) < MOST:
                        entries.append((name, size))
            f.seek(at + size + size % 2)
    inside = next((n for n in files if n.startswith("data.tar")), None)
    if "debian-binary" in files and inside:
        openers = {"gz": gzip.open, "bz2": bz2.open, "xz": lzma.open, "lzma": lzma.open}
        opener = openers.get(inside.rpartition(".")[2])
        if inside.endswith("zst"):
            try:
                from compression.zstd import open as opener
            except ImportError:
                return entries, count, ", packed in a way that needs Python 3.14"
        part = _Part(ctx.path, *files[inside])
        return _tar(ctx, opener(part, "rb") if opener else part)
    return entries, count, ""


class _Part:
    """Part of a file, as a file."""

    def __init__(self, path, at, size):
        self.file, self.left = path.open("rb"), size
        self.file.seek(at)

    def read(self, n=-1):
        data = self.file.read(self.left if n < 0 else min(n, self.left))
        self.left -= len(data)
        return data

    def close(self):
        self.file.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def _rpm(ctx):
    with ctx.path.open("rb") as f:
        f.seek(96)
        for last in (False, True):
            head = f.read(16)
            if head[:3] != b"\x8e\xad\xe8":
                raise ValueError("it is damaged")
            count, size = struct.unpack(">II", head[8:16])
            if count > 100_000 or size > 100_000_000:
                raise ValueError("it is damaged")
            index, store = f.read(count * 16), f.read(size)
            if not last:
                f.seek((8 - size % 8) % 8, 1)
    tags = {tag: (kind, at, n) for tag, kind, at, n in struct.iter_unpack(">IIII", index)}
    texts = lambda tag: [t.decode("utf-8", "replace") for t in store[tags[tag][1]:].split(b"\0", tags[tag][2])[:tags[tag][2]]] if tag in tags else []
    numbers = lambda tag: struct.unpack(f">{tags[tag][2]}I", store[tags[tag][1]:tags[tag][1] + tags[tag][2] * 4]) if tag in tags else ()
    names, folders, which, sizes = texts(1117), texts(1118), numbers(1116), numbers(1028)
    out = [(folders[w] + n, s) for n, w, s in itertools.zip_longest(names, which, sizes, fillvalue=0) if isinstance(n, str) and w < len(folders)]
    title = " ".join(texts(1000)[:1] + texts(1001)[:1])
    return out[:MOST], len(out), f", {title}" if title else ""


def _cab(ctx):
    with ctx.path.open("rb") as f:
        head = f.read(36)
        at, count = struct.unpack("<I", head[16:20])[0], struct.unpack("<H", head[28:30])[0]
        f.seek(at)
        data, i, entries = f.read(min(count * 300, 20_000_000)), 0, []
        for _ in range(min(count, MOST)):
            end = data.index(b"\0", i + 16)
            entries.append((data[i + 16:end].decode("utf-8", "replace").replace("\\", "/"), struct.unpack("<I", data[i:i + 4])[0]))
            i = end + 1
    return entries, count, ""


def _cpio(ctx):
    entries, count = [], 0
    with ctx.path.open("rb") as f:
        while len(head := f.read(110)) == 110 and head[:5] == b"07070":
            size, n = int(head[54:62], 16), int(head[94:102], 16)
            name = f.read(n).rstrip(b"\0").decode("utf-8", "replace")
            if name == "TRAILER!!!":
                break
            count += 1
            if len(entries) < MOST:
                entries.append((name, size))
            f.seek((4 - (110 + n) % 4) % 4 + size + (4 - size % 4) % 4, 1)
    return entries, count, ""


READERS = ((b"PK\3\4", _zip), (b"PK\5\6", _zip), (b"\x1f\x8b", _packed), (b"BZh", _packed), (b"\xfd7zXZ", _packed), (b"\x5d\0\0", _packed), (b"\x28\xb5\x2f\xfd", _zstd),
           (b"Rar!\x1a\x07", _rar), (b"7z\xbc\xaf\x27\x1c", _seven), (b"!<arch>\n", _ar), (b"\xed\xab\xee\xdb", _rpm), (b"MSCF", _cab), (b"070701", _cpio), (b"070702", _cpio))
