"""The file tree, and which files to leave out of it."""
import html
import os
from pathlib import Path
from urllib.parse import quote

from . import git

BLOCKED = {".git", ".ssh", ".env"}  # never listed, never served
SKIP = {"node_modules", "__pycache__", ".venv", "venv"}  # noise, shown with --all
LIMIT = 5000  # stop opening subfolders after this many entries


def build_tree(folder, url_prefix, show_all=False, changes=None):
    """Nested <ul> of links. url_prefix is the URL of this folder."""
    ignored = set() if show_all else git.ignored(folder)
    changes = changes or {}
    dirty = {"/".join(p.split("/")[:i]) for p in changes for i in range(1, p.count("/") + 1)}
    hidden = BLOCKED if show_all else BLOCKED | SKIP
    budget = LIMIT

    def walk(path, rel):
        nonlocal budget
        try:
            with os.scandir(path) as it:
                entries = sorted(
                    (e for e in it if e.name not in hidden and rel + e.name not in ignored),
                    key=lambda e: (not e.is_dir(), e.name.lower()))
        except OSError:
            return ""
        budget -= len(entries)
        out = []
        for e in entries:
            child = rel + e.name
            name = html.escape(e.name)
            url = url_prefix + quote(child, errors="replace")
            key = html.escape(child)
            letter = changes.get(child, ("",))[0]
            mark = f' data-git="{letter}"' if letter else ""
            if not e.is_dir():
                ext = html.escape(Path(e.name).suffix.lower().lstrip("."))
                out.append(f'<li><a class="file" data-ext="{ext}" data-rel="{key}" '
                           f'href="{url}" target="view"{mark}>{name}</a></li>')
            elif e.is_symlink() or budget <= 0:  # no loops, no runaway scans
                out.append(f'<li><a class="file" data-ext="dir" data-rel="{key}" '
                           f'href="{url}/" target="view">{name}/</a></li>')
            else:
                changed = " data-dirty" if child in dirty else ""
                out.append(f'<li><details data-rel="{key}"{changed}><summary>{name}</summary>'
                           f'{walk(e.path, child + "/")}</details></li>')
        return "<ul>" + "".join(out) + "</ul>"

    return walk(folder, "")
