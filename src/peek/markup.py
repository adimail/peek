"""Reading XML that comes from strangers, and small helpers for writing HTML."""
import html
import posixpath
import re
import zipfile
from html.parser import HTMLParser
from xml.etree import ElementTree

RELATIONS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
MOST = 100_000_000  # unpacked, for one part of a file


def parse(data):
    """An element tree without namespaces. Attributes that point elsewhere are called r:id and so on."""
    if b"<!ENTITY" in data[:100_000]:
        raise ValueError("it defines its own XML entities, which is unsafe to read")
    root = ElementTree.fromstring(data)
    for el in root.iter():
        if not isinstance(el.tag, str):
            continue
        el.tag = el.tag.rpartition("}")[2]
        if any("}" in k for k in el.attrib):
            el.attrib = {("r:" + k[len(RELATIONS):] if k.startswith(RELATIONS) else k.rpartition("}")[2]): v
                         for k, v in el.attrib.items()}
    return root


class Package:
    """An Office file: a zip whose parts point to each other."""

    def __init__(self, path):
        self.zip = zipfile.ZipFile(path)
        self.names = set(self.zip.namelist())
        self._parsed, self._left = {}, 3 * MOST

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.zip.close()

    def read(self, name):
        size = self.zip.getinfo(name).file_size
        self._left -= size
        if size > MOST or self._left < 0:
            raise ValueError("it unpacks to too much data")
        return self.zip.read(name)

    def xml(self, name):
        if name not in self._parsed:
            self._parsed[name] = parse(self.read(name)) if name in self.names else None
        return self._parsed[name]

    def links(self, name):
        """{id: (type, part)} that a part points to."""
        folder, _, base = name.rpartition("/")
        root = self.xml(f"{folder}/_rels/{base}.rels" if folder else f"_rels/{base}.rels")
        found = {}
        for link in root if root is not None else ():
            target = link.get("Target", "")
            if link.get("TargetMode") != "External":
                target = posixpath.normpath(posixpath.join(folder, target)) if not target.startswith("/") else target[1:]
            found[link.get("Id")] = (link.get("Type", "").rpartition("/")[2], target)
        return found


def esc(text):
    return html.escape(text or "", quote=False)


def safe_link(url):
    return html.escape(url) if re.match(r"(https?|mailto):", url or "", re.I) else ""


def number(text, other=0.0):
    try:
        return float(text)
    except (TypeError, ValueError):
        return other


# HTML from books and mail. Nothing in it can run in a preview anyway; this keeps it from
# calling home, and from looking like something it is not.
TAGS = frozenset("""a abbr article aside b bdi bdo blockquote br caption center cite code col colgroup dd del details dfn div dl dt em
    figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small
    span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr""".split())
DROPPED = frozenset("script style head title template iframe object noscript select textarea".split())
SINGLE = frozenset("br col hr img wbr".split())
WRAPPERS = frozenset("div section article main center span font aside header footer".split())
ATTRS = frozenset("colspan rowspan align valign width height start type dir lang title alt cellpadding cellspacing border bgcolor color".split())
CSS = re.compile(r"(?:^|;)\s*(color|background-color|background|font-(?:size|weight|style|family)|text-(?:align|decoration|indent|transform)|line-height"
                 r"|(?:max-)?(?:width|height)|(?:padding|margin|border)(?:-[a-z]+)*|vertical-align|white-space|direction|list-style-type|letter-spacing)"
                 r"\s*:\s*([^;]+)", re.I)


class _Cleaner(HTMLParser):
    def __init__(self, image, link, prefix, styled, every):
        super().__init__(convert_charrefs=True)
        self.image, self.link, self.prefix, self.styled, self.every = image, link, prefix, styled, every
        self.out, self.parts, self.open, self.off, self.blocks, self.outside = [], [], [], 0, 0, 0

    def handle_starttag(self, tag, attrs):
        if tag in DROPPED:
            self.off += 1
        if self.off:
            return
        attrs = dict(attrs)
        if tag == "image":  # covers of books are often pictures inside a drawing
            tag, attrs["src"] = "img", attrs.get("xlink:href") or attrs.get("href")
        if tag not in TAGS:
            return
        made = [f'{k}="{html.escape(v or "")}"' for k, v in attrs.items() if k in ATTRS]
        if attrs.get("id") or attrs.get("name"):
            made.append(f'id="{html.escape(self.prefix + (attrs.get("id") or attrs["name"]))}"')
        if tag == "img":
            src = self.image(attrs)
            if not src:
                if attrs.get("alt"):
                    self.handle_data(attrs["alt"])
                return
            made.append(f'src="{html.escape(src)}" loading="lazy"')
        if tag == "a" and attrs.get("href"):
            href = self.link(attrs["href"]) or ""
            if href:
                made.append(f'href="{html.escape(href)}"')
        if self.styled and attrs.get("style"):
            css = ";".join(f"{k}:{v.strip()}" for k, v in CSS.findall(attrs["style"]) if not re.search(r"url|expression|image|\\|/\*", v, re.I))
            if css:
                made.append(f'style="{html.escape(css)}"')
        text = f"<{tag}{''.join(' ' + m for m in made)}>"
        self.out.append(text)
        if tag not in SINGLE:
            self.open.append((tag, text))
            self.outside += tag not in WRAPPERS
        elif not self.outside:
            self.count()

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in SINGLE:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if tag in DROPPED:
            self.off = max(0, self.off - 1)
        if self.off or not any(tag == t for t, _ in self.open):
            return
        while self.open:
            name, _ = self.open.pop()
            self.out.append(f"</{name}>")
            self.outside -= name not in WRAPPERS
            if name == tag:
                break
        if not self.outside and tag not in ("a", "b", "i", "em", "strong", "span", "font", "sup", "sub", "small", "code", "u"):
            self.count()

    def handle_data(self, data):
        if not self.off:
            self.out.append(html.escape(data, quote=False))

    def count(self):
        """After every few blocks, a part ends. What is open there goes on in the next one."""
        self.blocks += 1
        if self.blocks >= self.every:
            self.cut()

    def cut(self):
        body = "".join(self.out) + "".join(f"</{t}>" for t, _ in reversed(self.open))
        if re.search(r"<img|<hr|[^\s<>]", re.sub(r"<(?!img|hr)[^>]*>", "", body)):
            self.parts.append((body, self.blocks))
        self.out, self.blocks = [text for _, text in self.open], 0
        self.out = [re.sub(r' id="[^"]*"', "", t) for t in self.out]


def clean(text, image=lambda attrs: "", link=safe_link, prefix="", styled=False, every=40):
    """[(HTML, number of blocks)] of only harmless elements."""
    cleaner = _Cleaner(image, link, prefix, styled, every)
    cleaner.feed(text)
    cleaner.close()
    cleaner.open, cleaner.out = [], cleaner.out + [f"</{t}>" for t, _ in reversed(cleaner.open)]
    cleaner.cut()
    return cleaner.parts


def plain(text):
    """Plain text as paragraphs, with its links."""
    text = html.escape(text.replace("\r\n", "\n"), quote=False)
    return re.sub(r"(https?://[^\s<>&]+(?:&amp;[^\s<>&]+)*)", r'<a href="\1">\1</a>', text)
