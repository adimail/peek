"""E-books: EPUB, FictionBook and Kindle's older formats."""
import base64
import html
import posixpath
import re
import struct
from urllib.parse import unquote

from .markup import Package, clean, esc, parse, safe_link
from .media import Preview, Unfit
from .pictures import kind_of, link
from .stream import Stream


def _book(parts, contents, title=""):
    """Chapters that arrive as you read. contents: [(level, anchor, name)]"""
    toc = "".join(f'<a class="h{min(level, 3)}" href="#{html.escape(at)}">{esc(name)}</a>' for level, at, name in contents[:400])
    stream = Stream(f'<div class="part" style="--n:{n * 2}">{body}</div>' for body, n in parts)
    heading = f"<h1>{esc(title)}</h1>" if title else ""
    return Preview((f'<nav class="toc" aria-label="Contents"><b>Contents</b>{toc}</nav>' if len(contents) > 1 else "")
                   + f'<article class="markdown-body book">{heading}<div id="stream">{stream.get(0) or ""}</div></article>', "doc", stream)


def render_epub(ctx):
    package = Package(ctx.path)
    root = package.xml("META-INF/container.xml")
    place = next((r.get("full-path") for r in root.iter("rootfile")), "") if root is not None else ""
    book = package.xml(place)
    if book is None:
        package.zip.close()
        raise Unfit("it is not a book")
    folder = posixpath.dirname(place)
    inside = lambda base, href: posixpath.normpath(posixpath.join(base, unquote(href)))
    items = {i.get("id"): (inside(folder, i.get("href", "")), i.get("media-type", ""), i.get("properties", "")) for i in book.iter("item")}
    spine = [items[r.get("idref")][0] for r in book.iter("itemref") if r.get("idref") in items]
    chapter = {name: i for i, name in enumerate(spine)}

    def anchor(base, href):
        if re.match(r"[a-z]+:", href, re.I):
            return safe_link(href)
        file, _, part = href.partition("#")
        number = chapter.get(inside(base, file) if file else None)
        return "" if number is None else f"#c{number}" + (f"-{unquote(part)}" if part else "")

    contents = []
    guide = next((name for name, _, props in items.values() if "nav" in props.split()), None)
    if guide and package.xml(guide) is not None:
        def walk(el, level):
            for li in el.findall("li"):
                a = li.find("a")
                if a is not None:
                    contents.append((level, anchor(posixpath.dirname(guide), a.get("href", ""))[1:], " ".join("".join(a.itertext()).split())))
                for deeper in li.findall("ol"):
                    walk(deeper, level + 1)
        navs = list(package.xml(guide).iter("nav"))
        nav = next((n for n in navs if n.get("type") == "toc"), navs[0] if navs else None)
        for ol in nav.findall("ol") if nav is not None else ():
            walk(ol, 1)
    else:
        guide = next((name for name, kind, _ in items.values() if kind == "application/x-dtbncx+xml"), None)

        def points(el, level):
            for p in el.findall("navPoint"):
                target = p.find("content")
                contents.append((level, anchor(posixpath.dirname(guide), target.get("src", "") if target is not None else "")[1:], (p.findtext("navLabel/text") or "").strip()))
                points(p, level + 1)
        if guide and package.xml(guide) is not None and package.xml(guide).find("navMap") is not None:
            points(package.xml(guide).find("navMap"), 1)

    def parts():
        try:
            for i, name in enumerate(spine):
                if name not in package.names:
                    continue
                base = posixpath.dirname(name)
                text = package.read(name)
                found = clean(text.decode("utf-16" if text[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig", "replace"),
                              lambda attrs: link(ctx, inside(base, attrs.get("src") or "")) if inside(base, attrs.get("src") or "") in package.names else "",
                              lambda href: anchor(base, href), f"c{i}-")
                for j, (body, n) in enumerate(found):
                    yield (f'<a id="c{i}"></a>' if not j else "") + body, n
        finally:
            package.zip.close()
    return _book(parts(), [c for c in contents if c[1] and c[2]])


FB2 = {"p": "p", "emphasis": "em", "strong": "strong", "subtitle": "h4", "cite": "blockquote", "poem": "blockquote", "stanza": "p", "epigraph": "blockquote",
       "text-author": "p", "strikethrough": "s", "sub": "sub", "sup": "sup", "code": "code", "table": "table", "tr": "tr", "td": "td", "th": "th"}


def render_fb2(ctx):
    root = parse(ctx.path.read_bytes())
    if root.tag != "FictionBook":
        raise Unfit("it is not a book")
    images = {b.get("id"): "".join((b.text or "").split()) for b in root.iter("binary")}
    contents, parts = [], []

    def inner(el, level):
        out = [esc(el.text)]
        for kid in el:
            out += [convert(kid, level), esc(kid.tail)]
        return "".join(out)

    def convert(el, level):
        if el.tag == "image":
            data = images.get((el.get("href") or "").lstrip("#"), "")
            kind = kind_of(base64.b64decode(data[:400] + "=" * (-len(data[:400]) % 4))) if data else None
            return f'<img src="data:{kind};base64,{html.escape(data)}" alt="">' if kind else ""
        if el.tag == "title":
            name = " ".join("".join(el.itertext()).split())
            contents.append((level, f"s{len(contents)}", name))
            return f'<h{min(level + 1, 6)} id="{contents[-1][1]}">{esc(name)}</h{min(level + 1, 6)}>'
        if el.tag == "empty-line":
            return "<br>"
        if el.tag == "v":
            return inner(el, level) + "<br>"
        if el.tag == "a":
            return f'<a href="{safe_link(el.get("href"))}">{inner(el, level)}</a>' if safe_link(el.get("href")) else inner(el, level)
        tag = FB2.get(el.tag)
        return f"<{tag}>{inner(el, level)}</{tag}>" if tag else inner(el, level)

    def walk(el, level):
        for kid in el:
            if kid.tag in ("section", "body"):
                walk(kid, level + 1)
            else:
                parts.append(convert(kid, level))
    info = root.find("description/title-info")
    title = info.findtext("book-title") or "" if info is not None else ""
    cover = info.find("coverpage/image") if info is not None else None
    if cover is not None:
        parts.append(convert(cover, 1))
    for body in root.findall("body"):
        walk(body, 1)
    batches = [("".join(parts[i:i + 40]), 40) for i in range(0, len(parts), 40)]
    return _book(batches, contents, title)


def _palmdoc(data):
    """Kindle's own simple packing."""
    out, i, n = bytearray(), 0, len(data)
    while i < n:
        c = data[i]
        i += 1
        if 1 <= c <= 8:
            out += data[i:i + c]
            i += c
        elif c < 0x80:
            out.append(c)
        elif c >= 0xC0:
            out += bytes((32, c ^ 0x80))
        elif i < n:
            pair = (c << 8 | data[i]) & 0x3FFF
            i += 1
            back = pair >> 3
            if not back or back > len(out):
                break
            for _ in range((pair & 7) + 3):
                out.append(out[-back])
    return bytes(out)


def _tail(data, flags):
    """Bytes at the end of a part that are not text."""
    for bit in range(15, 0, -1):
        if flags >> bit & 1:
            size, shift = 0, 0
            for b in reversed(data[-4:]):
                size |= (b & 0x7F) << shift
                shift += 7
                if b & 0x80:
                    break
            data = data[:-size] if 0 < size <= len(data) else data
    return data[:-((data[-1] & 3) + 1)] if flags & 1 and data else data


def render_pdb(ctx):
    """Both molecules and old e-books are called this."""
    from .media import render_model
    with ctx.path.open("rb") as f:
        return render_mobi(ctx) if f.read(68)[60:] in (b"BOOKMOBI", b"TEXtREAd") else render_model(ctx)


def render_mobi(ctx):
    data = ctx.path.read_bytes()
    count = struct.unpack(">H", data[76:78])[0]
    starts = [struct.unpack(">I", data[78 + i * 8:82 + i * 8])[0] for i in range(count)] + [len(data)]
    record = lambda i: data[starts[i]:starts[i + 1]] if 0 <= i < count else b""
    first = record(0)
    if data[60:68] not in (b"BOOKMOBI", b"TEXtREAd") or len(first) < 16:
        raise Unfit("it is not a Kindle book")
    packing, _, _, texts, _, locked = struct.unpack(">HHIHHH", first[:14])
    if locked:
        raise Unfit("it is protected, so only a Kindle can open it")
    if packing not in (1, 2):
        raise Unfit("it is packed in a way that is not known here")
    kindle = first[16:20] == b"MOBI"
    coding = "utf-8" if kindle and struct.unpack(">I", first[28:32])[0] == 65001 else "cp1252"
    images = struct.unpack(">I", first[108:112])[0] if len(first) > 112 else count
    flags = struct.unpack(">H", first[242:244])[0] if len(first) > 244 and struct.unpack(">I", first[20:24])[0] >= 228 else 0
    raw = b"".join((_palmdoc if packing == 2 else bytes)(_tail(record(i), flags)) for i in range(1, min(texts, count - 1) + 1))
    title = ""
    if kindle:
        at, size = struct.unpack(">II", first[84:92])
        title = first[at:at + size].decode(coding, "replace")

    def image(attrs):
        number = attrs.get("recindex") or (re.search(r"kindle:embed:(\w+)", attrs.get("src") or "") or [None, None])[1]
        if not number:
            return ""
        i = images + int(number, 32 if attrs.get("src") else 10) - 1
        return link(ctx, f"{starts[i]}+{starts[i + 1] - starts[i]}") if 0 <= i < count and kind_of(record(i)) else ""
    text = raw.decode(coding, "replace")
    if not kindle:
        return _book([(f"<pre>{esc(text[i:i + 20000])}</pre>", 200) for i in range(0, len(text), 20000)], [], ctx.path.stem)
    text = re.sub(r"<mbp:pagebreak[^>]*>", "<hr>", text)
    return _book(clean(text, image), [], title)
