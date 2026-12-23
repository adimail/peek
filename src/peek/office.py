"""Documents of older Office versions, OpenDocument and RTF."""
import base64
import datetime
import html
import re
import struct

from .markup import Package, esc, number, safe_link
from .media import MAX_CELLS, Preview, Unfit, article, table
from .pictures import kind_of, link
from .stream import Stream

FREE = 0xFFFFFFFA


class Compound:
    """The small file system inside .doc, .xls, .ppt and .msg files."""

    def __init__(self, path):
        self.data = data = path.read_bytes()
        if data[:8] != b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" or len(data) < 1024:
            raise Unfit("it is not an Office file")
        shift, small_shift = struct.unpack("<HH", data[30:34])
        if shift not in (9, 12) or small_shift != 6:
            raise ValueError("it is damaged")
        self.size = 1 << shift
        first_dir, self.cutoff, first_small, _, first_more, more = (struct.unpack("<I", data[i:i + 4])[0] for i in (48, 56, 60, 64, 68, 72))
        tables = [n for n in struct.unpack("<109I", data[76:512]) if n < FREE]
        for _ in range(more):
            if first_more >= FREE:
                break
            block = self._sector(first_more)
            entries = struct.unpack(f"<{self.size // 4}I", block)
            tables += [n for n in entries[:-1] if n < FREE]
            first_more = entries[-1]
        self.next = []
        for n in tables:
            block = self._sector(n)
            self.next += struct.unpack(f"<{self.size // 4}I", block)
        small = self._chain(first_small)
        self.next_small = struct.unpack(f"<{len(small) // 4}I", small) if small else ()
        listing, self.streams, self.entries = self._chain(first_dir), {}, []
        for i in range(0, len(listing) - 127, 128):
            entry = listing[i:i + 128]
            n = struct.unpack("<H", entry[64:66])[0]
            name = entry[:max(0, min(n, 64) - 2)].decode("utf-16-le", "replace")
            left, right, child = struct.unpack("<III", entry[68:80])
            start, size = struct.unpack("<II", entry[116:124])
            self.entries.append((name, entry[66], left, right, child, start, size))
        if not self.entries:
            raise ValueError("it is damaged")
        self.small = self._chain(self.entries[0][5])
        self._walk(self.entries[0][4], "")

    def _sector(self, n):
        block = self.data[(n + 1) * self.size:(n + 2) * self.size]
        return block.ljust(self.size, b"\xff")

    def _chain(self, n):
        out, seen = [], set()
        while n < len(self.next) and n not in seen:
            seen.add(n)
            out.append(self._sector(n))
            n = self.next[n]
        return b"".join(out)

    def _walk(self, top, folder):
        waiting, seen = [(top, folder)], set()
        while waiting:
            i, folder = waiting.pop()
            if i >= len(self.entries) or i in seen:
                continue
            seen.add(i)
            name, kind, left, right, child, start, size = self.entries[i]
            waiting += [(left, folder), (right, folder)]
            if kind == 1:
                waiting.append((child, folder + name + "/"))
            elif kind == 2:
                self.streams[folder + name] = (start, size)

    def read(self, name):
        if name not in self.streams:
            return b""
        start, size = self.streams[name]
        if size >= self.cutoff:
            return self._chain(start)[:size]
        out, seen, n = [], set(), start
        while n < len(self.next_small) and n not in seen:
            seen.add(n)
            out.append(self.small[n * 64:n * 64 + 64])
            n = self.next_small[n]
        return b"".join(out)[:size]


def _streamed(parts, every=60):
    """Paragraphs as an article that arrives in parts."""
    stream = Stream(f'<div class="part" style="--n:{len(parts[i:i + every]) * 2}">{"".join(parts[i:i + every])}</div>' for i in range(0, len(parts), every))
    return Preview(f'<article class="markdown-body book"><div id="stream">{stream.get(0) or ""}</div></article>', "doc", stream)


def render_doc(ctx):
    """The text of an old Word file, with its tables and headings."""
    with ctx.path.open("rb") as f:
        head = f.read(8)
    if head[:5] == b"{\\rtf":
        return render_rtf(ctx)
    if head[:4] == b"PK\3\4":
        from .media import render_docx
        return render_docx(ctx)
    file = Compound(ctx.path)
    main = file.read("WordDocument")
    if len(main) < 0x1AA or main[:2] != b"\xec\xa5":
        raise Unfit("it is not a Word file of a known version")
    flags = struct.unpack("<H", main[10:12])[0]
    if flags & 0x100:
        raise Unfit("it is protected with a password")
    pieces = file.read("1Table" if flags & 0x200 else "0Table")
    at, size = struct.unpack("<II", main[0x1A2:0x1AA])
    clx, i = pieces[at:at + size], 0
    while i < len(clx) and clx[i] == 1:
        i += 3 + struct.unpack("<H", clx[i + 1:i + 3])[0]
    if i >= len(clx) or clx[i] != 2:
        raise ValueError("it is damaged")
    n = struct.unpack("<I", clx[i + 1:i + 5])[0]
    plan = clx[i + 5:i + 5 + n]
    count = (n - 4) // 12
    ends = struct.unpack(f"<{count + 1}I", plan[:(count + 1) * 4])
    body = struct.unpack("<I", main[0x4C:0x50])[0]  # characters in the text itself; notes and headers follow
    out, places = [], []  # places: (first character, where it lies in the file, bytes per character)
    for k in range(count):
        place = struct.unpack("<I", plan[(count + 1) * 4 + k * 8 + 2:(count + 1) * 4 + k * 8 + 6])[0]
        length = ends[k + 1] - ends[k]
        start = (place & 0x3FFFFFFF) // 2 if place & 0x40000000 else place
        places.append((ends[k], length, start, 1 if place & 0x40000000 else 2))
        out.append(main[start:start + length].decode("cp1252", "replace") if place & 0x40000000 else main[start:start + length * 2].decode("utf-16-le", "replace"))
    text = "".join(out)[:body]
    levels, row_ends = _paragraphs(main, pieces, places)
    parts, row, rows, at = [], [], [], 0
    for match in re.finditer(r"([^\r\x07\x0c]*)([\r\x07\x0c]|$)", text):
        current, mark = match.groups()
        if mark == "\x07":
            if at in row_ends:
                rows.append(row)
                row = []
            else:
                row.append(_plain(current).replace("<br>", "\n"))
        elif row:  # a cell with several paragraphs
            row.append(current)
        else:
            if rows and current.strip():
                parts.append(table(rows))
                rows = []
            clean = _plain(current)
            if clean.strip():
                tag = f"h{min(levels[at] + 1, 6)}" if at in levels else "p"
                parts.append(f"<{tag}>{clean}</{tag}>")
        at = match.end()
    if rows:
        parts.append(table(rows))
    if not parts:
        raise Unfit("it holds no text")
    return _streamed(parts)


def _plain(text):
    """Without the instructions of fields such as links and page numbers, which stand between marks."""
    text = re.sub(r"\x13[^\x14\x15]*\x14?", "", text)
    text = text.replace("\x15", "").replace("\x0b", "\n").replace("\x1e", "-").replace("\x1f", "")
    return html.escape(re.sub(r"[\x00-\x08\x0e-\x1f]", "", text), quote=False).replace("\n", "<br>")


def _paragraphs(main, tables, places):
    """{first character: level} of headings, and the first characters of what only ends a table row."""
    found, ends = {}, set()
    try:
        at, size = struct.unpack("<II", main[0x102:0x10A])
        plan = tables[at:at + size]
        count = (size - 4) // 8
        pages = struct.unpack(f"<{count}I", plan[(count + 1) * 4:(count + 1) * 4 + count * 4])
        for page in pages:
            block = main[(page & 0x3FFFFF) * 512:(page & 0x3FFFFF) * 512 + 512]
            n = block[511]
            starts = struct.unpack(f"<{n + 1}I", block[:(n + 1) * 4])
            for k in range(n):
                offset = block[(n + 1) * 4 + k * 13] * 2
                if not offset:
                    continue
                begin = offset + 1 if block[offset] else offset + 2
                size = block[offset] * 2 - 1 if block[offset] else block[offset + 1] * 2
                style, ends_row = struct.unpack("<H", block[begin:begin + 2])[0], b"\x17\x24\x01" in block[begin + 2:begin + size]
                if 1 <= style <= 9 or ends_row:
                    for first, length, place, wide in places:
                        if place <= starts[k] < place + length * wide:
                            character = first + (starts[k] - place) // wide
                            if ends_row:
                                ends.add(character)
                            else:
                                found[character] = style
                            break
    except (struct.error, IndexError):
        pass  # then it is all plain paragraphs
    return found, ends


def render_ppt(ctx):
    """The words and pictures of an old PowerPoint file, slide by slide."""
    with ctx.path.open("rb") as f:
        if f.read(4) == b"PK\3\4":
            from .slides import render_pptx
            return render_pptx(ctx)
    file = Compound(ctx.path)
    data = file.read("PowerPoint Document")
    if not data:
        raise Unfit("it is not a presentation")
    slides, order = [], []

    def walk(at, end, inside, depth=0):
        while at + 8 <= end and depth < 40:
            head, kind, size = struct.unpack("<HHI", data[at:at + 8])
            body, stop = at + 8, min(at + 8 + size, end)
            if kind == 4080 and head >> 4 == 0:  # the outline, which has the slides in order
                walk(body, stop, "outline", depth + 1)
            elif kind == 1011 and inside == "outline":
                slides.append([])
            elif kind == 1006:
                order.append([])
                walk(body, stop, "slide", depth + 1)
            elif kind in (4000, 4008) and inside:
                text = data[body:stop].decode("utf-16-le" if kind == 4000 else "cp1252", "replace").strip()
                where = slides if inside == "outline" else order
                if text and where:
                    where[-1].append(text)
            elif head & 15 == 15 and kind not in (1008, 1016):
                walk(body, stop, inside, depth + 1)
            at = body + size
    walk(0, len(data), "")
    if len(order) == len(slides):
        slides = [a + [t for t in b if t not in a] for a, b in zip(slides, order)]
    else:
        slides = slides if any(slides) else order
    if not any(slides):
        raise Unfit("it holds no text")
    parts = []
    for i, texts in enumerate(slides, 1):
        lines = [re.sub(r"[\x00-\x08\x0e-\x1f]", "", t).replace("\x0b", "\r").split("\r") for t in texts]
        inside = "".join(f"<h2>{esc(' '.join(t))}</h2>" if j == 0 else "<ul>" + "".join(f"<li>{esc(x)}</li>" for x in t if x.strip()) + "</ul>" for j, t in enumerate(lines))
        parts.append(f'<section class="card"><small>{i}</small>{inside}</section>')
    pictures, at, images = file.read("Pictures"), 0, []
    while at + 8 <= len(pictures) and len(images) < 60:
        _, _, size = struct.unpack("<HHI", pictures[at:at + 8])
        blob = pictures[at + 8:at + 8 + size]
        for skip in (17, 33):
            if kind_of(blob[skip:]) in ("image/png", "image/jpeg") and len(blob) < 5_000_000:
                images.append(f'<img src="data:{kind_of(blob[skip:])};base64,{base64.b64encode(blob[skip:]).decode()}" loading="lazy" alt="">')
                break
        at += 8 + size
    if images:
        parts.append(f"<h2>Pictures</h2>{''.join(images)}")
    return _streamed(parts, 12)


def render_xls(ctx):
    with ctx.path.open("rb") as f:
        head = f.read(512).lstrip()
    if head[:4] == b"PK\3\4":
        from .media import render_xlsx
        return render_xlsx(ctx)
    if head[:1] == b"<" or b"\t" in head and b"\0" not in head:  # many programs save web pages or text under this name
        text = ctx.path.read_text("utf-8", "replace")
        if head[:1] == b"<":
            from .markup import clean
            return article("".join(body for body, _ in clean(text)).replace("<table", '<div class="scroll"><table').replace("</table>", "</table></div>"))
        raise Unfit("it is plain text")
    import xlrd

    book = xlrd.open_workbook(str(ctx.path), on_demand=True, formatting_info=False, logfile=open_nothing())
    try:
        parts, left = [], MAX_CELLS
        for i in range(min(book.nsheets, 20)):
            sheet, rows = book.sheet_by_index(i), []
            for y in range(min(sheet.nrows, 1000)):
                if left <= 0:
                    break
                cells = [_cell(book, c) for c in sheet.row(y)[:100]]
                rows.append(cells)
                left -= len(cells)
            parts.append((sheet.name, rows, sheet.nrows > len(rows)))
            book.unload_sheet(i)
        return sheets(parts)
    finally:
        book.release_resources()


def open_nothing():
    import io
    return io.StringIO()


def _cell(book, cell):
    import xlrd
    if cell.ctype == xlrd.XL_CELL_DATE:
        try:
            when = xlrd.xldate_as_datetime(cell.value, book.datemode)
            return when.date() if when.time() == datetime.time(0) else when
        except (ValueError, OverflowError):
            return cell.value
    if cell.ctype == xlrd.XL_CELL_BOOLEAN:
        return bool(cell.value)
    if cell.ctype == xlrd.XL_CELL_ERROR:
        return xlrd.error_text_from_code.get(cell.value, "#ERROR")
    return int(cell.value) if isinstance(cell.value, float) and cell.value.is_integer() and abs(cell.value) < 1e15 else cell.value


def sheets(parts):
    """[(name, rows, whether there is more)] as sheets to fold open."""
    return article("".join(
        f'<details{" open" if i == 0 else ""}><summary><b>{html.escape(name)}</b></summary>{table(rows)}'
        f'{f"<p>Showing the first {len(rows):,} rows.</p>" if more else ""}</details>' for i, (name, rows, more) in enumerate(parts)))


# ---- OpenDocument ----

def _styles(*roots):
    """{name: CSS} of what matters on screen, following styles to the ones they build on."""
    raw = {}
    for root in roots:
        for style in root.iter("style") if root is not None else ():
            css, props = "", style.find("text-properties")
            for key, name, test in (("font-weight", "font-weight", "bold"), ("font-style", "font-style", "italic"), ("color", "color", r"#[0-9a-fA-F]{6}"),
                                    ("background-color", "background-color", r"#[0-9a-fA-F]{6}"), ("font-size", "font-size", r"[\d.]+pt")):
                value = props.get(key, "") if props is not None else ""
                css += f"{name}:{value};" if re.fullmatch(test, value) else ""
            for key, line in (("text-underline-style", "underline"), ("text-line-through-style", "line-through")):
                if props is not None and props.get(key, "none") != "none":
                    css += f"text-decoration:{line};"
            if props is not None and "super" in props.get("text-position", ""):
                css += "vertical-align:super;font-size:.75em;"
            para = style.find("paragraph-properties")
            align = para.get("text-align", "") if para is not None else ""
            css += f"text-align:{ {'end': 'right', 'center': 'center', 'justify': 'justify'}[align]};" if align in ("end", "center", "justify") else ""
            graphic = style.find("graphic-properties")
            shape = ""
            if graphic is not None:
                fill = graphic.get("fill-color", "")
                shape = f"background:{fill};" if graphic.get("fill") == "solid" and re.fullmatch(r"#[0-9a-fA-F]{6}", fill) else ""
            raw[style.get("name")] = (css, shape, style.get("parent-style-name"))

    def full(name, which, depth=0):
        if name not in raw or depth > 8:
            return ""
        return full(raw[name][2], which, depth + 1) + raw[name][which]
    return lambda name, which=0: full(name, which)


class _Text:
    def __init__(self, ctx, package, sized=False):
        self.ctx, self.package, self.sized = ctx, package, sized
        self.styles = _styles(package.xml("styles.xml"), package.xml("content.xml"))

    def css(self, name):
        css = self.styles(name)
        if self.sized:  # points become shares of the slide
            return re.sub(r"font-size:([\d.]+)pt", lambda m: f"font-size:{float(m[1]) * self.sized:.3f}cqw", css)
        return re.sub(r"font-size:[\d.]+pt;|background-color:#ffffff;|(?<![-\w])color:#000000;", "", css)

    def inner(self, el, depth=0):
        out = [esc(el.text)]
        for kid in el:
            out += [self.convert(kid, depth + 1), esc(kid.tail)]
        return "".join(out)

    def convert(self, el, depth=0):
        if depth > 80:
            return ""
        tag = el.tag
        css = self.css(el.get("style-name"))
        style = f' style="{css}"' if css else ""
        if tag == "p":
            return f"<p{style}>{self.inner(el, depth)}</p>"
        if tag == "h":
            level = min(int(number(el.get("outline-level"), 1)), 6)
            return f"<h{level}>{self.inner(el, depth)}</h{level}>"
        if tag == "span":
            return f"<span{style}>{self.inner(el, depth)}</span>"
        if tag == "a":
            return f'<a href="{safe_link(el.get("href"))}">{self.inner(el, depth)}</a>' if safe_link(el.get("href")) else self.inner(el, depth)
        if tag == "list":
            return "<ul>" + "".join(f"<li>{self.inner(item, depth)}</li>" for item in el if item.tag in ("list-item", "list-header")) + "</ul>"
        if tag == "table":
            return f'<div class="scroll"><table>{"".join(self.row(r, depth) for r in el.iter("table-row"))}</table></div>'
        if tag == "s":
            return "&nbsp;" * min(int(number(el.get("c"), 1)), 200)
        if tag == "tab":
            return "&emsp;"
        if tag == "line-break":
            return "<br>"
        if tag == "image":
            name = (el.get("href") or "").lstrip("./")
            return f'<img src="{link(self.ctx, name)}" loading="lazy" alt="">' if name in self.package.names else ""
        if tag == "note":
            body = el.find("note-body")
            return f'<sup title="{html.escape("".join(body.itertext()).strip())}">{esc(el.findtext("note-citation"))}</sup>' if body is not None else ""
        if tag in ("annotation", "tracked-changes", "sequence-decls", "forms", "object", "object-ole"):
            return ""
        return self.inner(el, depth)

    def row(self, row, depth):
        cells = []
        for cell in row:
            if cell.tag == "table-cell":
                span = "".join(f' {k}="{int(number(cell.get(a), 1))}"' for k, a in (("colspan", "number-columns-spanned"), ("rowspan", "number-rows-spanned")) if cell.get(a))
                cells.append(f"<td{span}>{self.inner(cell, depth)}</td>" * min(int(number(cell.get("number-columns-repeated"), 1)), 60))
        return f"<tr>{''.join(cells)}</tr>"


def _open(ctx, kind):
    package = Package(ctx.path)
    if "encryption-data" in (package.read("META-INF/manifest.xml").decode("utf-8", "replace") if "META-INF/manifest.xml" in package.names else ""):
        raise Unfit("it is protected with a password")
    content = package.xml("content.xml")
    body = content.find(f"body/{kind}") if content is not None else None
    if body is None:
        raise Unfit("it holds nothing to show")
    return package, body


def render_odt(ctx):
    package, body = _open(ctx, "text")
    with package:
        text = _Text(ctx, package)
        return _streamed([text.convert(el) for el in body])


def render_ods(ctx):
    package, body = _open(ctx, "spreadsheet")
    with package:
        parts, left = [], MAX_CELLS
        for sheet in body.findall("table")[:20]:
            rows, more, blank = [], False, 0
            for row in sheet.iter("table-row"):
                cells = []
                for cell in row:
                    if cell.tag not in ("table-cell", "covered-table-cell"):
                        continue
                    value = "\n".join("".join(p.itertext()) for p in cell.findall("p"))
                    times = int(number(cell.get("number-columns-repeated"), 1))
                    cells += [value] * (min(times, 100 - len(cells)) if value or times < 30 else 0)
                while cells and not cells[-1]:
                    cells.pop()
                times = int(number(row.get("number-rows-repeated"), 1))
                if not cells:
                    blank += times
                    continue
                if len(rows) + blank >= 1000 or left <= 0:
                    more = True
                    break
                rows += [[]] * min(blank, 20)
                blank = 0
                for _ in range(min(times, 1000 - len(rows))):
                    rows.append(cells)
                    left -= len(cells)
            parts.append((sheet.get("name", ""), rows, more))
        return sheets(parts)


UNITS = {"cm": 28.3465, "mm": 2.83465, "in": 72, "pt": 1, "px": 0.75, "pc": 12}


def _points(text):
    match = re.fullmatch(r"(-?[\d.]+)(\w+)", text or "")
    return float(match[1]) * UNITS.get(match[2], 1) if match else 0


def render_odp(ctx):
    package, body = _open(ctx, "drawing" if ctx.ext in ("odg", "otg", "fodg") else "presentation")
    page = next(package.xml("styles.xml").iter("page-layout-properties"), None) if package.xml("styles.xml") is not None else None
    width = _points(page.get("page-width")) if page is not None else 0
    height = _points(page.get("page-height")) if page is not None else 0
    width, height = width or 720, height or 405
    text = _Text(ctx, package, 100 / width)
    share = lambda v: f"{v / width * 100:.3f}cqw"

    def shapes(parent):
        for el in parent:
            if el.tag == "g":
                yield from shapes(el)
                continue
            if el.tag not in ("frame", "custom-shape", "rect", "ellipse", "circle", "line"):
                continue
            x, y, w, h = (_points(el.get(k)) for k in ("x", "y", "width", "height"))
            if el.tag == "line":
                x1, y1, x2, y2 = (_points(el.get(k)) for k in ("x1", "y1", "x2", "y2"))
                yield (f'<svg class="back" viewBox="0 0 {width:.0f} {height:.0f}"><path d="M{x1:.1f} {y1:.1f}L{x2:.1f} {y2:.1f}" stroke="currentColor"/></svg>')
                continue
            fill = text.styles(el.get("style-name"), 1) + ("border-radius:50%;" if el.tag in ("ellipse", "circle") else "")
            image = el.find("image")
            box = el.find("text-box")
            inside = text.convert(image) if image is not None else f'<div class="text">{text.inner(box if box is not None else el)}</div>'
            yield (f'<div class="shape{" pic" if image is not None else ""}" style="left:{share(x)};top:{share(y)};width:{share(w)};height:{share(h)};'
                   f'{fill}{text.css(el.get("text-style-name"))}">{inside}</div>')

    def slides():
        try:
            for i, el in enumerate(body.findall("page"), 1):
                yield (f'<div class="chunk sheetlet"><div class="leaf"><section class="slide" style="background:#fff;color:#111;font-size:{share(18)}">'
                       f'{"".join(shapes(el))}</section><small>{i}</small></div></div>')
        finally:
            package.zip.close()
    stream = Stream(slides())
    return Preview(f'<div style="--ratio:{width / height:.4f}"><div id="stream">{stream.get(0) or ""}</div></div>', "slides", stream)


# ---- RTF ----

RTF = re.compile(rb"\\([a-z]{1,32})(-?\d{1,10})? ?|\\'([0-9a-fA-F]{2})|\\([^a-z])|([{}])|[\r\n]+|([^\\{}\r\n]+)", re.I)
SKIPPED = frozenset("fonttbl stylesheet info header footer headerl headerr headerf footerl footerr footerf pntext listtable listoverridetable rsidtbl generator themedata "
                    "colorschememapping latentstyles datastore xmlnstbl filetbl revtbl bkmkstart bkmkend objdata fldinst nonshppict listtext wgrffmtfilter mmathPr object".split())
SIGNS = {"tab": "&emsp;", "emdash": "—", "endash": "–", "lquote": "‘", "rquote": "’", "ldblquote": "“", "rdblquote": "”", "bullet": "•", "emspace": "&emsp;", "enspace": "&ensp;", "line": "<br>"}


def render_rtf(ctx):
    data = ctx.path.read_bytes()
    if not data.lstrip().startswith(b"{\\rtf"):
        raise Unfit("it is not an RTF file")
    found = re.search(rb"\\ansicpg(\d+)", data[:2000])
    coding = f"cp{found[1].decode()}" if found else "cp1252"
    try:
        b"".decode(coding)
    except LookupError:
        coding = "cp1252"
    colors = [""]
    table_ = re.search(rb"\{\\colortbl([^}]*)\}", data)
    if table_:
        colors = [""] if table_[1].lstrip().startswith(b";") else []
        for entry in table_[1].split(b";"):
            rgb = [int(v) for v in re.findall(rb"\\(?:red|green|blue)(\d+)", entry)]
            if len(rgb) == 3:
                colors.append("#%02x%02x%02x" % tuple(min(v, 255) for v in rgb) if any(rgb) else "")
    plain = {"b": 0, "i": 0, "ul": 0, "strike": 0, "fs": 24, "cf": 0, "up": 0}
    state, stack, out, line, cells, rows = {**plain, "skip": False, "uc": 1}, [], [], [], [], []
    align, in_table, eat, picture, bytes_ = "", False, 0, None, bytearray()

    def flush():
        nonlocal bytes_
        if bytes_:
            write(html.escape(bytes_.decode(coding, "replace"), quote=False))
            bytes_ = bytearray()

    def write(text):
        css = ("font-weight:700;" if state["b"] else "") + ("font-style:italic;" if state["i"] else "")
        css += "text-decoration:underline;" if state["ul"] else "text-decoration:line-through;" if state["strike"] else ""
        css += f"font-size:{min(max(state['fs'] / 24, .6), 3):.2f}em;" if abs(state["fs"] - 24) > 4 else ""
        css += f"color:{colors[state['cf']]};" if 0 < state["cf"] < len(colors) and colors[state["cf"]] else ""
        css += "vertical-align:super;font-size:.75em;" if state["up"] > 0 else "vertical-align:sub;font-size:.75em;" if state["up"] < 0 else ""
        line.append(f'<span style="{css}">{text}</span>' if css else text)

    def paragraph():
        flush()
        if rows and not in_table:
            out.append(f'<div class="scroll"><table>{"".join(rows)}</table></div>')
            rows.clear()
        text = "".join(line)
        line.clear()
        if text.strip():
            out.append(f'<p style="{align}">{text}</p>' if align else f"<p>{text}</p>")
    for m in RTF.finditer(data):
        word, value, code, sign, brace, text = m.groups()
        if picture is not None and text and not state["skip"]:
            picture[1].append(text)
            continue
        if brace == b"{":
            flush()
            stack.append((dict(state), picture))
        elif brace == b"}":
            flush()
            if picture and stack and stack[-1][1] is None:
                raw = b"".join(b"".join(picture[1]).split())
                try:
                    blob = bytes.fromhex(raw.decode("ascii"))
                except ValueError:
                    blob = b""
                if kind_of(blob) and len(blob) < 8_000_000:
                    line.append(f'<img src="data:{kind_of(blob)};base64,{base64.b64encode(blob).decode()}" alt="">')
            if stack:
                state, picture = stack.pop()
        elif state["skip"]:
            continue
        elif sign:
            if sign == b"*":
                nextword = re.match(rb"\s*\\([a-z]+)", data[m.end():m.end() + 40])
                state["skip"] = not (nextword and nextword[1] in (b"shppict", b"fldrslt"))
            elif sign in b"\\{}":
                bytes_ += sign
            elif sign == b"~":
                bytes_ += b" "
            elif sign in b"\r\n":
                paragraph()
        elif code:
            if eat:
                eat -= 1
            else:
                bytes_.append(int(code, 16))
        elif text:
            if eat:
                text, eat = text[eat:], max(0, eat - len(text))
            bytes_ += text
        elif word:
            word, n = word.decode(), int(value) if value else None
            if word in SKIPPED or word == "colortbl":
                state["skip"] = True
            elif word == "pict":
                flush()
                picture = ("", [])
            elif picture is not None:
                continue
            elif word == "par" or word == "sect" or word == "page":
                line.append("<br>") if in_table else paragraph()
                flush()
            elif word == "u" and n is not None:
                flush()
                write(html.escape(chr(n % 65536)) if not 0xD800 <= n % 65536 < 0xE000 else "")
                eat = state["uc"]
            elif word == "uc":
                state["uc"] = n or 0
            elif word == "bin" and n:
                state["skip"] = True
            elif word == "trowd":
                flush()
                in_table = True
            elif word == "cell":
                flush()
                cells.append(f"<td>{''.join(line)}</td>")
                line.clear()
            elif word == "row":
                rows.append(f"<tr>{''.join(cells)}</tr>")
                cells.clear()
                in_table = False
            elif word == "pard":
                flush()
                align = ""
            elif word in ("qc", "qr", "qj"):
                align = {"qc": "text-align:center", "qr": "text-align:right", "qj": "text-align:justify"}[word]
            elif word in SIGNS:
                flush()
                line.append(SIGNS[word])
            elif word == "plain":
                flush()
                state.update(plain)
            elif word in ("b", "i", "ul", "strike"):
                flush()
                state[word] = 1 if n is None else n
            elif word == "ulnone":
                flush()
                state["ul"] = 0
            elif word in ("fs", "cf"):
                flush()
                state[word] = n or 0
            elif word in ("super", "sub", "nosupersub"):
                flush()
                state["up"] = {"super": 1, "sub": -1}.get(word, 0)
    in_table = False
    paragraph()
    return _streamed(out)
