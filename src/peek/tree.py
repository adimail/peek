"""The file tree, and which files to leave out of it."""
import os
import unicodedata

from . import git

# Never listed, never served, never shared.
SECRET = {".git", ".ssh", ".gnupg", ".aws", ".env", ".netrc", ".git-credentials", ".pgpass"}
EXAMPLES = (".example", ".sample", ".template", ".dist")  # .env.example holds no secrets
SKIP = {"node_modules", "__pycache__", ".venv", "venv"}  # noise, shown with --all
LIMIT = 20_000  # stop opening subfolders after this many entries


def secret(name):
    """True for names in SECRET, however they are written: many disks take .ENV
    for .env, and some skip characters that cannot be seen."""
    if name.isascii() and not name.startswith("."):
        return False
    name = "".join(c for c in unicodedata.normalize("NFKC", name) if unicodedata.category(c) != "Cf").casefold()
    if os.name == "nt":  # there ".env.", ".env " and ".env::$DATA" are .env too
        name = name.split(":")[0].rstrip(". ")
    return name in SECRET or (name.startswith(".env.") and not name.endswith(EXAMPLES))


def list_files(folder, show_all=False):
    """{relative path: (size, modified)} of what the tree shows. No links are followed."""
    ignored = set() if show_all else git.ignored(folder)
    skip = () if show_all else SKIP
    found = {}

    def walk(path, rel):
        try:
            with os.scandir(path) as it:
                entries = sorted(it, key=lambda e: e.name.lower())
        except OSError:
            return
        for e in entries:
            if e.name in skip or secret(e.name) or rel + e.name in ignored or e.is_symlink():
                continue
            if e.is_dir():
                walk(e.path, rel + e.name + "/")
            elif e.is_file():
                try:
                    stat = e.stat() if os.name != "nt" else os.stat(e.path)
                except OSError:
                    continue
                if stat.st_mode & 0o004 or os.access(e.path, os.R_OK):  # the first is quick
                    found[rel + e.name] = (stat.st_size, stat.st_mtime)

    walk(folder, "")
    return found


def build_tree(folder, show_all=False):
    """Nested lists: "name" is a file, [name, [children]] a folder, and
    [name, None] a folder that is not opened here (a link, or past the limit)."""
    ignored = set() if show_all else git.ignored(folder)
    skip = () if show_all else SKIP
    budget = LIMIT

    def walk(path, rel):
        nonlocal budget
        folders, files = [], []
        try:
            with os.scandir(path) as it:
                for e in it:
                    if e.name not in skip and not secret(e.name) and rel + e.name not in ignored:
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
