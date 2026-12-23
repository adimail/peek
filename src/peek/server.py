"""A small local web server. Every URL starts with a random token."""
import gzip
import hashlib
import hmac
import html
import json
import mimetypes
import os
import re
import secrets
import sys
import threading
import zipfile
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from http.server import BaseHTTPRequestHandler
from itertools import islice
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

from . import diffview, git, media
from . import prefs as preferences
from .cache import RenderCache
from .media import Preview
from .tree import build_tree, secret
from .web import Server

STATIC = Path(__file__).parent / "static"
ASSET_TYPES = {".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
               ".woff2": "font/woff2", ".wasm": "application/wasm"}
# Large ones are stored packed, as name.gz.
ASSETS = {name: p for folder in ("vendor", "app") for p in (STATIC / folder).glob("*")
          for name in [p.name[:-3] if p.suffix == ".gz" else p.name] if Path(name).suffix in ASSET_TYPES}
SANDBOX = "sandbox allow-scripts allow-popups"
CHUNK = 4 * 1024 * 1024
WARM = 8_000_000  # bigger files are not prepared just because the pointer is over them
# Python's table misses some of these on some systems, and browsers are picky.
TYPES = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
         ".mkv": "video/x-matroska", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".flac": "audio/flac",
         ".opus": "audio/ogg", ".avif": "image/avif", ".webp": "image/webp", ".woff2": "font/woff2",
         ".md": "text/plain; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
         ".cjs": "text/javascript", ".css": "text/css", ".json": "application/json",
         ".svg": "image/svg+xml", ".wasm": "application/wasm", ".pdf": "application/pdf"}
MODULES = {"viewer3d.js", "picture.js", "drawing.js", "table.js"}  # these load parts of themselves later
PROBLEMS = {404: "This file isn't here any more. It may have been moved, renamed or deleted.",
            403: "peek doesn't answer at this address. Use the link from your terminal."}


FAVICON = ('<link rel="icon" href="data:image/svg+xml,'
           + quote('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" '
                   'fill="#0b7a5b"/><path d="M5 16s4-7 11-7 11 7 11 7-4 7-11 7S5 16 5 16z" fill="#fff"/>'
                   '<circle cx="16" cy="16" r="4" fill="#0b7a5b"/></svg>') + '">')


def version(path):
    """Changes whenever the file (or a sibling asset of HTML, or anything right in a folder) changes."""
    newest = path.stat().st_mtime_ns
    folder = path.is_dir()  # its page shows when each file was edited
    if folder or path.suffix.lower() in (".html", ".htm"):
        with os.scandir(path if folder else path.parent) as near:
            for entry in islice(near, 2000):
                if entry.name.endswith((".css", ".js")) or (folder and not secret(entry.name)):
                    try:
                        newest = max(newest, entry.stat().st_mtime_ns)
                    except OSError:
                        pass  # a broken link, or gone since
    return str(newest)


def renderers():
    """Everything that turns files into pages. Slow to load, so peek starts without it."""
    from . import render
    return render


@lru_cache(maxsize=None)
def asset(name, packed):
    data = ASSETS[name].read_bytes()
    if ASSETS[name].suffix == ".gz":
        return data if packed else gzip.decompress(data)
    return gzip.compress(data, 6) if packed else data


def send_part(handler, file, start, count):
    """Sends part of a file straight from disk where the system can. False if it
    could not send it all, and then the connection is of no more use."""
    end = start + count
    while start < end:
        if not handler.keep_going():
            return False
        n = handler.connection.sendfile(file, start, min(CHUNK, end - start))
        if not n:
            return False  # the file shrank
        handler.sent(n)
        start += n
    return True


class Handler(BaseHTTPRequestHandler):
    # Set per server by make_server.
    root: Path
    token: str
    trust: bool
    show_all: bool
    start_changes: bool
    secret: bytes
    cache: RenderCache
    prefs: dict
    hub: object  # sharing, see share.py
    warming = threading.Semaphore(1)

    hosts = ("127.0.0.1", "localhost", "[::1]")  # the names a browser may know this server by
    compress = False  # on this computer that only costs time
    server_version, sys_version = "peek", ""
    protocol_version = "HTTP/1.1"  # keep connections open between requests
    disable_nagle_algorithm = True  # and do not hold back small responses
    started = False

    def log_message(self, *args):
        pass

    def send_response(self, *args):
        self.started = True
        super().send_response(*args)

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def send_error(self, code, message=None, explain=None):
        """A plain page that also looks right in the dark."""
        text = message or PROBLEMS.get(code, "That didn't work. Go back and try again.")
        # In the app, look again now and then: the file may come back.
        again = ("<meta http-equiv=refresh content=2>"
                 if code == 404 and self.headers.get("Sec-Fetch-Dest") == "iframe" else "")
        if again and not message:
            text += " If it comes back, it opens here by itself."
        body = ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
                f"{again}<title>peek</title><style>:root{{color-scheme:light dark}}body{{font:17px/1.5 system-ui;"
                "display:grid;place-content:center;min-height:90vh;text-align:center;padding:24px}</style>"
                f"<p>{html.escape(text)}").encode()
        self.close_connection = True
        self.send_response(code)
        self.send_header("Connection", "close")
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Security-Policy", f"default-src 'none'; style-src 'unsafe-inline'; {SANDBOX}")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    @property
    def base(self):
        return f"http://127.0.0.1:{self.server.server_address[1]}/{self.token}/"

    def resolve(self, rel):
        """The real path of something inside the folder, or None."""
        if Path(rel).anchor:  # like C:/ or //server/share, which must not even be looked up
            return None
        try:
            path = (self.root / rel).resolve()
            if path != self.root and self.root not in path.parents:
                return None
            if any(secret(part) for part in (*Path(rel).parts, *path.relative_to(self.root).parts)):
                return None
            return path if path.exists() else None
        except (OSError, ValueError, RuntimeError):  # not a name at all, or links in a circle
            return None

    def send(self, body, ctype, csp=SANDBOX, cors=False, cache=False, packed=False, whole=False):
        if isinstance(body, str):
            body = body.encode("utf-8", "replace")
        if len(body) > 2000 and not packed and not whole and self.packs:
            body, packed = gzip.compress(body, 4), True
        self.send_response(200)
        if packed:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=86400" if cache else "no-store")
        if csp:
            self.send_header("Content-Security-Policy", csp)
        if cors:
            self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    @property
    def packs(self):
        return self.compress and "gzip" in self.headers.get("Accept-Encoding", "")

    def sign(self, folder_rel):
        return hmac.new(self.secret, folder_rel.encode("utf-8", "surrogateescape"),
                        hashlib.sha256).hexdigest()[:32]

    def data_url(self, folder):
        """A URL that scripts may read cross-origin, limited to one folder.

        Only rendered pages are given one. An HTML file being previewed cannot
        forge it, so it cannot use it to read your other files.
        """
        rel = folder.relative_to(self.root).as_posix()
        return f"{self.base}~peek/data/{self.sign(rel)}/{rel.encode('utf-8', 'surrogateescape').hex()}/"

    def send_file(self, path, csp=SANDBOX, cors=False, download=False):
        """Stream a file, honouring Range requests so video can seek."""
        with path.open("rb") as f:
            stat = os.fstat(f.fileno())
            size, tag = stat.st_size, f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
            start, end, status = 0, size - 1, 200
            match = re.fullmatch(r"bytes=(\d{0,18})-(\d{0,18})", self.headers.get("Range", ""))
            # A download that goes on after a break must not mix two versions of a file.
            if match and any(match.groups()) and self.headers.get("If-Range", tag) == tag:
                if match[1]:
                    start = int(match[1])
                    end = min(int(match[2]), size - 1) if match[2] else size - 1
                else:
                    start = max(size - int(match[2]), 0)
                if start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    return self.end_headers()
                status = 206
            self.send_response(status)
            ext = path.suffix.lower()
            self.send_header("Content-Type", TYPES.get(ext) or mimetypes.guess_type(path.name)[0]
                             or "application/octet-stream")
            self.send_header("Content-Length", str(max(end - start + 1, 0)))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("ETag", tag)
            if status == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Cache-Control", "no-store")
            if download:
                self.send_header("Content-Disposition",
                                 f"attachment; filename*=UTF-8''{quote(path.name, errors='surrogateescape')}")
            if csp:
                self.send_header("Content-Security-Policy", csp)
            if cors:
                self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            if not send_part(self, f, start, end - start + 1):
                self.close_connection = True

    def keep_going(self):
        return True

    def sent(self, n):
        """Called as a file goes out."""

    def bar(self, path):
        """Something above the page. Shared pages use it."""
        return ""

    def script(self, name, nonce="peek", **data):
        attrs = "".join(f' data-{k}="{html.escape(v)}"' for k, v in data.items())
        attrs += ' type="module"' if name in MODULES else ""
        return f'<script defer src="{self.base}~peek/{name}" nonce="{nonce}"{attrs}></script>'

    def style(self, name):
        return f'<link rel="stylesheet" href="{self.base}~peek/{name}">'

    def live_script(self, path, nonce="peek", **data):
        """Reloads the page on change and tells the tree which file is open."""
        rel = path.relative_to(self.root).as_posix()
        rel = "" if rel == "." else rel
        stat = path.stat()
        return self.script("page.js", nonce, rel=rel, version=version(path), edited=str(int(stat.st_mtime)),
                           size="" if path.is_dir() else media.human(stat.st_size),
                           api=f"{self.base}~peek/version?path={quote(rel, errors='surrogateescape')}", **data)

    def chunk_url(self, path):
        """Where a page gets the rest of a large file. Signed, like data_url."""
        rel = path.relative_to(self.root).as_posix()
        return (f"{self.base}~peek/chunk/{self.sign(chr(0) + rel)}/"
                f"{rel.encode('utf-8', 'surrogateescape').hex()}/")

    def page(self, path, preview, live=None):
        nonce = secrets.token_urlsafe(12)
        body = preview.body
        # The key proves to the app that a message is from one of our own pages,
        # not from an HTML file that is being previewed.
        data = {"kind": preview.kind, "key": self.sign("page")}
        if 'class="mermaid"' in body:
            data["mermaid"] = f"{self.base}~peek/mermaid.min.js"
        if 'data-copy="section"' in body:
            data["source"] = self.data_url(path.parent) + quote(path.name, errors="surrogateescape")
        if preview.stream:
            data["chunks"] = self.chunk_url(path)
        extra = "".join(self.script(name, nonce) for name in preview.scripts)
        # Decoders are WebAssembly, in background workers. Only pages that use one may run any.
        decoders = ("'wasm-unsafe-eval'; worker-src blob:" if preview.scripts else "")
        look = "".join(f' data-{k}="{str(self.prefs[k]).lower()}"' for k in ("theme", "font", "wide"))
        bar = self.bar(path)
        script = (live(nonce, **data) if live else self.live_script(path, nonce, **data))
        style = f'<style nonce="{nonce}">{preview.style}</style>' if preview.style else ""
        # Scripts go before the file's own content. After it, an unfinished tag
        # in the file could swallow them, nonce and all.
        doc = (f'<!doctype html><html{look} style="--size:{self.prefs["size"]}px" '
               f'class="{preview.kind}{" shared" if bar else ""}"><meta charset="utf-8">'
               f'<meta name="viewport" content="width=device-width,viewport-fit=cover">'
               f'<title>{html.escape(path.name)}</title>{FAVICON}{self.style("page.css")}'
               f'{style}{script}{extra}{bar}<main>{body}</main>')
        # Only our own scripts and style sheets work on rendered pages, never one
        # inside the file, so it is safe to let links open as ordinary tabs. (A
        # style sheet could read the signed addresses above and send them away.)
        own = f"{self.base}~peek/"
        self.send(doc, "text/html; charset=utf-8",
                  f"default-src 'none'; img-src * data: blob:; media-src *; font-src {own}; "
                  f"style-src 'unsafe-inline' {own}; style-src-elem 'nonce-{nonce}' {own}; "
                  f"style-src-attr 'unsafe-inline'; script-src 'nonce-{nonce}' {decoders}; "
                  f"connect-src {own} blob: data:; base-uri 'none'; form-action 'none'; "
                  f"frame-ancestors {self.base.rsplit('/', 2)[0]}; {SANDBOX} "
                  "allow-popups-to-escape-sandbox allow-downloads")

    def changes(self):
        """Uncommitted changes, without the files that are never served."""
        found = git.changes(self.root)
        if found is None:
            return None
        return {p: v for p, v in found.items() if not any(map(secret, p.split("/")))}

    def diff_page(self, rel):
        changes = self.changes()
        if changes is None:
            return self.send_error(404, "Not a git repository")
        digest = diffview.version(self.root, changes, rel)  # before rendering, never after
        body = diffview.render(self.root, changes, rel)
        api = f"{self.base}~peek/diffversion?path={quote(rel, errors='surrogateescape')}"
        self.page(Path(rel or "All changes"), Preview(body), lambda nonce, **data: self.script(
            "page.js", nonce, rel=rel, view="diff", version=digest, api=api, **data))

    def shell(self, path):
        """The app: tree on the left, preview of the selected file on the right."""
        nonce = secrets.token_urlsafe(12)
        rel = path.relative_to(self.root).as_posix()
        rel = "" if rel == "." else rel + "/"
        readme = next((p.name for p in sorted(path.iterdir())
                       if p.name.lower() == "readme.md" and p.is_file()), "")
        config = {"base": f"/{self.token}/", "folder": rel, "title": path.name or str(path),
                  "start": rel + readme, "changes": self.start_changes, "prefs": self.prefs,
                  "key": self.sign("page"), "root": str(self.root)}
        theme = self.prefs["theme"]
        doc = (f'<!doctype html><html lang="en" data-theme="{theme}"><meta charset="utf-8">'
               f'<meta name="viewport" content="width=device-width">'
               f'<title>{html.escape(config["title"])} · peek</title>{FAVICON}{self.style("app.css")}'
               f'<div id="root" data-config="{html.escape(json.dumps(config))}"></div>'
               f'<script type="module" src="{self.base}~peek/app.js" nonce="{nonce}"></script>')
        self.send(doc, "text/html; charset=utf-8",
                  f"default-src 'none'; style-src 'self'; img-src data:; "
                  f"font-src 'self'; script-src 'nonce-{nonce}'; connect-src 'self'; "
                  f"frame-src 'self' https: http:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")

    def tree(self, path, known):
        """Tree and git changes, or only their digest when the app has them already."""
        with ThreadPoolExecutor(2) as pool:
            changes = pool.submit(self.changes) if path == self.root else None
            nodes = build_tree(path, self.show_all)
            changes = changes.result() if changes else None
        data = json.dumps({"tree": nodes, "changes": None if changes is None else
                           [[p, changes[p][0]] for p in sorted(changes)]}, separators=(",", ":"))
        digest = hashlib.sha1(data.encode()).hexdigest()
        self.send(json.dumps({"digest": digest}) if digest == known else
                  f'{{"digest":"{digest}",{data[1:]}', "application/json")

    @staticmethod
    def is_asset(name):
        return name in ASSETS

    def internal(self, name, query):
        """URLs under ~peek/: assets, the tree and file versions."""
        if name in ASSETS:
            stored = ASSETS[name].suffix == ".gz" and "gzip" in self.headers.get("Accept-Encoding", "")
            packed = stored or (self.packs and not name.endswith(".woff2"))
            return self.send(asset(name, packed), ASSET_TYPES[Path(name).suffix], csp=None, cors=True, cache=True, packed=packed)
        if name.startswith("data/"):
            return self.data(name)
        if name.startswith("chunk/"):
            return self.chunk(name)
        if name == "share":
            return self.send(json.dumps(self.hub.state()), "application/json")
        rel = parse_qs(query, errors="surrogateescape").get("path", [""])[0]
        if name == "diff":
            return self.diff_page(rel)
        if name == "diffversion":
            return self.send(diffview.version(self.root, self.changes() or {}, rel), "text/plain",
                             cors=True)
        path = self.resolve(rel)
        if path and name == "version":
            return self.send(version(path), "text/plain", cors=True)
        if name == "version":  # the page may see that the file is gone, as when an editor saves
            self.send_response(404)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", "0")
            return self.end_headers()
        if path and name == "tree" and path.is_dir():
            return self.tree(path, parse_qs(query).get("known", [""])[0])
        if path and name == "warm" and path.is_file():  # the pointer is over this file
            small = path.suffix.lower() not in (".html", ".htm") and path.stat().st_size < WARM
            if small and self.warming.acquire(blocking=False):  # one at a time, or a click would wait
                try:
                    self.preview_of(path)
                finally:
                    self.warming.release()
            return self.send("", "text/plain")
        self.send_error(404)

    def data(self, name):
        """~peek/data/<signature>/<folder as hex>/<file inside that folder>"""
        try:
            _, signature, folder_hex, rest = name.split("/", 3)
            folder_rel = bytes.fromhex(folder_hex).decode("utf-8", "surrogateescape")
        except ValueError:
            return self.send_error(404)
        if not hmac.compare_digest(signature.encode(), self.sign(folder_rel).encode()):
            return self.send_error(404)
        folder = self.resolve(folder_rel)
        path = self.resolve(f"{folder_rel}/{unquote(rest, errors='surrogateescape')}")
        if not folder or not path or folder not in path.parents or not path.is_file():
            return self.send_error(404)
        self.send_file(path, cors=True)

    def chunk(self, name):
        """~peek/chunk/<signature>/<file as hex>/<number>"""
        try:
            _, signature, rel_hex, number = name.split("/")
            rel, n = bytes.fromhex(rel_hex).decode("utf-8", "surrogateescape"), int(number)
        except ValueError:
            return self.send_error(404)
        if not hmac.compare_digest(signature.encode(), self.sign(chr(0) + rel).encode()):
            return self.send_error(404)
        path = self.resolve(rel)
        preview = self.preview_of(path) if path and path.is_file() and n >= 0 else None
        if not preview or not preview.stream:
            return self.send_error(404)
        # An empty chunk means the end.
        self.send(preview.stream.get(n) or "", "text/html; charset=utf-8", cors=True)

    def preview_of(self, path):
        return self.cache.get(path, lambda: self.render(path) or Preview("", "file"))

    def render(self, path):
        """The Preview of a file, or None to send the file itself."""
        ext = path.suffix.lower()
        ours = renderers()
        if ext in ours.RENDERERS:
            return ours.RENDERERS[ext](path)
        ctx = media.Ctx(path, self.data_url(path.parent))
        problem = damage = ""
        for kind in media.kinds(path):
            try:
                preview = kind(ctx)
                if damage and preview.body.startswith("<article"):  # say why this is only second best
                    preview.body = preview.body.replace(">", f'><p class="problem">Couldn\'t preview this fully: {html.escape(damage)}</p>', 1)
                return preview
            except media.Unfit as e:  # not what its name says, or too large
                problem = problem or str(e)
            except Exception as e:  # damaged or unusual
                damage = damage or str(e) or type(e).__name__
                problem = problem or damage
        if ext == ".pdf" or media.is_pdf(path):
            return None
        return ours.render_code(path) or media.render_binary(ctx, problem)  # code is e.g. JSON with comments

    @property
    def opened(self):
        """A page being opened gets a preview; an <img>, <link> or <script> gets raw bytes."""
        return self.headers.get("Sec-Fetch-Dest", "document") in ("document", "iframe")

    def redirect(self, url):
        self.send_response(301)
        self.send_header("Location", url)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def preview(self, url, path):
        ext = path.suffix.lower()
        if path.is_dir():
            if not url.path.endswith("/"):
                return self.redirect(url.path + "/")
            if self.headers.get("Sec-Fetch-Dest", "document") == "document":
                return self.shell(path)
            return self.page(path, renderers().render_dir(path, path == self.root))
        query = parse_qs(url.query)
        download = "download" in query
        if self.opened and "raw" not in query and "inside" not in query and not download:
            if ext in (".html", ".htm"):
                return self.send(path.read_bytes() + self.live_script(path).encode(),
                                 "text/html; charset=utf-8", None if self.trust else SANDBOX)
            preview = self.preview_of(path)
            if preview.kind != "file":
                return self.page(path, preview)
        if "inside" in query:
            return self.inside(path, query["inside"][0])
        # Chrome's PDF viewer refuses to run inside a sandbox.
        self.send_file(path, None if ext == ".pdf" or self.trust else SANDBOX, download=download)

    def inside(self, path, place):
        """A picture that is part of another file, such as a page of a comic."""
        from .pictures import read
        try:
            found = read(path, place)
        except (KeyError, ValueError, RuntimeError, zipfile.BadZipFile, NotImplementedError):
            found = None
        if not found:
            return self.send_error(404)
        self.send(found[1], found[0], whole=True)  # pictures are packed already

    def do_POST(self):
        """Requests from the app itself. Pages in the preview have no such origin."""
        self.started, self.close_connection = False, True
        length = self.headers.get("Content-Length", "")
        actions = {f"/{self.token}/~peek/prefs": self.save_prefs, f"/{self.token}/~peek/share": self.act}
        if (self.path not in actions or not length.isdigit() or int(length) > 4096
                or self.foreign() or self.headers.get("Origin") != f"http://{self.headers.get('Host')}"):
            return self.send_error(404)
        try:
            data = json.loads(self.rfile.read(int(length)))
        except ValueError:
            return self.send_error(400)
        actions[self.path](data)

    def save_prefs(self, data):
        self.prefs.update(preferences.clean(data))
        preferences.save(self.prefs)
        self.send("", "text/plain")

    def act(self, data):
        from .share import act
        try:
            result = act(self.hub, self.resolve, data)
        except (OSError, ValueError, KeyError, TypeError) as e:
            result = {"error": str(e) or "That didn't work"}
        self.send(json.dumps(result), "application/json")

    def foreign(self):
        """True when the browser thinks it talks to some other site. That is how a
        web page gets around the rule that sites cannot read each other."""
        host = re.sub(r":\d*$", "", self.headers.get("Host", "")).lower()
        return bool(self.hosts and host and host not in self.hosts)

    def do_GET(self):
        self.started = False
        try:
            if self.foreign():
                return self.send_error(403)
            url = urlsplit(self.path)
            _, token, rel = (url.path.split("/", 2) + ["", ""])[:3]
            self.answer(url, token, rel)
        except (ConnectionError, TimeoutError):
            self.close_connection = True  # the browser gave up on this request
        except Exception as e:
            if not isinstance(e, OSError):
                print(f"peek: {type(e).__name__} at {self.path.split('?')[0][-80:]!r}: {e}", file=sys.stderr)
            if self.started:  # too late for an error page
                self.close_connection = True
            else:
                self.send_error(500, "Couldn't read this file. Check that you are allowed to open it, then try again.")

    def answer(self, url, token, rel):
        if not secrets.compare_digest(token.encode(), self.token.encode()):
            return self.send_error(404, "This link is from an earlier run of peek. Use the newest one from your terminal.")
        if rel.startswith("~peek/"):
            return self.internal(rel[len("~peek/"):], url.query)
        path = self.resolve(unquote(rel, errors="surrogateescape"))
        if not path:
            return self.send_error(404)
        self.preview(url, path)


class LazyHub:
    """Loads sharing the first time it is used, so peek itself starts sooner."""

    def __init__(self, *args):
        self._args, self._hub, self._lock = args, None, threading.Lock()

    def __getattr__(self, name):
        if name == "close" and not self._hub:
            return lambda: None
        with self._lock:
            if not self._hub:
                from .share import Hub
                self._hub = Hub(*self._args)
        return getattr(self._hub, name)


def make_server(target, port=0, trust=False, show_all=False, start_changes=False):
    target = Path(target).resolve()
    root = target if target.is_dir() else target.parent
    handler = type("BoundHandler", (Handler,), {
        "root": root, "token": secrets.token_urlsafe(12),
        "trust": trust, "show_all": show_all, "start_changes": start_changes,
        "secret": secrets.token_bytes(32), "cache": RenderCache(), "prefs": preferences.load(),
        "hub": LazyHub(show_all)})
    server = Server(("127.0.0.1", port), handler)
    rel = "" if target.is_dir() else quote(target.name, errors="surrogateescape")
    return server, f"http://127.0.0.1:{server.server_address[1]}/{handler.token}/{rel}"
