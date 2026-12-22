"""A small local web server. Every URL starts with a random token."""
import hashlib
import hmac
import os
import re
import html
import json
import mimetypes
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

from pygments.formatters import HtmlFormatter

from . import diffview, git, media
from .render import RENDERERS, render_code, render_dir
from .tree import BLOCKED, build_tree

STATIC = Path(__file__).parent / "static"
ASSETS = {p.name: p for p in STATIC.rglob("*") if p.suffix in (".css", ".js")}
SANDBOX = "sandbox allow-scripts allow-popups"
CHUNK = 256 * 1024
# Python's table misses some of these on some systems, and browsers are picky.
TYPES = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
         ".mkv": "video/x-matroska", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".flac": "audio/flac",
         ".opus": "audio/ogg", ".avif": "image/avif", ".webp": "image/webp", ".woff2": "font/woff2",
         ".md": "text/plain; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript"}
# Pages that fill the window instead of reading like a document.
FULL = ('class="stage', 'class="player')
HIGHLIGHT_CSS = (
    HtmlFormatter(style="default").get_style_defs(".highlight")
    + "@media(prefers-color-scheme:dark){"
    + HtmlFormatter(style="github-dark").get_style_defs(".highlight") + "}")


def version(path):
    """Changes whenever the file (or, for HTML, a sibling asset) changes."""
    files = [path]
    if path.suffix.lower() in (".html", ".htm"):
        files += [p for p in path.parent.iterdir() if p.suffix in (".css", ".js")]
    return str(max(p.stat().st_mtime_ns for p in files))


class Handler(BaseHTTPRequestHandler):
    # Set per server by make_server.
    root: Path
    token: str
    trust: bool
    show_all: bool
    start_changes: bool
    secret: bytes

    def log_message(self, *args):
        pass

    @property
    def base(self):
        return f"http://127.0.0.1:{self.server.server_address[1]}/{self.token}/"

    def resolve(self, rel):
        path = (self.root / rel).resolve()
        if path != self.root and self.root not in path.parents:
            return None
        if BLOCKED & set(path.relative_to(self.root).parts):
            return None
        return path if path.exists() else None

    def send(self, body, ctype, csp=SANDBOX, cors=False, cache=False):
        if isinstance(body, str):
            body = body.encode("utf-8", "replace")
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=86400" if cache else "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        if csp:
            self.send_header("Content-Security-Policy", csp)
        if cors:
            self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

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
            size = os.fstat(f.fileno()).st_size
            start, end, status = 0, size - 1, 200
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
            if match and any(match.groups()):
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
            if status == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            if download:
                self.send_header("Content-Disposition",
                                 f"attachment; filename*=UTF-8''{quote(path.name, errors='replace')}")
            if csp:
                self.send_header("Content-Security-Policy", csp)
            if cors:
                self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(CHUNK, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def script(self, name, nonce="peek", **data):
        attrs = "".join(f' data-{k}="{html.escape(v)}"' for k, v in data.items())
        return f'<script src="{self.base}~peek/{name}" nonce="{nonce}"{attrs}></script>'

    def style(self, name):
        return f'<link rel="stylesheet" href="{self.base}~peek/{name}">'

    def live_script(self, path, nonce="peek"):
        """Reloads the page on change and tells the tree which file is open."""
        rel = path.relative_to(self.root).as_posix()
        rel = "" if rel == "." else rel
        return self.script("page.js", nonce, rel=rel, version=version(path),
                           api=f"{self.base}~peek/version?path={quote(rel)}")

    def page(self, path, body, live=None):
        nonce = secrets.token_urlsafe(12)
        diagrams = self.script("mermaid.min.js", nonce) if 'class="mermaid"' in body else ""
        extra = self.script("viewer3d.js", nonce) if 'id="stage3d"' in body else ""
        extra += self.script("viewers.js", nonce) if any(m in body for m in FULL) else ""
        full = ' class="full"' if any(body.startswith("<div " + m) for m in FULL) else ""
        doc = (f'<!doctype html><html{full}><meta charset="utf-8">'
               f'<meta name="viewport" content="width=device-width">'
               f'<title>{html.escape(path.name)}</title>'
               f'{self.style("github-markdown.css")}{self.style("highlight.css")}'
               f'{self.style("page.css")}<main>{body}</main>'
               f'{diagrams}{extra}{live(nonce) if live else self.live_script(path, nonce)}')
        # Only our own scripts run on rendered pages, never one inside the file.
        self.send(doc, "text/html; charset=utf-8",
                  f"default-src 'none'; img-src * data: blob:; media-src *; font-src {self.base}~peek/; "
                  f"style-src 'unsafe-inline' {self.base}~peek/; "
                  f"script-src 'nonce-{nonce}'; connect-src {self.base}~peek/ blob: data:; {SANDBOX}")

    def changes(self):
        """Uncommitted changes, without the files that are never served."""
        found = git.changes(self.root)
        if found is None:
            return None
        return {p: v for p, v in found.items() if not BLOCKED & set(p.split("/"))}

    def diff_page(self, rel):
        changes = self.changes()
        if changes is None:
            return self.send_error(404, "Not a git repository")
        body = diffview.render(self.root, changes, rel)
        digest = hashlib.sha1(body.encode("utf-8", "replace")).hexdigest()
        api = f"{self.base}~peek/diffversion?path={quote(rel)}"
        self.page(Path(rel or "All changes"), body, lambda nonce: self.script(
            "page.js", nonce, rel=rel, view="diff", version=digest, api=api))

    def shell(self, path):
        """Tree on the left, preview of the selected file on the right."""
        nonce = secrets.token_urlsafe(12)
        rel = path.relative_to(self.root).as_posix()
        prefix = f"/{self.token}/" + ("" if rel == "." else quote(rel) + "/")
        readme = next((p.name for p in sorted(path.iterdir())
                       if p.name.lower() == "readme.md" and p.is_file()), "")
        doc = (STATIC / "shell.html").read_text("utf-8")
        for key, value in {
            "title": html.escape(path.name or str(path)),
            "style": self.style("shell.css"),
            "start": prefix + quote(readme),
            "script": self.script("shell.js", nonce, prefix=prefix,
                                  tree=f"/{self.token}/~peek/tree?path={quote(rel)}",
                                  diff=f"/{self.token}/~peek/diff?path=",
                                  start="changes" if self.start_changes else ""),
        }.items():
            doc = doc.replace("{{%s}}" % key, value)
        self.send(doc, "text/html; charset=utf-8",
                  f"default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data:; "
                  f"script-src 'nonce-{nonce}'; connect-src 'self'; frame-src 'self' https: http:")

    def internal(self, name, query):
        """URLs under ~peek/: assets, the tree and file versions."""
        if name == "highlight.css":
            return self.send(HIGHLIGHT_CSS, "text/css", csp=None)
        if name in ASSETS:
            ctype = "text/css" if name.endswith(".css") else "text/javascript"
            return self.send(ASSETS[name].read_bytes(), ctype + "; charset=utf-8", csp=None,
                             cache=True)
        if name.startswith("data/"):
            return self.data(name)
        rel = parse_qs(query).get("path", [""])[0]
        if name == "diff":
            return self.diff_page(rel)
        if name == "diffversion":
            body = diffview.render(self.root, self.changes() or {}, rel)
            digest = hashlib.sha1(body.encode("utf-8", "replace")).hexdigest()
            return self.send(digest, "text/plain", cors=True)
        path = self.resolve(rel)
        if path and name == "version":
            return self.send(version(path), "text/plain", cors=True)
        if path and name == "tree" and path.is_dir():
            rel = path.relative_to(self.root).as_posix()
            prefix = f"/{self.token}/" + ("" if rel == "." else quote(rel) + "/")
            changes = self.changes() if path == self.root else None
            data = {"tree": build_tree(path, prefix, self.show_all, changes),
                    "changes": None if changes is None else
                    [[p, changes[p][0]] for p in sorted(changes)]}
            return self.send(json.dumps(data), "application/json")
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
        path = self.resolve(f"{folder_rel}/{unquote(rest)}")
        if not folder or not path or folder not in path.parents or not path.is_file():
            return self.send_error(404)
        self.send_file(path, cors=True)

    def render(self, path):
        """The preview page body for a file, or None to send the file itself."""
        ext = path.suffix.lower()
        if ext in RENDERERS:
            return RENDERERS[ext](path)
        renderer = media.RENDERERS.get(ext)
        ctx = media.Ctx(path, self.data_url(path.parent))
        if renderer:
            if renderer in media.SIZE_LIMITED and path.stat().st_size > media.MAX_DOC:
                return media.render_binary(ctx)
            try:
                return renderer(ctx)
            except Exception as e:  # a damaged or unusual file
                if renderer is media.render_json:
                    return render_code(path)  # e.g. JSON with comments
                return (f'<p>Could not preview this file: {html.escape(str(e))}</p>'
                        + media.render_binary(ctx))
        if ext == ".pdf":
            return None
        return render_code(path) or media.render_binary(ctx)

    def preview(self, url, path):
        # A page being opened gets a preview; an <img>, <link> or <script> gets raw bytes.
        dest = self.headers.get("Sec-Fetch-Dest", "document")
        opened = dest in ("document", "iframe")
        ext = path.suffix.lower()
        if path.is_dir():
            if not url.path.endswith("/"):
                self.send_response(301)
                self.send_header("Location", url.path + "/")
                return self.end_headers()
            if dest == "document":
                return self.shell(path)
            return self.page(path, render_dir(path))
        query = parse_qs(url.query)
        download = "download" in query
        if opened and "raw" not in query and not download:
            if ext in (".html", ".htm"):
                return self.send(path.read_bytes() + self.live_script(path).encode(),
                                 "text/html; charset=utf-8", None if self.trust else SANDBOX)
            body = self.render(path)
            if body is not None:
                return self.page(path, body)
        # Chrome's PDF viewer refuses to run inside a sandbox.
        self.send_file(path, None if ext == ".pdf" or self.trust else SANDBOX, download=download)

    def do_GET(self):
        url = urlsplit(self.path)
        _, token, rel = (url.path.split("/", 2) + ["", ""])[:3]
        if not secrets.compare_digest(token.encode(), self.token.encode()):
            return self.send_error(404)
        try:
            if rel.startswith("~peek/"):
                return self.internal(rel[len("~peek/"):], url.query)
            path = self.resolve(unquote(rel))
            if not path:
                return self.send_error(404, "Not found")
            self.preview(url, path)
        except ConnectionError:
            pass  # the browser gave up on this request
        except OSError:
            self.send_error(500, "Could not read file")


def make_server(target, port=0, trust=False, show_all=False, start_changes=False):
    target = Path(target).resolve()
    root = target if target.is_dir() else target.parent
    handler = type("BoundHandler", (Handler,), {
        "root": root, "token": secrets.token_urlsafe(12),
        "trust": trust, "show_all": show_all, "start_changes": start_changes,
        "secret": secrets.token_bytes(32)})
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    rel = "" if target.is_dir() else quote(target.name)
    return server, f"http://127.0.0.1:{server.server_address[1]}/{handler.token}/{rel}"
