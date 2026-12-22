"""The file tree, and which files to leave out of it."""
import os

from . import git

BLOCKED = {".git", ".ssh", ".env"}  # never listed, never served
SKIP = {"node_modules", "__pycache__", ".venv", "venv"}  # noise, shown with --all
LIMIT = 20_000  # stop opening subfolders after this many entries


def list_files(folder, show_all=False):
    """{relative path: (size, modified)} of what the tree shows. No links are followed."""
    ignored = set() if show_all else git.ignored(folder)
    hidden = BLOCKED if show_all else BLOCKED | SKIP
    found = {}

    def walk(path, rel):
        try:
            with os.scandir(path) as it:
                entries = sorted(it, key=lambda e: e.name.lower())
        except OSError:
            return
        for e in entries:
            if e.name in hidden or rel + e.name in ignored or e.is_symlink():
                continue
            if e.is_dir():
                walk(e.path, rel + e.name + "/")
            elif e.is_file():
                try:
                    stat = os.stat(e.path)
                except OSError:
                    continue
                if os.access(e.path, os.R_OK):
                    found[rel + e.name] = (stat.st_size, stat.st_mtime)

    walk(folder, "")
    return found


def build_tree(folder, show_all=False):
    """Nested lists: "name" is a file, [name, [children]] a folder, and
    [name, None] a folder that is not opened here (a link, or past the limit)."""
    ignored = set() if show_all else git.ignored(folder)
    hidden = BLOCKED if show_all else BLOCKED | SKIP
    budget = LIMIT

    def walk(path, rel):
        nonlocal budget
        folders, files = [], []
        try:
            with os.scandir(path) as it:
                for e in it:
                    if e.name not in hidden and rel + e.name not in ignored:
                        (folders if e.is_dir() else files).append(e)
        except OSError:
            return []
        budget -= len(folders) + len(files)
        folders.sort(key=lambda e: e.name.lower())
        out = []
        for e in folders:
            closed = e.is_symlink() or budget <= 0  # no loops, no runaway scans
            out.append([e.name, None if closed else walk(e.path, rel + e.name + "/")])
        out += sorted((e.name for e in files), key=str.lower)
        return out

    return walk(folder, "")
