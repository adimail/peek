"""Read-only git queries: what is ignored, what has changed, and diffs."""
import os
import subprocess

EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"  # to diff before the first commit


def run(folder, *args):
    """Output of a git command as bytes, or None if git is missing or it fails."""
    try:
        return subprocess.run(
            # fsmonitor off: a repository's config must not get to run programs.
            ["git", "-c", "core.fsmonitor=false", "-C", str(folder), *args],
            capture_output=True, timeout=10, check=True,
            env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"}).stdout
    except (OSError, subprocess.SubprocessError):
        return None


def ignored(folder):
    """Paths under folder that git ignores, relative to it. Empty outside a repo."""
    out = run(folder, "ls-files", "-z", "--others", "--ignored",
              "--exclude-standard", "--directory")
    names = {os.fsdecode(n).rstrip("/") for n in (out or b"").split(b"\0") if n}
    # "." means the folder itself is ignored; the user asked for it, so show it.
    return set() if "." in names else names


def changes(folder):
    """{path: (letter, [repo paths])} for uncommitted changes; None outside a repo.

    Letters: M modified, A added, D deleted, R renamed, U untracked.
    """
    prefix = run(folder, "rev-parse", "--show-prefix")
    out = run(folder, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ".")
    if prefix is None or out is None:
        return None
    prefix = os.fsdecode(prefix).rstrip("\n")
    fields = iter(os.fsdecode(out).split("\0"))
    found = {}
    for field in fields:
        if not field:
            continue
        xy, path = field[:2], field[3:]
        paths = [path]
        if "R" in xy or "C" in xy:
            paths.append(next(fields))  # the old name follows
        if path.endswith("/") or not path.startswith(prefix):
            continue  # a nested repository, or outside this folder
        letter = ("U" if xy == "??" else "D" if "D" in xy else
                  "R" if "R" in xy else "A" if "A" in xy else "M")
        found[path[len(prefix):]] = (letter, paths)
    return found


def head(folder):
    """The last commit, or the empty tree before the first one."""
    out = run(folder, "rev-parse", "--verify", "-q", "HEAD")
    return out.decode().strip() if out else EMPTY_TREE


def diff(folder, paths, base):
    """Staged and unstaged changes together, against a commit."""
    out = run(folder, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", base, "--",
              *(f":(top,literal){p}" for p in paths))
    return (out or b"").decode("utf-8", "replace")
