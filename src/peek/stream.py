"""Large files as HTML chunks made on demand, so even a huge one opens at once.

Chunks are small. Adding one to a page, and laying it out when it comes into
view, has to fit between two frames on a slow computer."""
import csv
import html
import threading
from collections import OrderedDict

from pygments.lexers import get_lexer_by_name, get_lexer_for_filename
from pygments.token import STANDARD_TYPES
from pygments.util import ClassNotFound

MAX_HIGHLIGHT = 2_000_000  # bigger text files are shown without colours
MAX_LINE = 20_000  # longer lines are minified or data; colouring them helps nobody
CODE_LINES = 100
CSV_CELLS = 500
BLOCK = 32 * 1024
# The classes that page.css gives a look. Others would only be weight.
STYLED = frozenset("""k kc kd kn kp kr ow kt nc nn ne no nf fm nd nt nb bp nl o s sa sb sc dl sd s2 sh sx s1 ss gi
    se si sr gd err m mb mf mh mi mo il na nv vc vg vi vm c ch cm c1 cs cp cpf gh gu gs ge""".split())


class Stream:
    """Chunks from a generator. Keeps those made so far."""

    def __init__(self, chunks):
        self._source = iter(chunks)
        self._chunks = []
        self._done = False
        self._lock = threading.Lock()

    def get(self, n):
        """Chunk number n, or None past the end."""
        with self._lock:
            while len(self._chunks) <= n and not self._done:
                try:
                    self._chunks.append(next(self._source))
                except StopIteration:
                    self._done = True
            return self._chunks[n] if n < len(self._chunks) else None

    def size(self):
        return sum(map(len, self._chunks))


class FileStream:
    """Chunks of a file of any size. Remembers only where each one starts, so
    reading gigabytes takes no more memory than reading the first page."""

    def __init__(self, read, start):
        self._read = read  # turns a place in the file into (chunk, the next place)
        self._places = [start]
        self._recent = OrderedDict()
        self._lock = threading.Lock()

    def _make(self, n):
        if n in self._recent:
            self._recent.move_to_end(n)
            return self._recent[n]
        chunk, after = self._read(self._places[n])
        if chunk is None:
            return None
        if n + 1 == len(self._places):
            self._places.append(after)
        self._recent[n] = chunk
        if len(self._recent) > 32:
            self._recent.popitem(last=False)
        return chunk

    def get(self, n):
        with self._lock:
            while len(self._places) <= n:
                if self._make(len(self._places) - 1) is None:
                    return None
            return self._make(n)

    def size(self):
        return 32 * 2 * BLOCK


def is_text(path):
    with path.open("rb") as f:
        head = f.read(64 * 1024)
    if b"\0" in head:
        return False
    try:
        head.decode()
        return True
    except UnicodeDecodeError as e:
        return e.start >= len(head) - 3 and len(head) == 64 * 1024  # only cut off in the middle of a letter


def css_class(ttype, _known={}):
    """The class for a token, or "" if nothing sets it apart."""
    name = _known.get(ttype)
    if name is None:
        look = ttype
        while look not in STANDARD_TYPES:
            look = look.parent
        name = _known[ttype] = STANDARD_TYPES[look] if STANDARD_TYPES[look] in STYLED else ""
    return name


def coloured(tokens):
    """Lines of HTML from Pygments tokens. Neighbours with the same look share a span."""
    line, last, held = [], "", []

    def close():
        if held:
            text = html.escape("".join(held), quote=False)
            if text:
                line.append(f'<span class="{last}">{text}</span>' if last else text)
            held.clear()

    for ttype, value in tokens:
        name = css_class(ttype)
        if name != last and not value.isspace():  # spaces look the same in any colour
            close()
            last = name
        if "\n" not in value:
            held.append(value)
            continue
        first, *rest = value.split("\n")
        held.append(first)
        for part in rest:
            close()
            yield "".join(line)
            line.clear()
            held.append(part)
    close()
    if line:
        yield "".join(line)


def _chunk(lines, start, continued=False):
    first = ' class="cont"' if continued else ""
    rows = f"<i{first}>{lines[0]}\n</i>" + "".join([f"<i>{line}\n</i>" for line in lines[1:]])
    return f'<div class="chunk" style="--from:{start};--n:{len(lines)}">{rows}</div>'


def _highlighted(text, lexer):
    """Pygments produces tokens lazily, so later lines cost nothing until needed."""
    lines, start = [], 0
    for line in coloured(lexer.get_tokens(text)):
        lines.append(line)
        if len(lines) == CODE_LINES:
            yield _chunk(lines, start)
            start += len(lines)
            lines = []
    if lines:
        yield _chunk(lines, start)


def _plain(path):
    def read(place):
        cookie, start, continued = place
        lines, size, ended = [], 0, True
        with path.open("r", encoding="utf-8-sig", errors="replace") as f:
            f.seek(cookie)
            while ended and len(lines) < CODE_LINES and size < BLOCK:
                line = f.readline(BLOCK)
                if not line:
                    break
                ended = line.endswith("\n")
                lines.append(line[:-1] if ended else line)
                size += len(line)
            cookie = f.tell()
        if not lines:
            return None, None
        chunk = _chunk(html.escape("\n".join(lines), quote=False).split("\n"), start, continued)
        # The rest of a line is not another line.
        return chunk, (cookie, start + len(lines) - continued, not ended)

    return FileStream(read, (0, 0, False))


def code_stream(path):
    if path.stat().st_size <= MAX_HIGHLIGHT:
        text = path.read_text("utf-8-sig", errors="replace")
        if max(map(len, text.split("\n"))) <= MAX_LINE:
            try:
                lexer = get_lexer_for_filename(path.name, stripnl=False)
            except ClassNotFound:
                lexer = get_lexer_by_name("text", stripnl=False)
            return Stream(_highlighted(text, lexer) if text else ())
    return _plain(path)


def _row(cells, tag="td"):
    return "<tr>" + "".join([f"<{tag}>{html.escape(c)}</{tag}>" for c in cells]) + "</tr>"


def _wide(cells):
    """How wide a column has to be, in em, going by its longest text."""
    longest = max((len(line) for cell in cells for line in cell.split("\n")), default=0)
    return round(min(max(longest * 0.58 + 2.6, 4.5), 28), 1)


def table_stream(path):
    """(HTML before the rows, the stream, HTML after). The first rows set the width
    of each column. With that fixed, no row ever moves another, and every chunk is
    a table of its own that costs nothing while it is off screen."""
    delimiter = "\t" if path.suffix.lower() == ".tsv" else ","

    def rows_from(cookie, count):
        rows = []
        with path.open(encoding="utf-8-sig", errors="replace", newline="") as f:
            f.seek(cookie)
            try:
                for row in csv.reader(iter(f.readline, ""), delimiter=delimiter):
                    rows.append(row)
                    if len(rows) >= count:
                        break
            except csv.Error as e:
                rows.append([f"… stopped here: {e}"])
                f.seek(0, 2)
            return rows, f.tell()

    head, body = rows_from(0, 1)
    if not head:
        return "", Stream(()), ""
    sample = head + rows_from(body, 100)[0]
    columns = max(1, *map(len, sample))
    widths = [_wide([row[i] for row in sample if i < len(row)]) for i in range(columns)]
    cols = "<colgroup>" + "".join([f'<col style="width:{w}em">' for w in widths]) + "</colgroup>"
    per_chunk = max(10, min(100, CSV_CELLS // columns))

    def fitted(row):
        # Later rows with more cells than any before keep them together in the last one.
        return row if len(row) <= columns else [*row[:columns - 1], delimiter.join(row[columns - 1:])]

    def read(cookie):
        rows, after = rows_from(cookie, per_chunk)
        if not rows:
            return None, None
        return (f'<div class="chunk" style="--n:{len(rows)}"><table>{cols}<tbody>'
                f'{"".join([_row(fitted(row)) for row in rows])}</tbody></table></div>', after)

    return (f'<div class="grid" style="--w:{sum(widths):.1f}em"><table class="head">{cols}'
            f'<thead>{_row(fitted(head[0]), "th")}</thead></table><div id="stream">',
            FileStream(read, body), "</div></div>")
