"""Renderers turn a file into a Preview. To support a new type, add one here."""
import html
import os
import re
import time
from functools import lru_cache
from urllib.parse import quote

from markdown_it import MarkdownIt
from mdit_py_plugins.anchors import anchors_plugin
from mdit_py_plugins.footnote import footnote_plugin
from mdit_py_plugins.front_matter import front_matter_plugin
from mdit_py_plugins.tasklists import tasklists_plugin
from pygments.lexers import get_lexer_by_name
from pygments.util import ClassNotFound

from .media import Preview, human
from .stream import code_stream, coloured, is_text, table_stream
from .tree import secret

MAX_MARKDOWN = 3_000_000  # bigger Markdown is shown as source, which can stream
PART = 40  # blocks of a document that the browser lays out, or skips, together
MAX_BLOCK = 200_000  # longer code blocks are shown without colours
TAG = re.compile(r"<(/?)([a-zA-Z][\w-]*)[^<>]*?(/?)>")
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
ALERT = re.compile(r"^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(\n|$)", re.I)


@lru_cache(maxsize=64)
def _lexer(lang):
    try:
        return get_lexer_by_name(lang)
    except ClassNotFound:
        return None


def highlighted(code, lang):
    lexer = _lexer(lang) if len(code) < MAX_BLOCK else None
    return "\n".join(coloured(lexer.get_tokens(code))) + "\n" if lexer else html.escape(code)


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
    body = _in_parts(tokens, {"sections": _sections(tokens, text.count("\n") + 1)})
    nav = f'<nav class="toc"><b>On this page</b>{"".join(toc)}</nav>' if len(toc) > 2 else ""
    return Preview(f'{nav}<article class="markdown-body">{front}{body}</article>')


def _in_parts(tokens, env):
    """A long document in parts, so the browser can skip those that are off screen.
    One by one, thousands of blocks would cost it more than they save."""
    if sum(not t.level and t.nesting <= 0 for t in tokens) < PART * 2:
        return MD.renderer.render(tokens, MD.options, env)
    parts, start, blocks, inside = [], 0, 0, 0
    for i, token in enumerate(tokens):
        if token.type == "html_block":  # <details> and its end can be blocks apart: never cut between them
            inside += sum((-1 if m[1] else 1) for m in TAG.finditer(token.content)
                          if not m[3] and m[2].lower() not in VOID)
        if token.level or token.nesting > 0:
            continue
        blocks += 1
        last = i + 1 == len(tokens)
        good = last or tokens[i + 1].type == "heading_open" or blocks >= PART * 2
        if last or (good and not inside and blocks >= PART):
            maps = [t.map for t in tokens[start:i + 1] if t.map]
            height = max(blocks, maps[-1][1] - maps[0][0]) if maps else blocks
            cut = "" if tokens[start].type == "heading_open" else " cut"
            parts.append(f'<div class="part{cut}" style="--n:{height}">'
                         f'{_render_between(tokens, start, i + 1, env)}</div>')
            start, blocks = i + 1, 0
    return "".join(parts)


def _render_between(tokens, start, end, env):
    """What MD.renderer.render does, for some of the tokens."""
    renderer, out = MD.renderer, []
    for i in range(start, end):
        token = tokens[i]
        if token.type == "inline":
            out.append(renderer.renderInline(token.children or [], MD.options, env))
        elif token.type in renderer.rules:
            out.append(renderer.rules[token.type](tokens, i, MD.options, env))
        else:
            out.append(renderer.renderToken(tokens, i, MD.options, env))
    return "".join(out)


def _streamed(stream, before, after, kind):
    first = stream.get(0)
    if first is None and not before.endswith('<div id="stream">'):
        return Preview('<p class="empty">This file is empty.</p>')
    return Preview(f"{before}{first or ''}{after}", kind, stream)


def render_csv(path):
    before, stream, after = table_stream(path)
    return _streamed(stream, before, after, "sheet")


def render_code(path):
    """Highlighted source for text files; None for anything else."""
    if not is_text(path):
        return None
    return _streamed(code_stream(path), '<div id="stream" class="source highlight">', "</div>", "code")


RENDERERS = {".md": render_markdown, ".markdown": render_markdown,
             ".csv": render_csv, ".tsv": render_csv}


def _when(modified):
    return time.strftime("%-d %b %Y" if os.name != "nt" else "%d %b %Y", time.localtime(modified))


def render_dir(path, is_root, names=None):
    """Folder contents; only `names`, if given."""
    rows = []
    with os.scandir(path) as entries:
        for e in entries:
            if secret(e.name) or (names is not None and e.name not in names):
                continue
            try:
                rows.append((not e.is_dir(), e.name.lower(), e.name, e.stat()))
            except OSError:
                pass  # a broken link
    up = [] if is_root else ['<li><a class="folder" href="../"><span>..</span></a></li>']
    links = up + [
        f'<li><a class="{"file" if is_file else "folder"}" href="{quote(name, errors="surrogateescape")}'
        f'{"" if is_file else "/"}"><span>{html.escape(name)}</span>'
        f'<small>{human(stat.st_size) if is_file else ""}</small><time data-at="{int(stat.st_mtime)}">{_when(stat.st_mtime)}</time></a></li>'
        for is_file, _, name, stat in sorted(rows, key=lambda r: r[:3])]
    lists = "".join(f'<ul class="part" style="--n:{len(links[i:i + 100])}">{"".join(links[i:i + 100])}</ul>'
                    for i in range(0, len(links), 100))
    nothing = "" if rows else '<p class="empty">Nothing in here yet. Files show up as soon as you add them.</p>'
    return Preview(f'<article class="listing"><h1>{html.escape(path.name)}</h1>'
                   f'{lists}{nothing}</article>', "dir")
