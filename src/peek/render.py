"""Renderers turn a file into a Preview. To support a new type, add one here."""
import html
import os
import re
import time
from dataclasses import dataclass
from typing import Optional
from urllib.parse import quote

from markdown_it import MarkdownIt
from mdit_py_plugins.anchors import anchors_plugin
from mdit_py_plugins.footnote import footnote_plugin
from mdit_py_plugins.front_matter import front_matter_plugin
from mdit_py_plugins.tasklists import tasklists_plugin
from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name
from pygments.util import ClassNotFound

from .media import human
from .stream import Stream, code_chunks, csv_chunks, is_text
from .tree import BLOCKED

MAX_MARKDOWN = 3_000_000  # bigger Markdown is shown as source, which can stream
LONG = 100_000  # from here on the browser skips laying out what is off screen
ALERT = re.compile(r"^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(\n|$)", re.I)


@dataclass
class Preview:
    body: str
    kind: str = "doc"  # doc, code, sheet, dir, binary or full (fills the window)
    stream: Optional[Stream] = None  # the rest of the body, for large files


def highlighted(code, lang):
    try:
        return highlight(code, get_lexer_by_name(lang), HtmlFormatter(nowrap=True))
    except ClassNotFound:
        return html.escape(code)


def code_block(code, lang=""):
    if lang == "mermaid":
        return (f'<div class="codeblock diagram"><button data-copy="mermaid" title="Copy diagram source">'
                f'</button><pre class="mermaid">{html.escape(code)}</pre></div>')
    label = f'<span class="lang">{html.escape(lang)}</span>' if lang else ""
    return (f'<div class="codeblock">{label}<button data-copy="code" title="Copy code"></button>'
            f'<pre class="highlight"><code>{highlighted(code, lang) if lang else html.escape(code)}'
            f'</code></pre></div>\n')


def _fence(_self, tokens, i, _options, _env):
    info = tokens[i].info.strip().split(maxsplit=1)
    return code_block(tokens[i].content, info[0] if info else "")


def _heading_close(_self, tokens, i, _options, env):
    """Every heading can copy its link target and its section's Markdown."""
    lines = env.get("sections", {}).get(i)
    button = (f'<button data-copy="section" data-from="{lines[0]}" data-to="{lines[1]}" '
              f'title="Copy section as Markdown"></button>' if lines else "")
    return f"{button}</{tokens[i].tag}>\n"


def _table_open(_self, tokens, i, _options, _env):
    return ('<div class="tablewrap"><button data-copy="table" title="Copy table"></button>'
            '<div class="scroll"><table>\n')


def _table_close(_self, tokens, i, _options, _env):
    return "</table></div></div>\n"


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


MD = (MarkdownIt("commonmark", {"linkify": True})
      .enable(["table", "strikethrough", "linkify"])
      .use(front_matter_plugin)
      .use(footnote_plugin)
      .use(tasklists_plugin)
      .use(anchors_plugin, max_level=6))
MD.core.ruler.before("inline", "alerts", _alerts)


for _name, _rule in {"fence": _fence, "code_block": _fence, "heading_close": _heading_close,
                     "table_open": _table_open, "table_close": _table_close}.items():
    MD.add_render_rule(_name, _rule)


def _sections(tokens, total):
    """{index of heading_close: (first line, line after the section)}"""
    found, open_ = {}, []
    for i, token in enumerate(tokens):
        if token.type != "heading_open" or token.level:
            continue  # only top-level headings; one inside a quote has no section
        level = int(token.tag[1])
        while open_ and open_[-1][0] >= level:
            _, at, start = open_.pop()
            found[at] = (start, token.map[0])
        open_.append((level, i + 2, token.map[0]))
    for _, at, start in open_:
        found[at] = (start, total)
    return found


def render_markdown(path):
    if path.stat().st_size > MAX_MARKDOWN:
        return render_code(path)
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
    body = MD.renderer.render(tokens, MD.options,
                              {"sections": _sections(tokens, text.count("\n") + 1)})
    nav = f'<nav class="toc"><b>On this page</b>{"".join(toc)}</nav>' if len(toc) > 2 else ""
    long = " long" if len(text) > LONG else ""
    return Preview(f'{nav}<article class="markdown-body{long}">{front}{body}</article>')


def _streamed(chunks, before, after, kind):
    stream = Stream(chunks)
    first = stream.get(0)
    if first is None:
        return Preview('<p class="empty">This file is empty.</p>')
    return Preview(f"{before}{first}{after}", kind, stream)


def render_csv(path):
    return _streamed(csv_chunks(path), '<table id="stream" class="sheet">', "</table>", "sheet")


def render_code(path):
    """Highlighted source for text files; None for anything else."""
    if not is_text(path):
        return None
    return _streamed(code_chunks(path), '<div id="stream" class="source highlight">', "</div>", "code")


RENDERERS = {".md": render_markdown, ".markdown": render_markdown,
             ".csv": render_csv, ".tsv": render_csv}


def _when(modified):
    return time.strftime("%-d %b %Y" if os.name != "nt" else "%d %b %Y", time.localtime(modified))


def render_dir(path, is_root, names=None):
    """Folder contents; only `names`, if given."""
    rows = []
    for p in path.iterdir():
        if p.name in BLOCKED or (names is not None and p.name not in names):
            continue
        try:
            stat = p.stat()
        except OSError:
            continue  # a broken link
        rows.append((not p.is_dir(), p.name.lower(), p.name, stat))
    up = "" if is_root else '<li><a class="folder" href="../"><span>..</span></a></li>'
    links = "".join(
        f'<li><a class="{"file" if is_file else "folder"}" href="{quote(name, errors="replace")}'
        f'{"" if is_file else "/"}"><span>{html.escape(name)}</span>'
        f'<small>{human(stat.st_size) if is_file else ""}</small><time>{_when(stat.st_mtime)}</time></a></li>'
        for is_file, _, name, stat in sorted(rows, key=lambda r: r[:3]))
    nothing = "" if rows else '<p class="empty">This folder is empty.</p>'
    return Preview(f'<article class="listing"><h1>{html.escape(path.name)}</h1>'
                   f'<ul>{up}{links}</ul>{nothing}</article>', "dir")
