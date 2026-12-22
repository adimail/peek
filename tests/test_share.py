import http.client
import json
import os
import random
import re
import shutil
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

from peek import net, receive  # noqa: E402
from peek.archive import Zip  # noqa: E402
from peek.receive import Download, free_path, safe_name  # noqa: E402
from peek.server import make_server  # noqa: E402
from peek.share import Hub, qr_rows  # noqa: E402

PHONE = {"Accept": "text/html,*/*", "User-Agent": "Mozilla/5.0 (iPhone)"}


def fetch(url, headers=PHONE, data=None):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data, headers)) as r:
            return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        e.close()
        return e.code, b"", e.headers


def tree_of(folder):
    return {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


class ShareTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.dir)
        self.src, self.dst = self.dir / "src", self.dir / "dst"
        rng = random.Random(1)
        files = {"README.md": b"# Hi\n\n![p](sub/pic.png)\n", "big.bin": rng.randbytes(5_000_000),
                 "sub/pic.png": rng.randbytes(3000), "sub/empty.txt": b"", "sub/deep/a b\u00e9.txt": b"x\n",
                 ".env": b"SECRET", "node_modules/x.js": b"x", ".git/config": b"[core]"}
        files.update({f"many/{i}.txt": b"%d" % i * rng.randint(0, 900) for i in range(400)})
        for name, data in files.items():
            (self.src / name).parent.mkdir(parents=True, exist_ok=True)
            (self.src / name).write_bytes(data)
        self.shared = {k: v for k, v in files.items()
                       if not k.startswith((".env", "node_modules", ".git/"))}
        self.hub = Hub()
        self.addCleanup(self.hub.close)

    def share(self, path):
        share = self.hub.start_share(path)
        return share, self.hub.links(share)[0]["url"]

    def wait(self, check, seconds=10):
        end = time.monotonic() + seconds
        while not check():
            self.assertLess(time.monotonic(), end, "took too long")
            time.sleep(0.01)

    def test_folder_arrives_whole(self):
        _, link = self.share(self.src)
        with mock.patch.object(receive, "PIECE", 300_000):  # pieces cut files in odd places
            download = Download(link, self.dst)
            self.assertTrue(download.run(), download.error)
        self.assertEqual(download.path, self.dst / "src")
        self.assertEqual(tree_of(self.dst / "src"), self.shared)
        self.assertAlmostEqual((self.dst / "src/big.bin").stat().st_mtime,
                               (self.src / "big.bin").stat().st_mtime, places=3)
        self.assertEqual([p.name for p in self.dst.iterdir()], ["src"])  # nothing left over
        again = Download(link, self.dst)
        self.assertTrue(again.run())
        self.assertEqual(again.path.name, "src (2)")  # never overwrites

    def test_one_file(self):
        _, link = self.share(self.src / "big.bin")
        download = Download(link, self.dst)
        self.assertTrue(download.run(), download.error)
        self.assertEqual(tree_of(self.dst), {"big.bin": self.shared["big.bin"]})
        self.assertEqual(self.hub.state()["transfers"][0]["status"], "done")

    def test_only_what_is_shared(self):
        _, link = self.share(self.src / "README.md")
        self.assertEqual(fetch(link + "README.md")[0], 200)
        for path in ("big.bin", "sub/pic.png", ".env", "..%2fsrc%2fbig.bin", "~peek/tree?path=.",
                     "~peek/diff?path=", "~peek/share", "~peek/warm?path=big.bin",
                     "~peek/version?path=big.bin"):
            self.assertEqual(fetch(link + path)[0], 404, path)
        self.assertNotIn(b"big.bin", fetch(link)[1])
        _, link = self.share(self.src)
        for path in (".env", "node_modules/x.js", "node_modules/", ".git/config", "~peek/tree?path=."):
            self.assertEqual(fetch(link + path)[0], 404, path)
        page = fetch(link)[1]
        self.assertIn(b"big.bin", page)
        self.assertNotIn(b"node_modules", page)

    def test_links_do_not_leave_the_folder(self):
        (self.src / "way-out").symlink_to(self.dir)
        (self.src / "passwd").symlink_to("/etc/passwd")
        _, link = self.share(self.src)
        for path in ("passwd", "way-out/", "way-out/dst"):
            self.assertEqual(fetch(link + path)[0], 404, path)
        self.assertNotIn("passwd", json.dumps(json.loads(fetch(link + "~peek/manifest")[1])))

    def test_phone_page(self):
        _, link = self.share(self.src)
        page = fetch(link + "README.md")[1].decode()
        self.assertIn("sharebar", page)
        self.assertIn("README.md?download=1", page)
        self.assertNotIn("127.0.0.1", link.replace("127.0.0.1", ""))
        # Images in the page get their bytes, though no Sec-Fetch-Dest is sent over plain http.
        self.assertEqual(fetch(link + "sub/pic.png", {"Accept": "image/*"})[1], self.shared["sub/pic.png"])
        status, body, headers = fetch(link + "big.bin?download=1")
        self.assertEqual((status, body), (200, self.shared["big.bin"]))
        self.assertIn("attachment", headers["Content-Disposition"])
        transfer = self.hub.state()["transfers"][0]
        self.assertEqual((transfer["device"], transfer["status"]), ("iPhone", "done"))

    def test_zip(self):
        _, link = self.share(self.src)
        _, body, headers = fetch(link + "?zip=1")
        self.assertEqual(int(headers["Content-Length"]), len(body))
        path = self.dir / "all.zip"
        path.write_bytes(body)
        with zipfile.ZipFile(path) as z:
            self.assertIsNone(z.testzip())
            self.assertEqual({n[len("src/"):]: z.read(n) for n in z.namelist()}, self.shared)
        self.assertEqual(self.hub.state()["transfers"][0]["status"], "done")

    def test_stopping(self):
        share, link = self.share(self.src)
        port = int(re.search(r":(\d+)/", link)[1])
        self.assertEqual(fetch(link)[0], 200)
        self.hub.stop(share.token)
        with self.assertRaises(OSError):  # the port is closed again
            http.client.HTTPConnection("127.0.0.1", port, timeout=2).request("GET", "/")
        self.assertFalse(Download(link, self.dst).run())

    def test_stopping_breaks_off_transfers(self):
        with (self.src / "huge.bin").open("wb") as f:
            f.truncate(3 << 30)
        share, link = self.share(self.src / "huge.bin")
        download = Download(link, self.dst)
        thread = threading.Thread(target=download.run)
        thread.start()
        self.wait(lambda: download.progress.done > 0)
        self.hub.stop(share.token)
        thread.join(20)
        self.assertEqual(download.status, "failed")
        self.assertEqual(list(self.dst.iterdir()), [])

    def test_changed_file_is_not_sent_as_the_old_one(self):
        _, link = self.share(self.src / "big.bin")
        manifest = json.loads(fetch(link + "~peek/manifest")[1])
        (self.src / "big.bin").write_bytes(b"y" * 5_000_000)
        with self.assertRaises((http.client.IncompleteRead, OSError)):
            fetch(f"{link}~peek/stream?id={manifest['id']}", {"Range": "bytes=0-4999999"})

    def test_lost_connections_are_picked_up_again(self):
        _, link = self.share(self.src)
        real, cuts = Download._save, []

        def flaky(self, response, at, end, *rest):
            if len(cuts) < 3 and end - at > 100_000:
                cuts.append(1)
                at = real(self, response, at, at + 70_000, *rest)
                response.close()
                return at
            return real(self, response, at, end, *rest)

        with mock.patch.object(Download, "_save", flaky):
            download = Download(link, self.dst)
            self.assertTrue(download.run(), download.error)
        self.assertEqual(len(cuts), 3)
        self.assertEqual(tree_of(self.dst / "src"), self.shared)

    def test_bad_senders(self):
        for name in ("..", "", "a/b", "a\0b", "x" * 300):
            with self.assertRaises(ValueError):
                safe_name(name)

        def attempt(files, name="x", folder=True):
            manifest = {"name": name, "folder": folder, "id": 1, "files": files}
            with mock.patch.object(Download, "_manifest", lambda self: manifest):
                download = Download("http://127.0.0.1:9/abcdefgh/", self.dst)
                download.run()
            return download

        for rel in ("../evil", "/etc/evil", "a/../../evil", "a//b"):
            self.assertEqual(attempt([[rel, 0, 0]]).status, "failed", rel)
        self.assertEqual(attempt([["a", 0, 0]], "../x").status, "failed")
        self.assertEqual(attempt([["a", -5, 0]]).status, "failed")
        self.assertEqual(attempt([["a", 1 << 60, 0]]).status, "failed")  # no room
        self.assertFalse((self.dir / "evil").exists())
        same = attempt([["A.txt", 0, 0], ["a.txt", 0, 0]])
        self.assertEqual(len(list(same.path.iterdir())), 2)

    def test_free_path(self):
        (self.dir / "a.txt").touch()
        self.assertEqual(free_path(self.dir, "a.txt").name, "a (2).txt")

    def test_offer(self):
        other = Hub(label="desk")
        other.folder = self.dst
        self.addCleanup(other.close)
        share, _ = self.share(self.src)
        other.set_visible(True)
        port = other._server.server_address[1]
        self.hub.peers = {"p": {"id": "p", "name": "desk", "ip": "127.0.0.1", "port": port}}

        self.hub.send(share.token, "p")
        self.wait(lambda: other.state()["offers"])
        self.assertEqual(self.hub.state()["transfers"][0]["status"], "waiting")
        offer = other.state()["offers"][0]
        self.assertEqual((offer["title"], offer["count"]), ("src", len(self.shared)))
        self.assertFalse(self.dst.exists())  # nothing before the person says yes
        other.answer(offer["id"], True)
        self.wait(lambda: other.state()["transfers"][0]["status"] == "done")
        self.assertEqual(tree_of(self.dst / "src"), self.shared)
        sent = self.hub.state()["transfers"]
        self.assertEqual([(t["status"], t["device"]) for t in sent], [("done", "desk")])

        self.hub.send(share.token, "p")
        self.wait(lambda: other.state()["offers"])
        other.answer(other.state()["offers"][0]["id"], False)
        self.wait(lambda: self.hub.state()["transfers"][0]["status"] == "declined")

        good = {"device": "x", "title": "x", "count": 1, "size": 1, "folder": False, "token": "abcdefgh", "port": 1}
        url = f"http://127.0.0.1:{port}/~peek/offer"
        self.assertEqual(fetch(url, {}, json.dumps(good).encode())[0], 404)  # e.g. a web page
        self.assertEqual(fetch(url, {"X-Peek": "1"}, json.dumps({**good, "token": "@evil/"}).encode())[0], 400)
        other.set_visible(False)
        with self.assertRaises(OSError):
            fetch(url, {"X-Peek": "1"}, json.dumps(good).encode())

    def test_app_api(self):
        os.environ["XDG_CONFIG_HOME"] = str(self.dir)
        server, base = make_server(self.src)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(server.RequestHandlerClass.hub.close)
        origin = base.rsplit("/", 2)[0]

        def act(origin=origin, **data):
            status, body, _ = fetch(base + "~peek/share", {"Origin": origin}, json.dumps(data).encode())
            return status, json.loads(body or b"null")

        self.assertEqual(act("null", action="start", path="README.md")[0], 404)
        status, share = act(action="start", path="README.md")
        self.assertEqual((status, share["count"], len(share["links"])), (200, 1, 1))
        self.assertEqual(fetch(share["links"][0]["url"])[0], 200)
        self.assertIn("error", act(action="start", path=".env")[1])
        self.assertIn("error", act(action="start", path="../dst")[1])
        self.assertEqual(act(action="stop", id=share["id"])[1]["shares"], [])


class ZipTest(unittest.TestCase):
    def test_beyond_four_gigabytes(self):
        # Checks the headers without writing gigabytes: bodies are counted, not kept.
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "sparse"
            with path.open("wb") as f:
                f.truncate((4 << 30) + 5)
            small = Path(folder) / "small"
            small.write_bytes(b"end")
            out = Path(folder) / "out.zip"
            archive = Zip([("sparse", path, (4 << 30) + 5, 1e9), ("small", small, 3, 1e9)])
            with mock.patch("peek.archive._checksum", lambda p: 0), out.open("wb") as f:
                def body(file, start, count):
                    f.seek(count, 1)
                    return True
                self.assertTrue(archive.send(f.write, body))
            self.assertEqual(out.stat().st_size, archive.size)
            with zipfile.ZipFile(out) as z:
                self.assertEqual([(i.filename, i.file_size) for i in z.infolist()],
                                 [("sparse", (4 << 30) + 5), ("small", 3)])
                self.assertEqual(z.getinfo("small").header_offset, (4 << 30) + 5 + 30 + 6 + 20)


class NetTest(unittest.TestCase):
    def test_qr_is_square_with_a_border(self):
        rows = qr_rows("http://192.168.1.20:47470/abcdefghjk/")
        self.assertEqual({len(r) for r in rows}, {len(rows)})
        self.assertNotIn("1", "".join(rows[:3]) + "".join(r[:3] for r in rows))

    def test_beacon_answers(self):
        beacon = net.Beacon(1234, "desk", "id-1")
        self.addCleanup(beacon.stop)
        found = net.find("me", 0.6)
        if not found:
            self.skipTest("no multicast on the loopback interface here")
        self.assertEqual([(p["name"], p["port"]) for p in found], [("desk", 1234)])
        self.assertEqual(net.find("id-1", 0.3), [])  # not itself


if __name__ == "__main__":
    unittest.main()
