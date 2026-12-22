import json
import shutil
import subprocess
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from peek.server import make_server


class PeekTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = Path(tempfile.mkdtemp())
        files = {
            "README.md": "---\na: 1\n---\n# Hi\n\n> [!TIP]\n> yes\n\n```mermaid\ngraph TD;A-->B\n```\n",
            ".gitignore": "*.log\nout/\n", "a.log": "x", "out/b.txt": "x",
            "sub/c.py": "x = 1\n", "sub/d.log": "x", ".env": "S=1", "t.csv": "<i>,2\n",
        }
        for name, text in files.items():
            (cls.dir / name).parent.mkdir(exist_ok=True)
            (cls.dir / name).write_text(text)
        subprocess.run(["git", "init", "-q", str(cls.dir)], check=True)
        cls.server, url = make_server(cls.dir)
        cls.base = url
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        shutil.rmtree(cls.dir)

    def get(self, path, **headers):
        try:
            with urllib.request.urlopen(urllib.request.Request(self.base + path, headers=headers)) as r:
                return r.status, r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, ""

    def test_tree_hides_ignored_files(self):
        tree = self.get("~peek/tree?path=.")[1]
        self.assertIn("c.py", tree)
        for hidden in ("a.log", "d.log", "b.txt", ".env"):
            self.assertNotIn(hidden, tree)

    def test_git_changes(self):
        data = json.loads(self.get("~peek/tree?path=.")[1])
        letters = dict(data["changes"])
        self.assertEqual(letters["sub/c.py"], "U")
        self.assertNotIn(".env", letters)
        self.assertIn("x = 1", self.get("~peek/diff?path=sub/c.py")[1])
        self.assertNotIn("S=1", self.get("~peek/diff?path=.env")[1])
        self.assertNotIn("S=1", self.get("~peek/diff?path=")[1])

    def test_markdown(self):
        body = self.get("README.md")[1]
        for part in ("markdown-alert-tip", 'class="mermaid"', "Front matter", "mermaid.min.js"):
            self.assertIn(part, body)

    def test_assets_and_raw_files(self):
        self.assertEqual(self.get("~peek/shell.js")[0], 200)
        self.assertEqual(self.get("sub/c.py", **{"Sec-Fetch-Dest": "script"})[1], "x = 1\n")
        self.assertIn("&lt;i&gt;", self.get("t.csv")[1])

    def test_range_requests(self):
        self.assertEqual(self.get("sub/c.py?raw=1", Range="bytes=2-4"), (206, "= 1"))
        self.assertEqual(self.get("sub/c.py?raw=1", Range="bytes=99-")[0], 416)

    def test_new_viewers(self):
        (self.dir / "m.stl").write_text("solid x\nendsolid x\n")
        (self.dir / "j.json").write_text('{"a": "<x>"}')
        (self.dir / "v.mp4").write_bytes(b"\0\1")
        self.assertIn('id="stage3d"', self.get("m.stl")[1])
        self.assertIn("&lt;x&gt;", self.get("j.json")[1])
        self.assertIn('class="player video"', self.get("v.mp4")[1])

    def test_data_urls_cannot_be_forged(self):
        page = self.get("m2.stl") if (self.dir / "m2.stl").write_text("solid") else None
        url = page[1].split('data-src="')[1].split('"')[0]
        with urllib.request.urlopen(url) as r:
            self.assertEqual(r.headers["Access-Control-Allow-Origin"], "*")
        forged = url.split("~peek/data/")[1]
        forged = "~peek/data/" + "0" * 32 + forged[32:]
        self.assertEqual(self.get(forged)[0], 404)
        escape = url.split(self.base.split("/", 3)[3])[1].rsplit("/", 1)[0] + "/..%2f..%2fetc/passwd"
        self.assertEqual(self.get(escape)[0], 404)

    def test_nothing_outside_the_folder(self):
        for path in (".env", "..%2f..%2fetc/passwd", "~peek/../server.py",
                     "~peek/version?path=/etc/passwd"):
            self.assertEqual(self.get(path)[0], 404, path)


if __name__ == "__main__":
    unittest.main()
