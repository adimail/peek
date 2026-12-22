"""The file tree, and which files to leave out of it."""
import os

from . import git

BLOCKED = {".git", ".ssh", ".env"}  # never listed, never served
SKIP = {"node_modules", "__pycache__", ".venv", "venv"}  # noise, shown with --all
LIMIT = 20_000  # stop opening subfolders after this many entries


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
