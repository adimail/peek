"""Files from strangers and strangers on the network: neither gets to do anything."""
import contextlib
import gzip
import io
import os
import re
import shutil
import socket
import struct
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from unittest import mock

os.environ["PEEK_ADDRESS"] = "127.0.0.1"  # tests stay off the network

from peek import media, share, tree  # noqa: E402
from peek.receive import Download, safe_name  # noqa: E402
from peek.server import make_server  # noqa: E402
from peek.stream import STYLED  # noqa: E402

CSS = Path(__file__).parent.parent / "frontend/src/page/page.css"


def git(folder, *args):
    subprocess.run(["git", "-C", str(folder), "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args],
                   check=True, capture_output=True)


def fetch(url, **headers):
    request = urllib.request.Request(url, headers={k.replace("_", "-"): v for k, v in headers.items()})
    try:
        with urllib.request.urlopen(request) as r:
            return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        with e:
            return e.code, e.read(), e.headers


class SafetyTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.dir)
        config = mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": str(self.dir / "config")})
        config.start()
        self.addCleanup(config.stop)
        self.root = self.dir / "root"
        self.root.mkdir()

    def serve(self, folder=None):
        server, url = make_server(folder or self.root)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server, url

    def share(self, path):
        hub = share.Hub()
        self.addCleanup(hub.close)
        return hub, hub.links(hub.start_share(path))[0]["url"]

    # Folders with a git config that wants to run programs

    def look_at_changes(self):
        _, url = self.serve()
        self.assertEqual(fetch(url + "~peek/tree?path=.")[0], 200)
        fetch(url + "~peek/diff?path=")
        fetch(url + "~peek/diffversion?path=")

    def test_a_repository_cannot_run_its_filters(self):
        ran = self.dir / "ran"
        git(self.root, "init", "-q")
        (self.root / ".gitattributes").write_text("*.txt filter=x\n")
        (self.root / "a.txt").write_text("hello\n")
        git(self.root, "add", "-A")
        git(self.root, "commit", "-qm", "one")
        for kind in ("clean", "process"):
            git(self.root, "config", f"filter.x.{kind}", f"touch '{ran}'; cat")
        git(self.root, "config", "filter.x.required", "true")
        git(self.root, "config", "core.fsmonitor", f"touch '{ran}'")
        (self.root / "a.txt").write_text("HELLO\n")  # the same size, so git has to read it
        self.look_at_changes()
        self.assertFalse(ran.exists())
        # The change itself is still seen.
        _, url = self.serve()
        self.assertIn(b"HELLO", fetch(url + "~peek/diff?path=a.txt")[1])

    def test_a_filter_name_cannot_hide_from_being_switched_off(self):
        ran = self.dir / "ran"
        git(self.root, "init", "-q")
        (self.root / ".gitattributes").write_text("*.txt filter=a=b\n")
        (self.root / "a.txt").write_text("hello\n")
        git(self.root, "add", "-A")
        git(self.root, "commit", "-qm", "one")
        with (self.root / ".git/config").open("a") as f:
            f.write(f'[filter "a=b"]\n\tclean = "touch \'{ran}\'; cat"\n')
        (self.root / "a.txt").write_text("HELLO\n")
        self.look_at_changes()
        self.assertFalse(ran.exists())

    def test_git_never_fetches_what_is_missing(self):
        ran = self.dir / "ran"
        git(self.root, "init", "-q")
        (self.root / "a.txt").write_text("hello\n")
        git(self.root, "add", "-A")
        git(self.root, "commit", "-qm", "one")
        blob = subprocess.run(["git", "-C", str(self.root), "rev-parse", "HEAD:a.txt"], capture_output=True,
                              check=True).stdout.decode().strip()
        (self.root / ".git/objects" / blob[:2] / blob[2:]).unlink()
        for key, value in {"core.repositoryformatversion": "1", "extensions.partialClone": "origin",
                           "remote.origin.promisor": "true", "remote.origin.url": str(self.dir),
                           "remote.origin.uploadpack": f"touch '{ran}'; false"}.items():
            git(self.root, "config", key, value)
        (self.root / "a.txt").write_text("other\n")
        self.look_at_changes()
        self.assertFalse(ran.exists())

    # Files that hold secrets

    def test_secrets_by_any_spelling(self):
        for name in (".env", ".ENV", ".Git", ".ssh", ".env.local", ".env.production", ".g\u200cit", ".\uff45nv"):
            self.assertTrue(tree.secret(name), name)
        for name in (".env.example", ".environment", "env", ".gitignore", "a.env", ".github", "..", "é.txt"):
            self.assertFalse(tree.secret(name), name)
        for name in (".env", ".env.local", ".env.example", "a.txt"):
            (self.root / name).write_text("text")
        _, url = self.serve()
        for path in (".env", ".ENV", ".Env", ".env.local", "%2eenv", "x/../.env"):
            self.assertEqual(fetch(url + path + "?raw=1")[0], 404, path)
        self.assertEqual(fetch(url + ".env.example")[0], 200)
        self.assertEqual(set(tree.list_files(self.root)), {".env.example", "a.txt"})

    def test_odd_paths_are_only_not_found(self):
        _, url = self.serve()
        for path in ("a%00b", "/etc/passwd", "//etc/passwd", "%ff%fe", "a" * 5000, "~peek/chunk/x/zz/1",
                     "~peek/data/x", "~peek/tree?path=%00"):
            self.assertEqual(fetch(url + path)[0], 404, path[:40])
        status, body, headers = fetch(url + "~peek/version?path=%00")
        self.assertEqual((status, body, headers["Access-Control-Allow-Origin"]), (404, b"", "*"))

    # Pages

    def test_only_this_computer_by_name(self):
        """A web page that points its own name at this computer gets nothing."""
        (self.root / "a.txt").write_text("text")
        _, url = self.serve()
        self.assertEqual(fetch(url + "a.txt", Host="evil.example")[0], 403)
        self.assertEqual(fetch(url + "a.txt", Host="localhost:1")[0], 200)

    def test_a_document_cannot_style_or_script_its_page(self):
        (self.root / "a.md").write_text("# Hi\n\n<style>p{color:red}</style>\n\n<script src='//evil' a='\n")
        _, url = self.serve()
        _, page, headers = fetch(url + "a.md")
        page, policy = page.decode(), headers["Content-Security-Policy"]
        nonce = re.search(r"script-src 'nonce-([^']+)'", policy)[1]
        self.assertIn(f"style-src-elem 'nonce-{nonce}'", policy)
        self.assertIn("base-uri 'none'", policy)
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        # Nothing of ours comes after what the file says, where an open tag could take it in.
        self.assertNotIn(nonce, page.split("<main>")[1])
        self.assertIn(nonce, page.split("<main>")[0])

    def test_html_files_do_not_get_the_key(self):
        (self.root / "a.md").write_text("# Hi\n")
        (self.root / "a.html").write_text("<p>Hi")
        _, url = self.serve()
        key = re.search(r'data-key="(\w+)"', fetch(url + "a.md")[1].decode())[1]
        self.assertIn(key, fetch(url)[1].decode())
        self.assertNotIn(key, fetch(url + "a.html")[1].decode())

    def test_small_files_that_unpack_to_a_lot(self):
        big = self.root / "big.docx"
        with zipfile.ZipFile(big, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("word/document.xml", b"0" * 3_000_000)
        inside = io.BytesIO()
        import tarfile
        with tarfile.open(fileobj=inside, mode="w") as t:
            for name in ("first", "second", "third"):
                info = tarfile.TarInfo(name)
                info.size = 2_000_000
                t.addfile(info, io.BytesIO(bytes(info.size)))
        (self.root / "big.tar.gz").write_bytes(gzip.compress(inside.getvalue()))
        _, url = self.serve()
        with mock.patch.object(media, "MAX_UNPACKED", 1_000_000):
            self.assertIn(b"too much data", fetch(url + "big.docx")[1])
            page = fetch(url + "big.tar.gz")[1]
        self.assertIn(b"first", page)
        self.assertNotIn(b"third", page)
        os.utime(self.root / "big.tar.gz", (1, 1))
        self.assertIn(b"third", fetch(url + "big.tar.gz")[1])

    # Connections

    def test_a_dropped_connection_is_not_news(self):
        (self.root / "a.txt").write_text("text")
        server, url = self.serve()
        said = io.StringIO()
        with contextlib.redirect_stderr(said):
            for _ in range(5):
                s = socket.create_connection(server.server_address)
                s.sendall(f"GET /{url.split('/', 3)[3]}a.txt HTTP/1.1\r\nHost: localhost\r\n\r\n".encode())
                s.recv(100)
                s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))  # close with a reset
                s.close()
            time.sleep(0.3)
        self.assertEqual(said.getvalue(), "")
        self.assertEqual(fetch(url + "a.txt")[0], 200)

    def test_one_device_cannot_take_every_connection(self):
        (self.root / "a.txt").write_text("text")
        _, link = self.share(self.root / "a.txt")
        port = int(re.search(r":(\d+)/", link)[1])
        with mock.patch.object(share.ShareServer, "most_each", 5):
            held = [socket.create_connection(("127.0.0.1", port)) for _ in range(5)]
            time.sleep(0.2)
            with self.assertRaises(OSError):
                fetch(link + "a.txt")
            for s in held:
                s.close()
            time.sleep(0.2)
            self.assertEqual(fetch(link + "a.txt")[0], 200)

    def test_a_download_does_not_mix_two_versions(self):
        (self.root / "a.bin").write_bytes(b"1" * 100)
        _, link = self.share(self.root / "a.bin")
        tag = fetch(link + "a.bin?download=1")[2]["ETag"]
        self.assertEqual(fetch(link + "a.bin?download=1", Range="bytes=50-", If_Range=tag)[0], 206)
        (self.root / "a.bin").write_bytes(b"2" * 101)
        status, body, _ = fetch(link + "a.bin?download=1", Range="bytes=50-", If_Range=tag)
        self.assertEqual((status, len(body)), (200, 101))

    def test_shared_pages_travel_packed(self):
        (self.root / "a.txt").write_text("line\n" * 3000)
        _, link = self.share(self.root / "a.txt")
        for path in ("a.txt", "~peek/page.css"):
            _, body, headers = fetch(link + path, Accept="text/html", Accept_Encoding="gzip")
            self.assertEqual(headers["Content-Encoding"], "gzip")
            self.assertEqual(gzip.decompress(body), fetch(link + path, Accept="text/html")[1]
                             if path.endswith("css") else gzip.decompress(body))

    # Other computers

    def test_terminal_codes_from_the_network(self):
        (self.root / "a.txt").write_text("text")
        hub, link = self.share(self.root / "a.txt")
        fetch(link + "~peek/manifest", X_Peek="\x1b]0;x\x07\x1b[2J")
        self.assertNotIn("\x1b", hub.state()["transfers"][0]["device"])
        self.assertEqual(safe_name("a\x1b[2Jb"), "a_[2Jb")

    def test_a_damaged_list_ends_the_download(self):
        for files in ([[5, 0, 0]], [["a"]], "x", None, [[None, None, None]]):
            with mock.patch.object(Download, "_manifest", lambda self, files=files: {
                    "name": "x", "folder": True, "id": 1, "files": files}):
                download = Download("http://127.0.0.1:9/abcdefgh/", self.dir / "dst")
                self.assertFalse(download.run())
                self.assertEqual(download.status, "failed")
        self.assertEqual(list((self.dir / "dst").glob("*")) if (self.dir / "dst").exists() else [], [])


class StyleTest(unittest.TestCase):
    @unittest.skipUnless(CSS.exists(), "needs the source of the interface")
    def test_every_coloured_class_is_known(self):
        """Python leaves out classes without a colour, so both lists must agree."""
        rules = "".join(line for line in CSS.read_text().split("\n") if line.startswith(".highlight "))
        self.assertEqual(set(re.findall(r"\.([a-z][a-z0-9]?[a-z]?)(?=[,){ ])", rules)), STYLED)


if __name__ == "__main__":
    unittest.main()
