"""Large files as HTML chunks made on demand, so even a huge one opens at once."""
import codecs
import csv
import html
import threading

from pygments.lexers import get_lexer_by_name, get_lexer_for_filename
from pygments.token import STANDARD_TYPES
from pygments.util import ClassNotFound

MAX_HIGHLIGHT = 2_000_000  # bigger text files are shown without colours
MAX_LINE = 20_000  # longer lines are minified or data; colouring them helps nobody
CODE_LINES = 400
CSV_ROWS = 200
BLOCK = 128 * 1024


class Stream:
    """Remembers the chunks made so far and makes the next ones when asked."""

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


def is_text(path):
    with path.open("rb") as f:
        head = f.read(64 * 1024)
    if b"\0" in head:
        return False
    try:
        codecs.getincrementaldecoder("utf-8")().decode(head)  # may end mid-character
        return True
    except UnicodeDecodeError:
        return False


def _css_class(ttype):
    while ttype not in STANDARD_TYPES:
        ttype = ttype.parent
    return STANDARD_TYPES[ttype]


def _chunk(lines, start, continued=False):
    first = ' class="cont"' if continued else ""
    rows = f"<i{first}>{lines[0]}\n</i>" + "".join(f"<i>{line}\n</i>" for line in lines[1:])
    return f'<div class="chunk" style="--from:{start};--n:{len(lines)}">{rows}</div>'


def _highlighted(text, lexer):
    """Pygments produces tokens lazily, so later lines cost nothing until needed."""
    lines, line, start = [], [], 0
    for ttype, value in lexer.get_tokens(text):
        name = _css_class(ttype)
        for i, part in enumerate(value.split("\n")):
            if i:
                lines.append("".join(line))
                line = []
                if len(lines) == CODE_LINES:
                    yield _chunk(lines, start)
                    start += len(lines)
                    lines = []
            if part:
                part = html.escape(part, quote=False)
                line.append(f'<span class="{name}">{part}</span>' if name else part)
    if line:
        lines.append("".join(line))
    if lines:
        yield _chunk(lines, start)


def _plain(path):
    start, continued = 0, False
    with path.open("r", encoding="utf-8-sig", errors="replace") as f:
        while True:
            block = f.read(BLOCK)
            if not block:
                return
            if not block.endswith("\n"):
                block += f.readline(BLOCK)
            ends = block.endswith("\n")
            lines = html.escape(block[:-1] if ends else block, quote=False).split("\n")
            yield _chunk(lines, start, continued)
            start += len(lines) - continued  # the rest of a line is not another line
            continued = not ends


def code_chunks(path):
    if path.stat().st_size <= MAX_HIGHLIGHT:
        text = path.read_text("utf-8-sig", errors="replace")
        if max(map(len, text.split("\n"))) <= MAX_LINE:
            try:
                lexer = get_lexer_for_filename(path.name, stripnl=False)
            except ClassNotFound:
                lexer = get_lexer_by_name("text", stripnl=False)
            return _highlighted(text, lexer) if text else iter(())
    return _plain(path)


def csv_chunks(path):
    delimiter = "\t" if path.suffix.lower() == ".tsv" else ","

    def rows_html(rows, tag="td"):
        return "".join("<tr>" + "".join(f"<{tag}>{html.escape(c)}</{tag}>" for c in row) + "</tr>"
                       for row in rows)

    with path.open(encoding="utf-8-sig", errors="replace", newline="") as f:
        reader = csv.reader(f, delimiter=delimiter)
        batch, head = [], None
        try:
            for row in reader:
                if head is None:
                    head = f"<thead>{rows_html([row], 'th')}</thead>"
                    continue
                batch.append(row)
                if len(batch) == CSV_ROWS:
                    yield f"{head}<tbody>{rows_html(batch)}</tbody>"
                    batch, head = [], ""
        except csv.Error as e:
            batch.append([f"… stopped here: {e}"])
        if batch or head:
            yield f"{head or ''}<tbody>{rows_html(batch)}</tbody>"
