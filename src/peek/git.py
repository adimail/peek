"""Read-only git queries: what is ignored, what has changed, and diffs.

A folder from someone else can hold a git config that names programs for git to
run. Looking at files needs none of them, so everything of that kind is off."""
import os
import subprocess
import time

EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"  # to diff before the first commit
SAFE = ("core.fsmonitor=false", f"core.hooksPath={os.devnull}", "safe.bareRepository=explicit",
        "core.preloadIndex=false")  # this last one is for speed: it keeps the other cores free
ENVIRONMENT = {"GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0",
               # Never fetch missing objects: the config says how, and that can be any command.
               "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": "none"}
FILTERS = r"^filter\..*\.(clean|smudge|process|required)$"
_filters = {}  # {folder: (when, options)}


def _git(folder, settings, args):
    options = [part for setting in settings for part in ("-c", setting)]
    return subprocess.run(["git", *options, "-C", str(folder), *args], capture_output=True, timeout=30,
                          stdin=subprocess.DEVNULL, env={**os.environ, **ENVIRONMENT})


def _filters_off(folder):
    """Settings that switch off the filters a repository brings along. Those from
    your own global config, such as Git LFS, stay on."""
    key, now = str(folder), time.monotonic()
    known = _filters.get(key)
    if known and now - known[0] < 30:
        return known[1]
    query = ("--null", "--name-only", "--get-regexp", FILTERS)
    out = _git(folder, SAFE, ("config", "--show-scope", *query))
    if out.returncode in (0, 1):  # 1 is none at all
        fields = os.fsdecode(out.stdout).split("\0")
        names = [name for scope, name in zip(fields[::2], fields[1::2]) if scope in ("local", "worktree")]
    else:  # git before 2.26 cannot say where a setting is from
        names = [name for name in os.fsdecode(_git(folder, SAFE, ("config", *query)).stdout).split("\0") if name]
    if any("=" in name for name in names):
        raise OSError("A filter with a name that cannot be switched off")
    off = tuple(f"{name}=" + ("false" if name.endswith(".required") else "") for name in names)
    _filters[key] = (now, off)
    return off


def run(folder, *args):
    """Output of a git command as bytes, or None if git is missing or it fails."""
    try:
        out = _git(folder, (*SAFE, *_filters_off(folder)), args)
        return out.stdout if out.returncode == 0 else None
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
    out = run(folder, "status", "--porcelain=v1", "-z", "--untracked-files=all",
              "--ignore-submodules=dirty", "--", ".")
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
    out = run(folder, "diff", "--no-color", "--no-ext-diff", "--no-textconv",
              "--ignore-submodules=dirty", "-M", base, "--",
              *(f":(top,literal){p}" for p in paths))
    return (out or b"").decode("utf-8", "replace")
