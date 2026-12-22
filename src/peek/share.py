"""Sharing files with phones and computers on the same network.

The preview server only listens on this computer. Sharing starts a second
server that the network can reach. It knows nothing but the shared items, each
behind its own random link, and stops when nothing is shared any more."""
import bisect
import hmac
import html
import json
import os
import re
import secrets
import socketserver
import threading
import time
from http.server import ThreadingHTTPServer
from itertools import accumulate
from urllib.parse import parse_qs, quote, unquote, urlsplit

import segno

from . import media, net
from . import prefs as preferences
from .archive import Zip
from .cache import RenderCache
from .receive import Progress
from .render import render_dir
from .server import Handler, send_part
from .tree import list_files

PORT = 47470  # tried first, so links and firewall rules can stay the same
ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # easy to type from another screen
SMALL = 128 * 1024


def new_id(length=10):
    return "".join(secrets.choice(ALPHABET) for _ in range(length))


def qr_rows(text):
    """The code as rows of 0 and 1, with the quiet border scanners need."""
    return ["".join(map(str, row)) for row in segno.make(text, error="m", micro=False).matrix_iter(border=3)]


class Share:
    def __init__(self, path, show_all=False):
        self.path, self.show_all = path, show_all
        self.folder = path.is_dir()
        self.root = path if self.folder else path.parent
        self.name = path.name or "files"
        self.token = new_id()
        self.secret = secrets.token_bytes(32)
        self.stopped = False
        self._caches, self._snapshots = {}, {}
        self._scan, self._scanned = None, 0.0
        self._lock = threading.Lock()

    def files(self):
        """{relative path: (size, modified)}, at most a few seconds old."""
        with self._lock:
            if self._scan is None or time.monotonic() - self._scanned > 3:
                if self.folder:
                    self._scan = list_files(self.root, self.show_all)
                else:
                    stat = self.path.stat()
                    self._scan = {self.path.name: (stat.st_size, stat.st_mtime)}
                self._scanned = time.monotonic()
            return self._scan

    def cache(self, base):
        with self._lock:  # pages contain the address they were asked for at
            if len(self._caches) > 8:
                self._caches.clear()
            return self._caches.setdefault(base, RenderCache())

    def snapshot(self):
        """Fixes the list of files for one transfer."""
        files = [(rel, *info) for rel, info in self.files().items()]
        starts = [0, *accumulate(f[1] for f in files)]
        with self._lock:
            ident = max(self._snapshots, default=0) + 1
            self._snapshots[ident] = (files, starts)
            for old in sorted(self._snapshots)[:-20]:
                del self._snapshots[old]
        return ident, files, starts[-1]

    def snapshot_of(self, ident):
        with self._lock:
            return self._snapshots.get(ident)


class Transfer:
    """Something on its way out: to a browser, or to another peek."""

    def __init__(self, share, ip, device, title, total):
        self.id, self.share, self.ip, self.device, self.title = new_id(6), share, ip, device, title
        self.progress = Progress(total)
        self.status, self.snapshot = "running", None
        self.stopped = False

    def add(self, n):
        self.progress.add(n)
        if self.progress.done >= self.progress.total and self.status == "running":
            self.progress.finish()
            self.status = "done"

    def info(self):
        p = self.progress
        if self.status == "running" and not p.ended and time.monotonic() - p.samples[-1][0] > 45:
            self.status = "failed"  # the other side went away
        return {"id": self.id, "share": self.share.token, "device": self.device,
                "title": self.title, "status": self.status, "done": p.done, "total": p.total,
                "speed": round(p.speed())}


def device_name(agent):
    for name in ("iPhone", "iPad", "Android", "Windows", "Macintosh", "Linux"):
        if name in agent:
            return {"Macintosh": "Mac", "Android": "Android device"}.get(name, name)
    return "Browser"


class Server(ThreadingHTTPServer):
    request_queue_size = 128

    def server_bind(self):
        socketserver.TCPServer.server_bind(self)  # HTTPServer adds a slow name lookup here
        self.server_name, self.server_port = self.server_address[:2]


class ShareHandler(Handler):
    """The preview server's pages, limited to what is shared."""
    hub = None
    share = None
    transfer = None
    trust = False
    start_changes = False
    token = ""
    prefs = preferences.DEFAULTS
    timeout = 300  # a paused download may take this long to go on

    @property
    def base(self):
        ip, port = self.connection.getsockname()[:2]
        return f"http://{ip}:{port}/{self.token}/"

    @property
    def cache(self):
        return self.share.cache(self.base)

    @property
    def opened(self):
        # Browsers leave out Sec-Fetch-Dest on plain http from another computer.
        return "text/html" in self.headers.get("Accept", "")

    def resolve(self, rel):
        path = super().resolve(rel)
        if path is None:
            return None
        inside = path.relative_to(self.root).as_posix()
        if path.is_dir():
            if not self.share.folder:
                return path if path == self.root else None
            start = "" if inside == "." else inside + "/"
            return path if not start or any(f.startswith(start) for f in self.share.files()) else None
        return path if inside in self.share.files() else None

    def live_script(self, path, nonce="peek", **data):
        return super().live_script(path, nonce, every="2000", **data)

    def bar(self, path):
        """Name, size and download button, above every shared page."""
        files = self.share.files()
        if path.is_dir():
            start = "" if path == self.root else path.relative_to(self.root).as_posix() + "/"
            sizes = [size for rel, (size, _) in files.items() if rel.startswith(start)]
            count = f"{len(sizes):,} file{'' if len(sizes) == 1 else 's'}, "
            size, link, label = sum(sizes), "?zip=1", "Download all"
        else:
            count, size = "", files[path.relative_to(self.root).as_posix()][0]
            link, label = quote(path.name, errors="replace") + "?download=1", "Download"
        up = "" if path == self.root or not self.share.folder else (
            f'<a class="up" href="{"../" if path.is_dir() else "./"}" aria-label="Back to the folder"></a>')
        return (f'<header class="sharebar">{up}<div><b>{html.escape(path.name)}</b>'
                f'<small>{count}{media.human(size)}</small></div>'
                f'<a class="download" href="{link}">{label}</a></header>')

    def do_POST(self):
        """Nothing here takes requests that change something; those are for the app only."""
        self.close_connection = True
        self.send_error(404)

    def do_GET(self):
        self.started, self.transfer = False, None
        url = urlsplit(self.path)
        _, token, rel = (url.path.split("/", 2) + ["", ""])[:3]
        share = self.hub.share_for(token)
        if not share:
            return self.gone()
        self.share, self.token, self.root = share, share.token, share.root
        self.secret, self.show_all = share.secret, share.show_all
        try:
            if rel == "~peek/manifest":
                return self.manifest()
            if rel == "~peek/stream":
                return self.stream(url.query)
            if rel.startswith("~peek/"):
                name = rel[len("~peek/"):]
                allowed = name == "version" or name.startswith(("data/", "chunk/")) or self.is_asset(name)
                return self.internal(name, url.query) if allowed else self.send_error(404)
            if not rel and not share.folder:
                return self.redirect(f"/{self.token}/{quote(share.path.name, errors='replace')}")
            path = self.resolve(unquote(rel))
            if not path or (path.is_dir() and not share.folder):
                return self.send_error(404, "Not found")
            query = parse_qs(url.query)
            if path.is_dir() and "zip" in query:
                return self.zip(path)
            if "download" in query:
                self.transfer = self.hub.start(self, path.name, path.stat().st_size)
            self.preview(url, path)
        except ConnectionError:
            self.close_connection = True
        except OSError:
            if self.started:
                self.close_connection = True
            else:
                self.send_error(500, "Could not read file")

    def shell(self, path):
        files = self.share.files()
        start = "" if path == self.root else path.relative_to(self.root).as_posix() + "/"
        names = {f[len(start):].split("/")[0] for f in files if f.startswith(start)}
        self.page(path, render_dir(path, True, names))

    def gone(self):
        body = ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
                "<title>Not shared</title><style>:root{color-scheme:light dark}body{font:18px/1.5 system-ui;"
                "display:grid;place-content:center;min-height:90vh;text-align:center;padding:24px}</style>"
                "<p>Nothing is shared at this link any more.<br>Ask for a new one.").encode()
        self.send_response(404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def keep_going(self):
        return not self.share.stopped and not (self.transfer and self.transfer.stopped)

    def sent(self, n):
        if self.transfer:
            self.transfer.add(n)

    def zip(self, folder):
        start = "" if folder == self.root else folder.relative_to(self.root).as_posix() + "/"
        archive = Zip([(f"{folder.name}/{rel[len(start):]}", os.path.join(self.root, rel), size, modified)
                       for rel, (size, modified) in self.share.files().items() if rel.startswith(start)])
        self.transfer = self.hub.start(self, folder.name + ".zip", archive.size)
        self.send_response(200)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Length", str(archive.size))
        self.send_header("Content-Disposition",
                         f"attachment; filename*=UTF-8''{quote(folder.name, errors='replace')}.zip")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

        def write(data):
            self.wfile.write(data)
            self.sent(len(data))

        if not archive.send(write, lambda f, at, n: send_part(self, f, at, n)):
            self.close_connection = True

    def manifest(self):
        ident, files, total = self.share.snapshot()
        self.hub.expect(self, ident, total)
        self.send(json.dumps({"name": self.share.name, "folder": self.share.folder, "id": ident,
                              "files": files}), "application/json", csp=None)

    def stream(self, query):
        """Part of all the files laid end to end, as listed in the manifest."""
        ident = parse_qs(query).get("id", [""])[0]
        snapshot = self.share.snapshot_of(int(ident)) if ident.isdigit() else None
        wanted = re.fullmatch(r"bytes=(\d+)-(\d+)", self.headers.get("Range", ""))
        if not snapshot or not wanted:
            return self.send_error(404)
        (files, starts), at, end = snapshot, int(wanted[1]), int(wanted[2]) + 1
        if not at < end <= starts[-1]:
            return self.send_error(416)
        self.transfer = self.hub.expected(self, int(ident))
        self.send_response(206)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(end - at))
        self.send_header("Content-Range", f"bytes {at}-{end - 1}/{starts[-1]}")
        self.end_headers()
        root = str(self.root)
        i, small = bisect.bisect_right(starts, at) - 1, bytearray()

        def flush():
            self.wfile.write(small)
            self.sent(len(small))
            small.clear()

        while at < end:
            rel, size, modified = files[i]
            path = os.path.join(root, rel)
            stop = min(end, starts[i + 1])
            if at < stop:
                with open(path, "rb", buffering=0) as f:
                    stat = os.fstat(f.fileno())
                    if (stat.st_size, stat.st_mtime) != (size, modified) or not self.keep_going():
                        self.close_connection = True  # changed since the list was made
                        return
                    if stop - at <= SMALL:  # many tiny files fill whole packets together
                        f.seek(at - starts[i])
                        small += f.read(stop - at)
                        if len(small) >= 1 << 20:
                            flush()
                    else:
                        flush()
                        if not send_part(self, f, at - starts[i], stop - at):
                            self.close_connection = True
                            return
                at = stop
            i += 1
        flush()


class Hub:
    """Everything shared by this peek, and who is downloading it."""

    def __init__(self, show_all=False):
        self.show_all = show_all
        self.shares, self.transfers = {}, []
        self._server = None
        self._lock = threading.RLock()

    # The server that the network can reach

    def _open(self):
        with self._lock:
            if not self._server:
                handler = type("BoundShare", (ShareHandler,), {"hub": self})
                host = os.environ.get("PEEK_ADDRESS", "0.0.0.0")
                try:
                    self._server = Server((host, PORT), handler)
                except OSError:
                    self._server = Server((host, 0), handler)
                threading.Thread(target=self._server.serve_forever, args=(0.1,), daemon=True).start()
            return self._server.server_address[1]

    def _close_if_idle(self):
        with self._lock:
            if self._server and not self.shares:
                server, self._server = self._server, None
                server.shutdown()
                server.server_close()

    def close(self):
        for token in list(self.shares):
            self.stop(token)

    # Shares

    def share_for(self, token):
        with self._lock:
            shares = list(self.shares.values())
        return next((s for s in shares if hmac.compare_digest(s.token.encode(), token.encode())), None)

    def start_share(self, path):
        with self._lock:
            share = next((s for s in self.shares.values() if s.path == path), None)
            if not share:
                share = Share(path, self.show_all)
                share.files()  # fails now rather than on the phone
                self._open()
                self.shares[share.token] = share
        return share

    def links(self, share):
        port = self._open()
        links = [f"http://{ip}:{port}/{share.token}/" for ip in net.addresses()]
        return [{"url": link, "qr": qr_rows(link)} for link in links]

    def stop(self, token):
        with self._lock:
            share = self.shares.pop(token, None)
        if share:
            share.stopped = True
            for t in self.transfers:
                if t.share is share and t.status == "running":
                    t.status = "stopped"
                    t.progress.finish()
        self._close_if_idle()

    def share_info(self, share):
        files = share.files()
        return {"id": share.token, "name": share.name, "path": str(share.path), "folder": share.folder,
                "all": share.show_all, "count": len(files), "size": sum(size for size, _ in files.values())}

    # Files going out

    def _remember(self, transfer):
        with self._lock:
            self.transfers.append(transfer)
            finished = [t for t in self.transfers if t.status != "running"]
            for old in finished[:-12]:
                self.transfers.remove(old)
        return transfer

    def start(self, handler, title, total):
        """A browser began a download. One that it resumes stays the same transfer."""
        ip = handler.client_address[0]
        device = device_name(handler.headers.get("User-Agent", ""))
        if handler.headers.get("Range", "bytes=0-") not in ("bytes=0-", ""):
            for t in reversed(self.transfers):
                if (t.ip, t.title, t.share) == (ip, title, handler.share):
                    return t
        return self._remember(Transfer(handler.share, ip, device, title, total))

    def expect(self, handler, ident, total):
        """Another peek fetched the file list, so the files are next."""
        device = handler.headers.get("X-Peek", "")[:60]
        transfer = self._remember(Transfer(handler.share, handler.client_address[0],
                                           device if len(device) > 1 else "A computer",
                                           handler.share.name, total))
        transfer.snapshot = ident
        if not total:
            transfer.add(0)

    def expected(self, handler, ident):
        return next((t for t in reversed(self.transfers)
                     if t.snapshot == ident and t.share is handler.share), None)

    def cancel(self, ident):
        for t in self.transfers:
            if t.id == ident and t.status == "running":
                t.stopped, t.status = True, "stopped"
                t.progress.finish()

    def state(self):
        with self._lock:
            shares, transfers = list(self.shares.values()), list(self.transfers)
        return {"shares": [{"id": s.token, "name": s.name, "folder": s.folder} for s in shares],
                "transfers": [t.info() for t in reversed(transfers)]}


def act(hub, resolve, data):
    """One request from the app. resolve turns a path in the tree into a real one."""
    action = data["action"]
    if action == "start":
        path = resolve(str(data["path"]))
        if not path:
            raise ValueError("This file does not exist any more")
        share = hub.start_share(path)
        return {**hub.share_info(share), "links": hub.links(share)}
    if action == "stop":
        hub.stop(str(data["id"]))
    elif action == "cancel":
        hub.cancel(str(data["id"]))
    else:
        raise ValueError("Unknown action")
    return hub.state()
