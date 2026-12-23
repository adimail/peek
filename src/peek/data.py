"""Databases, arrays and other files full of numbers."""
import ast
import html
import json
import math
import plistlib
import re
import struct
import time
import zipfile
from urllib.parse import quote

from .media import Preview, Unfit, human, json_tree
from .stream import FileStream, Stream

ROWS = 100
CELL = 300  # characters of one value


def _cell(value):
    if value is None:
        return '<td class="empty">null</td>'
    if isinstance(value, bytes):
        return f'<td class="empty">{human(len(value))} of data</td>'
    text = f"{value:.10g}" if isinstance(value, float) else str(value)
    return f"<td>{html.escape(text[:CELL])}{'…' if len(text) > CELL else ''}</td>"


def grid(names, rows, more=""):
    """A table with a head, inside its own frame."""
    head = "".join(f"<th>{html.escape(str(n))}</th>" for n in names)
    body = "".join(f"<tr>{''.join(map(_cell, r))}</tr>" for r in rows)
    return f'<div class="tablewrap"><button data-copy="table" title="Copy table"></button><div class="scroll"><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div></div>{more}'


def _article(body, stream=None):
    return Preview(f'<article class="markdown-body data">{body}</article>', "doc", stream)


# ---- SQLite ----

def render_sqlite(ctx):
    import sqlite3

    with ctx.path.open("rb") as f:
        if f.read(16) != b"SQLite format 3\0":
            raise Unfit("it is not a SQLite database")
    # Read only, and "immutable" so that nothing is created next to the file and no lock is taken.
    address = "file:" + quote(str(ctx.path), errors="surrogateescape") + "?mode=ro&immutable=1"
    waiting = ctx.path.with_name(ctx.path.name + "-wal")
    fresh = waiting.exists() and waiting.stat().st_size > 0

    def tables():
        base = sqlite3.connect(address, uri=True, timeout=1, check_same_thread=False)  # Stream asks one at a time
        try:
            base.text_factory = lambda b: b.decode("utf-8", "replace")
            for safer in ("trusted_schema=OFF", "query_only=ON", "cell_size_check=ON", "mmap_size=0"):
                base.execute(f"PRAGMA {safer}")
            limit = [0.0]
            base.set_progress_handler(lambda: time.monotonic() > limit[0], 20_000)  # a view can go on forever
            limit[0] = time.monotonic() + 3
            found = base.execute("SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name").fetchall()
            yield len(found)
            for name, kind, sql in found:
                quoted = '"' + name.replace('"', '""') + '"'
                try:
                    limit[0] = time.monotonic() + 1.5
                    cursor = base.execute(f"SELECT * FROM {quoted} LIMIT {ROWS}")
                    names, rows = [c[0] for c in cursor.description], cursor.fetchall()
                    count = len(rows)
                    if count == ROWS:
                        try:
                            limit[0] = time.monotonic() + 0.5
                            count = base.execute(f"SELECT count(*) FROM {quoted}").fetchone()[0]
                        except sqlite3.Error:
                            count = None
                    total = f"{count:,} row{'s' * (count != 1)}" if count is not None else f"more than {ROWS} rows"
                    more = f"<p>Showing the first {ROWS} rows.</p>" if count is None or count > ROWS else ""
                    body = grid(names, rows, more)
                except sqlite3.Error as e:
                    total, body = kind, f'<p class="problem">{html.escape(str(e))}</p>'
                made = f"<details><summary>How it is made</summary><pre>{html.escape(sql)}</pre></details>" if sql else ""
                yield f'<section class="chunk set"><details open><summary><b>{html.escape(name)}</b> <small>{total}</small></summary>{body}{made}</details></section>'
        finally:
            base.close()
    parts = tables()
    try:
        count = next(parts)
    except sqlite3.Error as e:
        raise ValueError(str(e)) from None
    stream = Stream(parts)
    note = '<p class="empty">Another program has this open. Its newest changes may be missing here.</p>' if fresh else ""
    return _article(f'<p class="empty">{count:,} table{"s" * (count != 1)}, {human(ctx.path.stat().st_size)}</p>{note}<div id="stream">{stream.get(0) or ""}</div>', stream)


# ---- Lines of JSON, property lists, torrents ----

def render_jsonl(ctx):
    """Each line on its own, so files of any size open at once."""
    from .media import _json_node

    def read(at):
        out = []
        with ctx.path.open("rb") as f:
            f.seek(at)
            size = 0
            while len(out) < 50 and size < 200_000:
                line = f.readline(2_000_000)
                if not line:
                    break
                size += len(line)
                if not line.strip():
                    continue
                try:
                    out.append(_json_node(json.loads(line), None, 1, [2000]))
                except ValueError:
                    out.append(f"<div>{html.escape(line[:2000].decode('utf-8', 'replace'))}</div>")
            place = f.tell()
        return (f'<div class="part" style="--n:{len(out)}">{"".join(out)}</div>', place) if out else (None, None)
    stream = FileStream(read, 0)
    return Preview(f'<div class="json lines"><div id="stream">{stream.get(0) or ""}</div></div>', "doc", stream)


def _simple(value, depth=0):
    if isinstance(value, dict) and depth < 40:
        return {str(k): _simple(v, depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple)) and depth < 40:
        return [_simple(v, depth + 1) for v in value]
    if isinstance(value, bytes):
        return f"{human(len(value))} of data"
    return value if value is None or isinstance(value, (str, int, float, bool)) else str(value)


def render_plist(ctx):
    data = ctx.path.read_bytes()
    at = data.find(b"<?xml") if ctx.ext == "mobileprovision" else 0  # a signed letter around the list
    return json_tree(_simple(plistlib.loads(data[at:data.find(b"</plist>") + 8] if at > 0 else data)))


def _bencode(data, at, depth=0):
    if depth > 40:
        raise ValueError("it is damaged")
    c = data[at:at + 1]
    if c == b"i":
        end = data.index(b"e", at)
        return int(data[at + 1:end]), end + 1
    if c in (b"l", b"d"):
        out, at = [], at + 1
        while data[at:at + 1] != b"e":
            value, at = _bencode(data, at, depth + 1)
            out.append(value)
        if c == b"d":
            name = lambda k: k.decode("utf-8", "replace") if isinstance(k, bytes) else str(k)
            return {name(k): v for k, v in zip(out[::2], out[1::2])}, at + 1
        return out, at + 1
    end = data.index(b":", at)
    size = int(data[at:end])
    return data[end + 1:end + 1 + size], end + 1 + size


def render_torrent(ctx):
    def readable(v):
        if isinstance(v, dict):
            return {k: f"{len(x) // 20:,} pieces" if k == "pieces" and isinstance(x, bytes) else readable(x) for k, x in v.items()}
        if isinstance(v, list):
            return [readable(x) for x in v]
        if isinstance(v, bytes):
            try:
                return v.decode("utf-8")
            except UnicodeDecodeError:
                return v
        return v
    return json_tree(_simple(readable(_bencode(ctx.path.read_bytes(), 0)[0])))


# ---- NumPy ----

CODES = {"f2": "e", "f4": "f", "f8": "d", "i1": "b", "i2": "h", "i4": "i", "i8": "q", "u1": "B", "u2": "H", "u4": "I", "u8": "Q", "b1": "?"}


def _array(f):
    """(type, whether columns come first, shape) from the start of a .npy file."""
    head = f.read(10)
    if head[:6] != b"\x93NUMPY":
        raise Unfit("it is not a NumPy file")
    long = head[6] > 1
    n = struct.unpack("<I", head[8:10] + f.read(2))[0] if long else struct.unpack("<H", head[8:10])[0]
    if n > 1_000_000:
        raise ValueError("it is damaged")
    info = ast.literal_eval(f.read(n).decode("latin-1").strip())  # only plain values, never code
    return info["descr"], info["fortran_order"], tuple(info["shape"])


def _look(f, size, name=""):
    kind, turned, shape = _array(f)
    total = math.prod(shape)
    title = f"<h3>{html.escape(name)}</h3>" if name else ""
    facts = f'<p><b>{" × ".join(f"{n:,}" for n in shape) or "One value"}</b> <span class="empty">{html.escape(str(kind))}, {human(size)}</span></p>'
    match = re.fullmatch(r"([<>|=])([fiub]\d)", kind) if isinstance(kind, str) else None
    if not match or match[2] not in CODES or not total:
        return title + facts + ('<p class="empty">Values of this type are not shown.</p>' if total else "")
    order, code = ">" if match[1] == ">" else "<", CODES[match[2]]
    wide = struct.calcsize(code)
    if len(shape) == 2 and turned:  # columns come first in the file
        height, width = min(shape[0], ROWS), min(shape[1], 30)
        rows = [[] for _ in range(height)]
        for x in range(width):
            column = f.read(shape[0] * wide)
            for y, v in enumerate(struct.unpack(f"{order}{height}{code}", column[:height * wide])):
                rows[y].append(v)
    else:
        across = shape[-1] if len(shape) > 1 else 1
        width, rows = min(across, 30), []
        for _ in range(min(total // across, ROWS)):
            line = f.read(across * wide) if across * wide < 50_000_000 else b""
            if len(line) < width * wide:
                break
            rows.append(struct.unpack(f"{order}{width}{code}", line[:width * wide]))
    across = shape[-1] if len(shape) > 1 else 1
    names = [""] + [str(i) for i in range(width)]
    cut = f"<p>Showing the first {len(rows):,} rows{f' and {width} columns' if across > width else ''}.</p>" if total > len(rows) * width else ""
    return title + facts + grid(names, [(i, *r) for i, r in enumerate(rows)], cut)


def render_npy(ctx):
    with ctx.path.open("rb") as f:
        return _article(_look(f, ctx.path.stat().st_size))


def render_npz(ctx):
    with zipfile.ZipFile(ctx.path) as z:
        parts = []
        for info in z.infolist()[:60]:
            with z.open(info) as f:
                try:
                    parts.append(_look(f, info.file_size, info.filename[:-4] if info.filename.endswith(".npy") else info.filename))
                except (Unfit, ValueError, KeyError, SyntaxError):
                    parts.append(f"<h3>{html.escape(info.filename)}</h3><p>{human(info.file_size)}</p>")
    return _article("".join(parts))


# ---- Weights of neural networks: what is inside, without loading any of it ----

def _tensors(ctx, about, tensors):
    """tensors: [(name, type, shape, bytes)]"""
    count = sum(math.prod(shape) for _, _, shape, _ in tensors)
    size = f"{count / 1e9:.2f} billion" if count >= 1e9 else f"{count / 1e6:.1f} million" if count >= 1e6 else f"{count:,}"
    facts = grid(("", ""), [(k, v) for k, v in about.items()]) if about else ""
    names = ("Name", "Type", "Shape", "Size")
    rows = [(n, t, " × ".join(map(str, s)), human(b) if b else "") for n, t, s, b in tensors]
    stream = Stream(f'<div class="part" style="--n:{len(b) * 2}">{grid(names, b)}</div>' for i in range(0, max(len(rows), 1), 200) for b in [rows[i:i + 200]])
    return _article(f'<p class="empty">{size} parameters in {len(tensors):,} tensors, {human(ctx.path.stat().st_size)}</p>{facts}<div id="stream">{stream.get(0)}</div>', stream)


def render_safetensors(ctx):
    with ctx.path.open("rb") as f:
        size = struct.unpack("<Q", f.read(8))[0]
        if size > 100_000_000:
            raise Unfit("it is not a safetensors file")
        head = json.loads(f.read(size))
    about = head.pop("__metadata__", {})
    return _tensors(ctx, {k: str(v)[:CELL] for k, v in about.items()}, [
        (n, t["dtype"], t["shape"], t["data_offsets"][1] - t["data_offsets"][0]) for n, t in head.items()])


GGML = {0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 6: "Q5_0", 7: "Q5_1", 8: "Q8_0", 10: "Q2_K", 11: "Q3_K_S", 12: "Q3_K_M", 13: "Q3_K_L", 14: "Q4_K",
        15: "Q5_K", 16: "Q6_K", 17: "Q8_K", 24: "I8", 25: "I16", 26: "I32", 27: "I64", 28: "F64", 30: "BF16"}


def render_gguf(ctx):
    with ctx.path.open("rb") as f:
        def number(code):
            return struct.unpack("<" + code, f.read(struct.calcsize(code)))[0]

        def text():
            n = number("Q")
            if n > 50_000_000:
                raise ValueError("it is damaged")
            return f.read(n).decode("utf-8", "replace")

        def value(kind):
            if kind == 8:
                return text()
            if kind == 9:
                inner, n = number("I"), number("Q")
                first = [value(inner) for _ in range(min(n, 5))]
                for _ in range(n - len(first)):
                    if inner in PLAIN:
                        f.seek((n - len(first)) * struct.calcsize(PLAIN[inner]), 1)
                        break
                    value(inner)
                return f"[{', '.join(map(str, first))}{', …' if n > 5 else ''}] ({n:,})"
            return number(PLAIN[kind])
        PLAIN = {0: "B", 1: "b", 2: "H", 3: "h", 4: "I", 5: "i", 6: "f", 7: "?", 10: "Q", 11: "q", 12: "d"}
        if f.read(4) != b"GGUF":
            raise Unfit("it is not a GGUF file")
        version, count, pairs = number("I"), number("Q"), number("Q")
        if count > 1_000_000 or pairs > 1_000_000:
            raise ValueError("it is damaged")
        about = {"GGUF version": version}
        for _ in range(pairs):
            name = text()
            about[name] = value(number("I"))
        tensors = []
        for _ in range(count):
            name, sides = text(), number("I")
            shape = [number("Q") for _ in range(min(sides, 8))]
            kind, _ = number("I"), number("Q")
            tensors.append((name, GGML.get(kind, f"type {kind}"), shape, 0))
    return _tensors(ctx, {k: str(v)[:CELL] for k, v in about.items()}, tensors)


# ---- Read in the browser, which fetches only the rows on screen ----

def render_table(ctx):
    return Preview(f'<div class="stage rows" id="rows" data-src="{ctx.url}" data-ext="{ctx.ext}" data-name="{ctx.name}" data-size="{ctx.path.stat().st_size}">'
                   f'<div class="loader"><i></i><span>Reading</span></div></div>', "full", scripts=("table.js",))


def render_code_of_diagram(ctx):
    """Mermaid diagrams."""
    from .render import code_block
    return Preview(f'<article class="markdown-body">{code_block(ctx.path.read_text("utf-8", "replace"), "mermaid")}</article>')
