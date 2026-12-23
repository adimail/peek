"""Viewers for files that are not text: media, 3D, documents, archives.

Each renderer takes a Ctx and returns an HTML fragment.
"""
import base64
import html
import itertools
import json
import re
import zipfile
from dataclasses import dataclass
from importlib import import_module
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
    scripts: tuple = ()  # more of our own scripts, see frontend/src/page


class Unfit(Exception):
    """This renderer is not for this file after all."""


@dataclass
class Ctx:
    path: Path
    data_url: str  # lets this one page fetch() files from the file's folder

    @property
    def src(self):
        """For <img>, <video> and friends, relative to the page."""
        return quote(self.path.name, errors="surrogateescape") + "?raw=1"

    @property
    def url(self):
        return self.data_url + quote(self.path.name, errors="surrogateescape")

    @property
    def name(self):
        return html.escape(self.path.name)

    @property
    def ext(self):
        return self.path.suffix.lower().lstrip(".")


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
    return Preview(
        f'<div class="player {tag}" tabindex="0">{art}'
        f'<{tag} src="{ctx.src}" preload="metadata" playsinline></{tag}>'
        f'<p class="nope" hidden>Your browser can\'t play this format. Download it to open it in another app.</p>'
        f'<div class="bar"><input class="seek" type="range" min="0" max="1000" value="0" aria-label="Seek">'
        f'<div class="row">{button("play", "Play or pause (space)", "play", "pause")}'
        f'<span class="time">0:00 / 0:00</span><span class="gap"></span>'
        f'{button("mute", "Mute (m)", "volume", "mute")}'
        f'<input class="volume" type="range" min="0" max="1" step="0.05" value="1" aria-label="Volume">'
        f'<select class="speed" aria-label="Speed">{speeds}</select>'
        f'{button("loop", "Loop (l)", "loop")}{extra if tag == "video" else ""}</div></div></div>', "full",
        scripts=("viewers.js",))


def render_video(ctx):
    return _player(ctx, "video")


def render_audio(ctx):
    return _player(ctx, "audio")


def render_image(ctx):
    return _picture(ctx, ("viewers.js",))


def render_picture(ctx):
    """One that most browsers need help with."""
    return _picture(ctx, ("viewers.js", "picture.js"), f' data-src="{ctx.url}" data-ext="{ctx.ext}" data-name="{ctx.name}"')


def _picture(ctx, scripts, data=""):
    return Preview(
            f'<div class="stage image"{data}><img src="{ctx.src}" alt="{ctx.name}" draggable="false">'
            f'<div class="loader"><i></i><span>Loading image</span></div>'
            f'<div class="tools"><button data-zoom="out">−</button><output></output>'
            f'<button data-zoom="in">+</button><button data-zoom="fit">Fit</button>'
            f'<button data-zoom="one">1:1</button></div></div>', "full", scripts=scripts)


def render_model(ctx):
    return Preview(
            f'<div class="stage" id="stage3d" data-ext="{ctx.ext}" data-name="{ctx.name}" '
            f'data-src="{ctx.url}">'
            f'<div class="tools"><button id="wire">Wireframe</button><button id="grid">Grid</button>'
            f'<button id="spin">Rotate</button><button id="reset">Reset view</button></div>'
            f'<div class="loader" id="load3d"><i></i><span>Loading model</span></div>'
            f'<div class="status" id="info3d"></div></div>', "full", scripts=("viewer3d.js",))


def render_drawing(ctx):
    """Flat drawings and maps."""
    return Preview(
            f'<div class="stage" id="sheet" data-ext="{ctx.ext}" data-name="{ctx.name}" data-src="{ctx.url}"><canvas id="flat"></canvas>'
            f'<div class="tools"><button data-act="out" aria-label="Zoom out">−</button><output></output>'
            f'<button data-act="in" aria-label="Zoom in">+</button><button data-act="fit">Fit</button></div>'
            f'<div class="loader"><i></i><span>Loading drawing</span></div><div class="status"></div></div>', "full", scripts=("drawing.js",))


def _numbers(ctx, pattern):
    """These endings are used for other things too."""
    with ctx.path.open("rb") as f:
        if not re.search(pattern, f.read(20_000)):
            raise Unfit
    return render_model(ctx)


def render_points(ctx):
    return _numbers(ctx, rb"(?m)^\s*([A-Z][a-z]?\d*\s+)?-?[\d.]+(e[-+]?\d+)?[\s,;]+-?[\d.]+(e[-+]?\d+)?[\s,;]+-?[\d.]+")


def render_toolpath(ctx):
    return _numbers(ctx, rb"(?mi)^\s*(N\d+\s*)?(G0?[0-3]|G2[01]|G9[0-2])\b")


def render_font(ctx):
    url = ctx.url
    sizes = "".join(f'<p style="font-size:{s}px">The quick brown fox jumps over the lazy dog</p>'
                    for s in (14, 20, 32, 48))
    face = f'@font-face{{font-family:peekfont;src:url("{url}")}}.specimen{{font-family:peekfont,monospace}}'
    return Preview(
            f'<div class="specimen"><p class="big">Aa Bb Cc</p><p>ABCDEFGHIJKLMNOPQRSTUVWXYZ<br>'
            f'abcdefghijklmnopqrstuvwxyz<br>0123456789 !@#$%&amp;*()[]{{}}</p>{sizes}</div>', style=face)


def table(rows):
    return '<div class="tablewrap"><div class="scroll"><table>' + "".join(
        "<tr>" + "".join(f"<td>{html.escape('' if c is None else str(c))}</td>" for c in row) + "</tr>"
        for row in rows) + "</table></div></div>"


def article(body, **more):
    return Preview(f'<article class="markdown-body">{body}</article>', **more)


class Limited:
    """Reads an unpacked stream, but not without end."""

    def __init__(self, file):
        self.file, self.left = file, MAX_UNPACKED

    def read(self, size=-1):
        if self.left <= 0:
            raise EOFError("stopped here, this archive unpacks to a lot of data")
        data = self.file.read(min(size, 1 << 20) if size >= 0 else 1 << 20)
        self.left -= len(data)
        return data


def _check_unpacked(path):
    """Word and Excel files are zips. Refuses one that would fill the memory."""
    with zipfile.ZipFile(path) as z:
        if sum(i.file_size for i in z.infolist()) > MAX_UNPACKED:
            raise ValueError("it unpacks to too much data")


def render_docx(ctx):
    import mammoth

    _check_unpacked(ctx.path)
    with ctx.path.open("rb") as f:
        body = mammoth.convert_to_html(f, style_map="p[style-name='Title'] => h1:fresh\np[style-name='Subtitle'] => h3:fresh").value
    return article(body.replace("<table>", '<div class="tablewrap"><div class="scroll"><table>').replace("</table>", "</table></div></div>"))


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
                         f"</b></summary>{table(rows)}{cut}</details>")
        return article("".join(parts))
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
    return json_tree(json.loads(ctx.path.read_text("utf-8-sig")))


def json_tree(data):
    """Anything made of dicts and lists, to fold open."""
    from .stream import Stream

    if not isinstance(data, (dict, list)) or len(data) <= JSON_PART:
        return Preview(f'<div class="json">{_json_node(data, None, 0, [20000])}</div>')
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
    return article("".join(parts))


def render_binary(ctx, problem=""):
    """Anything else: what it seems to be, and its bytes."""
    from .stream import FileStream

    def read(at):
        with ctx.path.open("rb") as f:
            f.seek(at)
            data = f.read(HEX_ROWS * 16)
        if not data:
            return None, None
        rows = []
        for i in range(0, len(data), 16):
            row = data[i:i + 16]
            text = row.decode("latin-1").translate(PRINTABLE)
            rows.append(f"<i><b>{at + i:08x}</b>  {row.hex(' '):<47}  {html.escape(text, quote=False)}\n</i>")
        return f'<div class="chunk" style="--n:{len(rows)}">{"".join(rows)}</div>', at + len(data)

    stream = FileStream(read, 0)
    with ctx.path.open("rb") as f:
        what = describe(f.read(4096))
    note = f'<p class="problem">Couldn\'t preview this file: {html.escape(problem)}</p>' if problem else ""
    return Preview(f"<header><h2>{ctx.name}</h2><p>{human(ctx.path.stat().st_size)}{f' · {what}' if what else ''}</p>"
                   f'{note}</header><pre><div id="stream">{stream.get(0) or ""}</div></pre>', "hex", stream)


HEX_ROWS = 128
PRINTABLE = {i: "·" for i in (*range(32), *range(127, 161), 173)}


@dataclass(frozen=True)
class Kind:
    """How to show a type of file: a function here, or "module.function" elsewhere,
    which is loaded the first time it is needed."""
    make: object
    most: float = MAX_DOC  # bytes; for renderers that read the whole file into memory

    def __call__(self, ctx):
        if ctx.path.stat().st_size > self.most:
            raise Unfit(f"it is larger than {human(self.most)}")
        make = self.make
        if isinstance(make, str):
            module, name = make.split(".")
            make = getattr(import_module(f".{module}", __package__), name)
        return make(ctx)


ANY = float("inf")
KINDS = {f".{ext}": Kind(make, most) for make, most, extensions in (
    (render_video, ANY, "mp4 webm mov m4v ogv mkv avi"),
    (render_audio, ANY, "mp3 wav ogg m4a flac aac opus"),
    (render_image, ANY, "png jpg jpeg jfif gif webp svg avif bmp ico apng"),
    (render_picture, ANY, "heic heif hif heics tif tiff btf psd psb jxl jp2 j2k jpf jpx j2c jpc tga icb vda vst dds hdr exr "
                          "ppm pgm pbm pnm pam pfm pcx qoi icns xbm dcm dicom"),
    ("pictures.render_raw", ANY, "cr2 cr3 crw nef nrw arw sr2 srf dng orf rw2 raf pef srw rwl iiq 3fr fff erf kdc dcr mrw x3f mos"),
    ("pictures.render_inside", ANY, "sketch xd fig kra ora procreate afdesign afphoto afpub af blend blend1 f3d f3z sldprt sldasm slddrw ipt iam idw "
                                    "dwg dwt skp 3dm rvt rfa indd cdr c4d max ma prt catpart x3g bgcode"),
    ("pictures.render_comic", ANY, "cbz"),
    ("slides.render_pptx", 1e9, "pptx pptm ppsx potx"),
    ("office.render_ppt", 3e8, "ppt pps pot"),
    ("office.render_doc", 1e8, "doc dot"),
    ("office.render_xls", 1e8, "xls xlt"),
    ("office.render_rtf", 1e8, "rtf"),
    ("office.render_odt", 1e8, "odt ott odm"),
    ("office.render_ods", 1e8, "ods ots"),
    ("office.render_odp", 1e9, "odp otp odg otg"),
    ("mail.render_eml", 1e8, "eml emlx"),
    ("mail.render_mbox", ANY, "mbox"),
    ("mail.render_msg", 1e8, "msg"),
    ("mail.render_ics", 1e8, "ics ical ifb"),
    ("mail.render_vcf", 1e8, "vcf vcard"),
    ("books.render_epub", 1e9, "epub"),
    ("books.render_fb2", 1e8, "fb2"),
    ("books.render_mobi", 3e8, "mobi prc azw azw3"),
    (render_model, ANY, "stl obj glb gltf ply 3mf step stp p21 iges igs brep brp fcstd ifc fbx dae 3ds amf wrl vrml lwo kmz "
                        "usd usda usdc usdz vox drc vtk vtp pcd off splat las laz bvh ent mol sdf cif mmcif gcode gco"),
    ("books.render_pdb", ANY, "pdb"),
    (render_points, ANY, "xyz pts asc"),
    (render_toolpath, ANY, "g nc cnc ngc tap"),
    (render_font, ANY, "ttf otf woff woff2"),
    (render_drawing, ANY, "dxf geojson topojson gpx kml shp"),
    ("listing.render_archive", ANY, "zip jar whl tar tgz tbz tbz2 txz gz bz2 xz zst 7z rar iso deb udeb rpm cab a ar cpio lzma war ear aar apk apks xapk ipa crx xpi vsix nupkg "
                                    "egg appx msix aab conda sublime-package mcaddon mcpack mrpack love oxt zipx"),
    ("data.render_sqlite", ANY, "sqlite sqlite3 db db3 s3db sl3 gpkg mbtiles"),
    ("data.render_jsonl", ANY, "jsonl ndjson"),
    ("data.render_plist", MAX_DOC, "plist mobileconfig mobileprovision webloc"),
    ("data.render_torrent", MAX_DOC, "torrent"),
    ("data.render_npy", ANY, "npy"),
    ("data.render_npz", ANY, "npz"),
    ("data.render_safetensors", ANY, "safetensors"),
    ("data.render_gguf", ANY, "gguf"),
    ("data.render_table", ANY, "parquet pq arrow feather arrows ipc h5 hdf5 he5 hdf nc nc4 cdf mat"),
    ("data.render_code_of_diagram", MAX_DOC, "mmd mermaid"),
    (render_docx, MAX_DOC, "docx"),
    (render_xlsx, MAX_DOC, "xlsx xlsm"),
    (render_json, MAX_DOC, "json har webmanifest avsc jsonld"),
    (render_notebook, MAX_DOC, "ipynb"),
) for ext in extensions.split()}

# How files start, for those whose name does not say what they are.
MAGIC = (
    (0, b"\x89PNG", "png"), (0, b"\xff\xd8\xff", "jpg"), (0, b"GIF8", "gif"), (8, b"WEBP", "webp"), (0, b"BM", "bmp"),
    (4, b"ftypavif", "avif"), (4, b"ftypqt", "mov"), (4, b"ftypM4A", "m4a"),
    (0, b"\x1aE\xdf\xa3", "mkv"), (0, b"ID3", "mp3"), (0, b"fLaC", "flac"), (0, b"OggS", "ogg"), (8, b"WAVE", "wav"), (8, b"AVI ", "avi"),
    (4, b"ftypheic", "heic"), (4, b"ftypheix", "heic"), (4, b"ftypmif1", "heic"), (0, b"II*\0", "tif"), (0, b"MM\0*", "tif"),
    (0, b"8BPS", "psd"), (0, b"\0\0\0\x0cJXL ", "jxl"), (0, b"\xff\x0a", "jxl"), (0, b"\0\0\0\x0cjP  ", "jp2"), (0, b"DDS ", "dds"),
    (0, b"v/1\1", "exr"), (0, b"#?RADIANCE", "hdr"), (0, b"qoif", "qoi"), (0, b"icns", "icns"), (128, b"DICM", "dcm"), (4, b"ftyp", "mp4"),
    (0, b"glTF", "glb"), (0, b"ISO-10303-21", "step"), (0, b"Kaydara FBX", "fbx"),
    (0, b"\0\1\0\0", "ttf"), (0, b"OTTO", "otf"), (0, b"wOFF", "woff"), (0, b"wOF2", "woff2"),
    (0, b"SQLite format 3\0", "sqlite"), (0, b"PAR1", "parquet"), (0, b"ARROW1", "arrow"), (0, b"\x89HDF", "h5"), (0, b"\x93NUMPY", "npy"), (0, b"GGUF", "gguf"),
    (0, b"{\\rtf", "rtf"), (0, b"BEGIN:VCALENDAR", "ics"), (0, b"BEGIN:VCARD", "vcf"), (0, b"bplist00", "plist"), (60, b"BOOKMOBI", "mobi"),
    (0, b"PK\3\4", "zip"), (0, b"\x1f\x8b", "gz"), (0, b"BZh", "bz2"), (0, b"\xfd7zXZ", "xz"), (257, b"ustar", "tar"), (0, b"\x28\xb5\x2f\xfd", "zst"),
    (0, b"7z\xbc\xaf\x27\x1c", "7z"), (0, b"Rar!\x1a\x07", "rar"), (0, b"!<arch>\n", "ar"), (0, b"\xed\xab\xee\xdb", "rpm"), (0, b"MSCF", "cab"),
)
# For files without a preview of their own, at least a name.
OTHERS = ((b"\x7fELF", "Linux program or library"), (b"MZ", "Windows program or library"), (b"\xcf\xfa\xed\xfe", "macOS program or library"),
          (b"\xca\xfe\xba\xbe", "macOS program for several processors, or a Java class"), (b"\0asm", "WebAssembly"),
          (b"\x4c\0\0\0\1\x14\2\0", "Windows shortcut"), (b"!<arch>", "static library or package"))


def describe(head):
    return next((name for magic, name in OTHERS if head.startswith(magic)), "")


def is_pdf(path):
    with path.open("rb") as f:
        return f.read(5) == b"%PDF-"


def kinds(path):
    """The renderers to try, best first: what the name says, then what the content says."""
    ext = path.suffix.lower()
    if ext in KINDS:
        yield KINDS[ext]
    with path.open("rb") as f:
        head = f.read(300)
    found = next((e for at, magic, e in MAGIC if head[at:at + len(magic)] == magic), None)
    if found and KINDS[f".{found}"] is not KINDS.get(ext):
        yield KINDS[f".{found}"]
