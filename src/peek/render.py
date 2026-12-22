"""Renderers turn a file into an HTML fragment. To support a new type, add one here."""
import csv
import html
import io
import itertools
import re
from urllib.parse import quote

from markdown_it import MarkdownIt
from mdit_py_plugins.anchors import anchors_plugin
from mdit_py_plugins.footnote import footnote_plugin
from mdit_py_plugins.front_matter import front_matter_plugin
from mdit_py_plugins.tasklists import tasklists_plugin
from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name, get_lexer_for_filename
from pygments.util import ClassNotFound

from .tree import BLOCKED

MAX_TEXT = 2_000_000  # bigger text files are served as they are
ALERT = re.compile(r"^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(\n|$)", re.I)


def _fence(code, lang, _attrs):
    if lang == "mermaid":
        return f'<pre class="mermaid">{html.escape(code)}</pre>'
    try:
        inner = highlight(code, get_lexer_by_name(lang), HtmlFormatter(nowrap=True))
        return f'<pre class="highlight"><code>{inner}</code></pre>'
    except ClassNotFound:
        return ""  # fall back to plain escaped code


def _alerts(state):
    """GitHub's "> [!NOTE]" blocks."""
    tokens = state.tokens
    for i, token in enumerate(tokens[:-2]):
        if token.type != "blockquote_open" or tokens[i + 2].type != "inline":
            continue
        match = ALERT.match(tokens[i + 2].content)
        if match:
            kind = match[1].lower()
            token.attrSet("class", f"markdown-alert markdown-alert-{kind}")
            tokens[i + 2].content = tokens[i + 2].content[match.end():]
            tokens[i + 1].attrSet("data-alert", kind.title())


MD = (MarkdownIt("commonmark", {"highlight": _fence, "linkify": True})
      .enable(["table", "strikethrough", "linkify"])
      .use(front_matter_plugin)
      .use(footnote_plugin)
      .use(tasklists_plugin)
      .use(anchors_plugin, max_level=6))
MD.core.ruler.before("inline", "alerts", _alerts)


def render_markdown(path):
    text = path.read_text("utf-8-sig", errors="replace")
    tokens = MD.parse(text)
    toc = []
    for i, token in enumerate(tokens):
        if token.type == "heading_open" and token.tag in ("h1", "h2", "h3"):
            label = "".join(c.content for c in tokens[i + 1].children or []
                            if c.type in ("text", "code_inline"))
            toc.append(f'<a class="{token.tag}" href="#{html.escape(token.attrGet("id") or "")}">'
                       f'{html.escape(label)}</a>')
    front = "".join(f'<details class="front"><summary>Front matter</summary><pre>'
                    f'{html.escape(t.content)}</pre></details>'
                    for t in tokens if t.type == "front_matter")
    body = MD.renderer.render(tokens, MD.options, {})
    nav = f'<nav class="toc"><b>On this page</b>{"".join(toc)}</nav>' if len(toc) > 2 else ""
    return f'{nav}<article class="markdown-body">{front}{body}</article>'


def render_csv(path):
    text = path.read_text("utf-8-sig", errors="replace")
    delim = "\t" if path.suffix.lower() == ".tsv" else ","
    rows = itertools.islice(csv.reader(io.StringIO(text), delimiter=delim), 5000)
    body = "".join("<tr>" + "".join(f"<td>{html.escape(c)}</td>" for c in row) + "</tr>"
                   for row in rows)
    return f'<article class="markdown-body"><table>{body}</table></article>'


RENDERERS = {".md": render_markdown, ".markdown": render_markdown,
             ".csv": render_csv, ".tsv": render_csv}


def render_code(path):
    """Highlighted source for text files; None for anything else."""
    if path.stat().st_size > MAX_TEXT:
        return None
    data = path.read_bytes()
    if b"\0" in data:
        return None
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return None
    try:
        lexer = get_lexer_for_filename(path.name)
    except ClassNotFound:
        lexer = get_lexer_by_name("text")
    return highlight(text, lexer, HtmlFormatter(linenos="table"))


def render_dir(path):
    items = sorted((p for p in path.iterdir() if p.name not in BLOCKED),
                   key=lambda p: (p.is_file(), p.name.lower()))
    links = "".join(
        f'<li><a href="{quote(p.name)}{"/" if p.is_dir() else ""}">'
        f'{html.escape(p.name)}{"/" if p.is_dir() else ""}</a></li>' for p in items)
    return (f'<article class="markdown-body"><h1>{html.escape(path.name)}/</h1>'
            f'<ul><li><a href="../">..</a></li>{links}</ul></article>')
