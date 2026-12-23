"""Turns git changes into HTML."""
import hashlib
import html
import re
from concurrent.futures import ThreadPoolExecutor

from . import git

MAX_LINES = 3000  # of one file
MAX_EACH = 500  # of each file, when all are shown together
HUNK = re.compile(r"^@@ -(\d+)(?:,\d+)? \+(\d+)")
NAMES = {"M": "modified", "A": "added", "D": "deleted", "R": "renamed", "U": "untracked"}


def _row(kind, old, new, text):
    return (f'<tr class="{kind}"><td class="n">{old}</td><td class="n">{new}</td>'
            f'<td class="t">{html.escape(text)}</td></tr>')


def _patch_rows(patch):
    rows, old, new, in_hunk = [], 0, 0, False
    for line in patch.split("\n"):
        hunk = HUNK.match(line)
        if hunk:
            old, new, in_hunk = int(hunk[1]), int(hunk[2]), True
            rows.append(_row("hunk", "", "", line))
        elif line.startswith("diff --git"):
            in_hunk = False
        elif not in_hunk:
            if line.startswith(("Binary files", "rename ", "old mode", "new mode")):
                rows.append(_row("hunk", "", "", line))
        elif line.startswith("+"):
            rows.append(_row("add", "", new, line))
            new += 1
        elif line.startswith("-"):
            rows.append(_row("del", old, "", line))
            old += 1
        elif line.startswith(" "):
            rows.append(_row("", old, new, line))
            old, new = old + 1, new + 1
    return rows


def _new_file_rows(path):
    """An untracked file has no diff in git, so show every line as added."""
    with path.open("rb") as f:
        data = f.read(1_000_000)
    if b"\0" in data:
        return [_row("hunk", "", "", "Binary file")]
    lines = data.decode("utf-8", "replace").splitlines()
    return [_row("add", "", i, "+" + line) for i, line in enumerate(lines, 1)]


def file_diff(folder, rel, letter, paths, base, most=MAX_LINES):
    if letter == "U":
        path = (folder / rel).resolve()
        inside = folder in path.parents and path.is_file()  # not a link leading elsewhere
        rows = _new_file_rows(path) if inside else []
    else:
        rows = _patch_rows(git.diff(folder, paths, base))
    added = sum(r.startswith('<tr class="add"') for r in rows)
    removed = sum(r.startswith('<tr class="del"') for r in rows)
    if len(rows) > most:
        rows = rows[:most] + [_row("hunk", "", "", "… cut off here" if most == MAX_LINES else
                                   "… cut off here. Choose the file on the left to see more.")]
    body = (f'<table>{"".join(rows)}</table>' if rows
            else '<p class="empty">No line changes.</p>')
    return (f'<details class="diff" open><summary><span class="badge {letter}">{NAMES[letter]}</span> '
            f'<b>{html.escape(rel)}</b> <span class="plus">+{added}</span> '
            f'<span class="minus">−{removed}</span></summary>{body}</details>')


def version(folder, changes, rel=""):
    """Changes whenever the diff would, without working the diff out."""
    parts = [git.head(folder)]
    for name in [rel] if rel else sorted(changes):
        if name in changes:
            try:
                stat = (folder / name).lstat()
                parts.append((name, changes[name], stat.st_mtime_ns, stat.st_size))
            except OSError:
                parts.append((name, changes[name]))
    return hashlib.sha1(repr(parts).encode("utf-8", "surrogateescape")).hexdigest()


def render(folder, changes, rel=""):
    """Diff of one file, or of everything when rel is empty."""
    selected = [rel] if rel else sorted(changes)
    names = [name for name in selected[:100] if name in changes]
    base = git.head(folder)
    with ThreadPoolExecutor(8) as pool:  # mostly waiting for git
        most = MAX_LINES if rel else MAX_EACH
        parts = list(pool.map(lambda n: file_diff(folder, n, *changes[n], base, most), names))
    if len(selected) > 100:
        parts.append('<p class="empty">Showing the first 100 files.</p>')
    body = "".join(parts) or '<p class="empty">No uncommitted changes.</p>'
    return f'<div class="diffs">{body}</div>'
