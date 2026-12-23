"""Viewers for files that are not text: media, 3D, documents, archives.

Each renderer takes a Ctx and returns an HTML fragment.
"""
import base64
import bz2
import gzip
import html
import itertools
import json
import lzma
import tarfile
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Optional
from urllib.parse import quote

MAX_DOC = 20_000_000  # documents and data files bigger than this get the plain file card
MAX_UNPACKED = 300_000_000  # small files can unpack to enormous ones, by accident or on purpose
MAX_CELLS = 40_000  # in one spreadsheet preview
JSON_PART = 100  # neighbours that the browser lays out, or skips, together


@dataclass
class Preview:
    body: str
    kind: str = "doc"  # doc, code, sheet, dir, binary or full (fills the window)
    stream: Optional[object] = None  # the rest of the body, for large files; see stream.py
    style: str = ""  # CSS of our own that this page needs


@dataclass
class Ctx:
    path: Path
    data_url: str  # lets this one page fetch() files from the file's folder

    @property
    def src(self):
        """For <img>, <video> and friends, relative to the page."""
        return quote(self.path.name, errors="surrogateescape") + "?raw=1"

    @property
    def name(self):
        return html.escape(self.path.name)


def human(size):
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024


ICONS = {
    "play": "M8 5v14l11-7z", "pause": "M7 5h4v14H7zM13 5h4v14h-4z",
    "volume": "M4 9v6h4l5 5V4L8 9zM16 8a5 5 0 010 8z", "mute": "M4 9v6h4l5 5V4L8 9zM15 9l6 6m0-6l-6 6",
    "loop": "M7 7h10v3l4-4-4-4v3H5v6h2zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2z",
    "pip": "M3 5h18v14H3zM12 12h7v5h-7z", "full": "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
}


def icon(name):
    return f'<svg class="i-{name}" viewBox="0 0 24 24"><path d="{ICONS[name]}"/></svg>'


def button(action, title, *icons):
    return (f'<button data-act="{action}" title="{title}" aria-label="{title}">'
            f'{"".join(icon(i) for i in icons)}</button>')


def _player(ctx, tag):
    speeds = "".join(f'<option value="{s}"{" selected" if s == 1 else ""}>{s}×</option>'
                     for s in (0.5, 0.75, 1, 1.25, 1.5, 2))
    extra = button("pip", "Picture in picture (i)", "pip") + button("full", "Full screen (f)", "full")
    art = f'<div class="disc"></div><p>{ctx.name}</p>' if tag == "audio" else ""
    return (
        f'<div class="player {tag}" tabindex="0">{art}'
        f'<{tag} src="{ctx.src}" preload="metadata" playsinline></{tag}>'
        f'<p class="nope" hidden>Your browser cannot play this format.</p>'
        f'<div class="bar"><input class="seek" type="range" min="0" max="1000" value="0" aria-label="Seek">'
        f'<div class="row">{button("play", "Play or pause (space)", "play", "pause")}'
        f'<span class="time">0:00 / 0:00</span><span class="gap"></span>'
        f'{button("mute", "Mute (m)", "volume", "mute")}'
        f'<input class="volume" type="range" min="0" max="1" step="0.05" value="1" aria-label="Volume">'
        f'<select class="speed" aria-label="Speed">{speeds}</select>'
        f'{button("loop", "Loop (l)", "loop")}{extra if tag == "video" else ""}</div></div></div>')


def render_video(ctx):
    return _player(ctx, "video")


def render_audio(ctx):
    return _player(ctx, "audio")


def render_image(ctx):
    return (f'<div class="stage image"><img src="{ctx.src}" alt="{ctx.name}" draggable="false">'
            f'<div class="loader"><i></i><span>Loading image</span></div>'
            f'<div class="tools"><button data-zoom="out">−</button><output></output>'
            f'<button data-zoom="in">+</button><button data-zoom="fit">Fit</button>'
            f'<button data-zoom="one">1:1</button></div></div>')


def render_model(ctx):
    ext = ctx.path.suffix.lower().lstrip(".")
    return (f'<div class="stage" id="stage3d" data-ext="{ext}" data-name="{ctx.name}" '
            f'data-src="{ctx.data_url}{quote(ctx.path.name, errors="surrogateescape")}">'
            f'<div class="tools"><button id="wire">Wireframe</button><button id="grid">Grid</button>'
            f'<button id="spin">Rotate</button><button id="reset">Reset view</button></div>'
            f'<div class="loader" id="load3d"><i></i><span>Loading model</span></div>'
            f'<div class="status" id="info3d"></div></div>')


def render_font(ctx):
    url = ctx.data_url + quote(ctx.path.name, errors="surrogateescape")
    sizes = "".join(f'<p style="font-size:{s}px">The quick brown fox jumps over the lazy dog</p>'
                    for s in (14, 20, 32, 48))
    face = f'@font-face{{font-family:peekfont;src:url("{url}")}}.specimen{{font-family:peekfont,monospace}}'
    return Preview(
            f'<div class="specimen"><p class="big">Aa Bb Cc</p><p>ABCDEFGHIJKLMNOPQRSTUVWXYZ<br>'
            f'abcdefghijklmnopqrstuvwxyz<br>0123456789 !@#$%&amp;*()[]{{}}</p>{sizes}</div>', style=face)


def _table(rows):
    return '<div class="tablewrap"><div class="scroll"><table>' + "".join(
        "<tr>" + "".join(f"<td>{html.escape('' if c is None else str(c))}</td>" for c in row) + "</tr>"
        for row in rows) + "</table></div></div>"


def _article(body):
    return f'<article class="markdown-body">{body}</article>'


class _Limited:
    """Reads an unpacked stream, but not without end."""

    def __init__(self, file):
        self.file, self.left = file, MAX_UNPACKED

    def read(self, size=-1):
        if self.left <= 0:
            raise EOFError("stopped here, this archive unpacks to a lot of data")
        data = self.file.read(min(size, 1 << 20) if size >= 0 else 1 << 20)
        self.left -= len(data)
        return data


def render_archive(ctx):
    """List what is inside; nothing is extracted."""
    entries, note = [], ""
    if zipfile.is_zipfile(ctx.path):
        with zipfile.ZipFile(ctx.path) as z:
            total = len(z.infolist())
            entries = [(i.filename, human(i.file_size)) for i in z.infolist()[:2000]]
    else:
        # Getting from one name to the next means unpacking all that is between.
        openers = {b"\x1f\x8b": gzip.open, b"BZ": bz2.open, b"\xfd7": lzma.open}
        with ctx.path.open("rb") as f:
            opener = openers.get(f.read(2), open)
        with opener(ctx.path, "rb") as f, tarfile.open(fileobj=_Limited(f), mode="r|") as t:
            try:
                for m in itertools.islice(t, 2000):
                    entries.append((m.name, human(m.size)))
            except (EOFError, tarfile.TarError) as e:
                note = f", {html.escape(str(e))}"
        total = len(entries)
    more = f", showing the first {len(entries):,}" if total > len(entries) else ""
    return _article(f"<h2>{ctx.name}</h2><p>{total:,} entries{more}{note}</p>{_table(entries)}")


def _check_unpacked(path):
    """Word and Excel files are zips. Refuses one that would fill the memory."""
    with zipfile.ZipFile(path) as z:
        if sum(i.file_size for i in z.infolist()) > MAX_UNPACKED:
            raise ValueError("it unpacks to too much data")


def render_docx(ctx):
    import mammoth

    _check_unpacked(ctx.path)
    with ctx.path.open("rb") as f:
        return _article(mammoth.convert_to_html(f).value)


def render_xlsx(ctx):
    import openpyxl

    _check_unpacked(ctx.path)
    book = openpyxl.load_workbook(ctx.path, read_only=True, data_only=True)
    try:
        parts, left = [], MAX_CELLS
        for i, sheet in enumerate(book.worksheets[:20]):
            rows, cut = [], ""
            for row in sheet.iter_rows(values_only=True, max_col=100):
                if len(rows) >= 1000 or left <= 0:
                    cut = f"<p>Showing the first {len(rows):,} rows.</p>"
                    break
                rows.append(row)
                left -= len(row)
            parts.append(f'<details{" open" if i == 0 else ""}><summary><b>{html.escape(sheet.title)}'
                         f"</b></summary>{_table(rows)}{cut}</details>")
        return _article("".join(parts))
    finally:
        book.close()


def _batches(items):
    items = iter(items)
    while batch := list(itertools.islice(items, JSON_PART)):
        yield batch


def _part(kids):
    return f'<div class="part" style="--n:{len(kids)}">{"".join(kids)}</div>'


def _json_open(value, label, inside, is_open):
    mark = "{…}" if isinstance(value, dict) else "[…]"
    return (f'<details{" open" if is_open else ""}><summary>{label}{mark} '
            f"<i>{len(value)}</i></summary>{inside}</details>")


def _json_node(value, key, depth, budget):
    label = "" if key is None else f"<b>{html.escape(str(key))}</b>: "
    budget[0] -= 1
    if isinstance(value, (dict, list)) and value and depth < 40:
        items = value.items() if isinstance(value, dict) else enumerate(value)
        kids = []
        for k, v in items:
            if budget[0] <= 0:
                kids.append("<div>… cut off</div>")
                break
            kids.append(_json_node(v, k, depth + 1, budget))
        inside = "".join(kids if len(kids) <= JSON_PART else map(_part, _batches(kids)))
        return _json_open(value, label, inside, depth < 2)
    text = json.dumps(value, ensure_ascii=False) if depth < 40 else "…"
    return f'<div>{label}<span class="{type(value).__name__}">{html.escape(text)}</span></div>'


def render_json(ctx):
    from .stream import Stream

    data = json.loads(ctx.path.read_text("utf-8-sig"))
    if not isinstance(data, (dict, list)) or len(data) <= JSON_PART:
        return f'<div class="json">{_json_node(data, None, 0, [20000])}</div>'
    # A long list arrives as you scroll, like the lines of a long file.
    items = data.items() if isinstance(data, dict) else enumerate(data)
    stream = Stream(_part([_json_node(v, k, 1, budget) for k, v in batch])
                    for batch in _batches(items) for budget in [[20000]])
    body = _json_open(data, "", f'<div id="stream">{stream.get(0)}</div>', True)
    return Preview(f'<div class="json">{body}</div>', "doc", stream)


def render_notebook(ctx):
    from .render import MD, code_block

    notebook = json.loads(ctx.path.read_text("utf-8"))
    language = notebook.get("metadata", {}).get("language_info", {}).get("name", "python")
    join = lambda v: "".join(v) if isinstance(v, list) else str(v)
    parts = []
    for cell in notebook.get("cells", []):
        source = join(cell.get("source", ""))
        if cell.get("cell_type") == "markdown":
            parts.append(MD.render(source))
            continue
        parts.append(code_block(source, language))
        for out in cell.get("outputs", []):
            data = out.get("data", {})
            image = next((t for t in ("image/png", "image/jpeg") if t in data), None)
            if image:
                raw = base64.b64decode(join(data[image]))
                parts.append(f'<img src="data:{image};base64,{base64.b64encode(raw).decode()}">')
            elif "text/html" in data:
                parts.append(join(data["text/html"]))  # scripts are blocked by the page policy
            else:
                text = join(out.get("text") or data.get("text/plain") or out.get("traceback", ""))
                parts.append(f'<pre class="output">{html.escape(text)}</pre>')
    return _article("".join(parts))


def render_binary(ctx):
    """Anything else: basic facts and the first bytes."""
    with ctx.path.open("rb") as f:
        head = f.read(512)
    lines = []
    for i in range(0, len(head), 16):
        row = head[i:i + 16]
        text = "".join(chr(b) if 32 <= b < 127 else "·" for b in row)
        lines.append(f"{i:04x}  {row.hex(' '):<47}  {text}")
    return _article(f"<h2>{ctx.name}</h2><p>{human(ctx.path.stat().st_size)} · no preview for this "
                    f"type. First bytes:</p><pre>{html.escape(chr(10).join(lines))}</pre>")


def _for(renderer, *extensions):
    return {"." + e: renderer for e in extensions}


RENDERERS = {
    **_for(render_video, "mp4", "webm", "mov", "m4v", "ogv", "mkv", "avi"),
    **_for(render_audio, "mp3", "wav", "ogg", "m4a", "flac", "aac", "opus"),
    **_for(render_image, "png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"),
    **_for(render_model, "stl", "obj", "glb", "gltf", "ply", "3mf"),
    **_for(render_font, "ttf", "otf", "woff", "woff2"),
    **_for(render_archive, "zip", "jar", "whl", "tar", "tgz", "gz", "bz2", "xz"),
    **_for(render_docx, "docx"),
    **_for(render_xlsx, "xlsx", "xlsm"),
    **_for(render_json, "json"),
    **_for(render_notebook, "ipynb"),
}
# Renderers whose page fills the window instead of reading like a document.
FULL = {render_video, render_audio, render_image, render_model}
# Renderers that parse the whole file in memory.
SIZE_LIMITED = {render_docx, render_xlsx, render_json, render_notebook}
