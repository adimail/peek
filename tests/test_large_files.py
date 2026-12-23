import html
import re
import shutil
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace

from peek.cache import RenderCache
from peek.render import render_code, render_csv, render_markdown
from peek.server import make_server
from peek.stream import CODE_LINES, MAX_HIGHLIGHT


def whole(preview):
    chunks, n = [], 0
    while (chunk := preview.stream.get(n)) is not None:
        chunks.append(chunk)
        n += 1
    return chunks


def text_of(chunks):
    return html.unescape(re.sub(r"<[^>]*>", "", "".join(chunks)))


class LargeFilesTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)

    def write(self, name, text):
        path = self.dir / name
        path.write_text(text, "utf-8")
        return path

    def test_code_survives_chunking(self):
        source = '"""a\n' + "doc <b>\n" * 900 + '"""\n\n\nx = 1  # é\n'
        chunks = whole(render_code(self.write("a.py", source)))
        self.assertGreater(len(chunks), 2)
        self.assertEqual(text_of(chunks), source)
        self.assertIn('class="sd"', chunks[1])  # still knows it is inside a docstring
        self.assertIn(f"--from:{CODE_LINES};", chunks[1])

    def test_huge_text_survives_chunking(self):
        source = "".join(f"line {i} <é>\n" for i in range(200_000))
        self.assertGreater(len(source), MAX_HIGHLIGHT)
        chunks = whole(render_code(self.write("big.log", source)))
        self.assertEqual(text_of(chunks), source)
        starts = [int(re.search(r"--from:(\d+)", c)[1]) for c in chunks]
        self.assertEqual(starts[1], chunks[0].count("<i>"))

    def test_one_endless_line(self):
        source = "x" * 700_000
        chunks = whole(render_code(self.write("min.js", source)))
        self.assertGreater(len(chunks), 1)
        self.assertEqual(text_of(chunks).replace("\n", ""), source)
        self.assertTrue(all('class="cont"' in c and "--from:1;" in c for c in chunks[1:]))

    def test_csv_keeps_every_row(self):
        preview = render_csv(self.write("a.csv", "h\n" + "".join(f"{i}\n" for i in range(12_345))))
        chunks = whole(preview)
        self.assertEqual(sum(c.count("<td>") for c in chunks), 12_345)
        self.assertEqual("".join([preview.body, *chunks[1:]]).count("<thead>"), 1)

    def test_empty_and_binary(self):
        self.assertIn("empty", render_code(self.write("e.txt", "")).body)
        self.assertIn("empty", render_csv(self.write("e.csv", "")).body)
        (self.dir / "b.bin").write_bytes(b"\0\1\2")
        self.assertIsNone(render_code(self.dir / "b.bin"))

    def test_first_chunk_does_not_wait_for_the_rest(self):
        path = self.write("a.py", "def f(x):\n    return {'a': x + 1}\n" * 25_000)
        began = time.perf_counter()
        render_code(path)
        self.assertLess(time.perf_counter() - began, 0.5)

    def test_section_lines(self):
        source = "---\nt: 1\n---\n# A\n\none\n\n## B\n\ntwo\n\n# C\n\nthree\n"
        body = render_markdown(self.write("a.md", source)).body
        found = re.findall(r'data-from="(\d+)" data-to="(\d+)"', body)
        lines = source.split("\n")
        self.assertEqual(["\n".join(lines[int(a):int(b)]).strip() for a, b in found],
                         ["# A\n\none\n\n## B\n\ntwo", "## B\n\ntwo", "# C\n\nthree"])

    def test_chunk_urls(self):
        self.write("a.txt", "line\n" * 1000)
        server, base = make_server(self.dir)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def get(url):
            try:
                with urllib.request.urlopen(url) as r:
                    return r.status, r.read().decode()
            except urllib.error.HTTPError as e:
                return e.code, ""

        url = re.search(r'data-chunks="([^"]+)"', get(base + "a.txt")[1])[1]
        self.assertIn(f"--from:{CODE_LINES};", get(url + "1")[1])
        self.assertEqual(get(url + "99"), (200, ""))
        head, _, tail = url.partition("~peek/chunk/")
        self.assertEqual(get(f"{head}~peek/chunk/{'0' * 32}{tail[32:]}0")[0], 404)


class CacheTest(unittest.TestCase):
    def test_work_is_shared_and_forgotten(self):
        with tempfile.TemporaryDirectory() as folder:
            path, made = Path(folder) / "a", []
            path.write_text("1")
            cache = RenderCache(count=2)

            def make():
                made.append(1)
                time.sleep(0.05)
                return SimpleNamespace(body="x")

            threads = [threading.Thread(target=cache.get, args=(path, make)) for _ in range(8)]
            [t.start() for t in threads]
            [t.join() for t in threads]
            self.assertEqual(len(made), 1)
            path.write_text("22")
            cache.get(path, make)
            self.assertEqual(len(made), 2)
            for name in "bcd":
                (Path(folder) / name).write_text(name)
                cache.get(Path(folder) / name, make)
            self.assertEqual(len(cache._items), 2)


if __name__ == "__main__":
    unittest.main()
