"""Previews of documents, data and archives, and that none of them is a way out."""
import email.message
import io
import json
import plistlib
import shutil
import sqlite3
import struct
import tarfile
import tempfile
import threading
import time
import unittest
import zipfile
import zlib
from pathlib import Path

import test_safety  # noqa: I001

from peek import media
from peek.markup import clean, parse

fetch = test_safety.fetch
DOCUMENT = {"Sec_Fetch_Dest": "document"}
PIXEL = (b"\x89PNG\r\n\x1a\n" + b"".join(struct.pack(">I", len(d)) + n + d + struct.pack(">I", zlib.crc32(n + d)) for n, d in (
    (b"IHDR", struct.pack(">IIBBBBB", 40, 40, 8, 2, 0, 0, 0)), (b"IDAT", zlib.compress((b"\0" + b"\x20\x90\x60" * 40) * 40)), (b"IEND", b""))))
A = 'xmlns:a="http://a" xmlns:p="http://p" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'


def pack(path, files):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)


class FormatTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.dir)

    def show(self, name, data=None):
        """The Preview of a file, made by the renderer that its name asks for."""
        path = self.dir / name
        if data is not None:
            path.write_bytes(data if isinstance(data, bytes) else data.encode())
        return next(media.kinds(path))(media.Ctx(path, "http://x/"))

    def all_of(self, preview):
        parts, n = [preview.body], 1
        while preview.stream and (part := preview.stream.get(n)):
            parts.append(part)
            n += 1
        return "".join(parts)

    def test_every_renderer_exists(self):
        for kind in {k.make for k in media.KINDS.values() if isinstance(k.make, str)}:
            module, name = kind.split(".")
            self.assertTrue(callable(getattr(__import__(f"peek.{module}", fromlist=[name]), name)), kind)

    def test_epub_drops_scripts_and_links_chapters(self):
        page = lambda text: f'<html xmlns="http://www.w3.org/1999/xhtml"><head><style>p{{}}</style></head><body>{text}</body></html>'
        pack(self.dir / "b.epub", {
            "META-INF/container.xml": '<container xmlns="c"><rootfiles><rootfile full-path="o/b.opf"/></rootfiles></container>',
            "o/b.opf": '<package xmlns="o"><manifest><item id="a" href="a.html"/><item id="b" href="b.html"/><item id="n" href="n.html" properties="nav"/></manifest>'
                       '<spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
            "o/n.html": page('<nav><ol><li><a href="a.html">One</a></li><li><a href="b.html#x">Two</a></li></ol></nav>'),
            "o/a.html": page('<p onclick="bad()">First <a href="b.html#x">next</a> <a href="javascript:bad()">no</a></p><script>bad()</script><img src="p.png"/>'),
            "o/b.html": page('<h2 id="x">Second</h2>'), "o/p.png": PIXEL})
        body = self.all_of(self.show("b.epub"))
        self.assertIn('href="#c1-x"', body)
        self.assertIn('id="c1-x"', body)
        self.assertIn("inside=o%2Fp.png", body)
        self.assertNotIn("bad()", body)

    def test_pptx(self):
        shape = ('<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="500" cy="250"/></a:xfrm>'
                 '<a:prstGeom prst="ellipse"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr>'
                 '<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2000" b="1"/><a:t>Hello &lt;b&gt;</a:t></a:r></a:p></p:txBody></p:sp>')
        rels = '<Relationships xmlns="r"><Relationship Id="r1" Type="x/slide" Target="slides/s1.xml"/></Relationships>'
        pack(self.dir / "s.pptx", {
            "ppt/presentation.xml": f'<p:presentation {A}><p:sldIdLst><p:sldId id="1" r:id="r1"/></p:sldIdLst><p:sldSz cx="1000" cy="500"/></p:presentation>',
            "ppt/_rels/presentation.xml.rels": rels,
            "ppt/slides/s1.xml": f"<p:sld {A}><p:cSld><p:spTree>{shape}</p:spTree></p:cSld></p:sld>"})
        body = self.show("s.pptx").body
        self.assertIn("Hello &lt;b&gt;", body)
        self.assertIn("width:50.000cqw", body)
        self.assertIn("rgb(255 0 0)", body)

    def test_mail_does_not_call_home(self):
        letter = email.message.EmailMessage()
        letter["Subject"], letter["From"] = "Hi <b>", "a@example.com"
        letter.set_content("text")
        letter.add_alternative('<p style="color:red;background:url(http://spy.example/a)">Hello</p><img src="http://spy.example/b.gif">'
                               '<img src="cid:one"><link rel="stylesheet" href="http://spy.example/c">', subtype="html")
        letter.get_payload()[1].add_related(PIXEL, "image", "png", cid="<one>")
        body = self.show("a.eml", bytes(letter)).body
        self.assertIn("Hello", body)
        self.assertIn("Hi &lt;b&gt;", body)
        self.assertIn("data:image/png;base64,", body)
        self.assertNotIn("spy.example", body)
        self.assertEqual(self.all_of(self.show("a.mbox", b"From a\n" + bytes(letter) + b"\n\nFrom b\n" + bytes(letter))).count("<details"), 2)

    def test_calendars_and_cards(self):
        body = self.show("a.ics", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20261224\r\nSUMMARY:Long\r\n  day\\, off\r\nEND:VEVENT\r\nEND:VCALENDAR").body
        self.assertIn("Long day, off", body)
        self.assertIn("All day", body)
        body = self.show("a.vcf", "BEGIN:VCARD\nFN:Ada <x>\nEMAIL:ada@example.com\nURL:javascript:bad()\nEND:VCARD").body
        self.assertIn("Ada &lt;x&gt;", body)
        self.assertNotIn('href="javascript', body)

    def test_rtf_and_opendocument(self):
        body = self.show("a.rtf", r"{\rtf1\ansi{\fonttbl{\f0 Hidden;}}Plain {\b bold} \u8364? \'e9<\par next\par}").body
        self.assertIn("font-weight:700", body)
        self.assertIn("€", body)
        self.assertIn("é&lt;", body)
        self.assertNotIn("Hidden", body)
        text = '<o:document-content xmlns:o="o" xmlns:t="t"><o:body><o:text><t:h t:outline-level="2">Title</t:h><t:p>Words</t:p></o:text></o:body></o:document-content>'
        pack(self.dir / "a.odt", {"content.xml": text})
        self.assertIn("<h2>Title</h2><p>Words</p>", self.show("a.odt").body)

    def test_sqlite_is_only_read(self):
        path = self.dir / "a.db"
        base = sqlite3.connect(path)
        base.execute("create table t(a, b)")
        base.executemany("insert into t values(?, ?)", [(i, "<i>") for i in range(150)])
        base.execute("create view forever as with recursive n(x) as (select 1 union all select x+1 from n) select max(x) from n")
        base.commit()
        base.close()
        before, began = path.read_bytes(), time.monotonic()
        preview, found = self.show("a.db"), []
        thread = threading.Thread(target=lambda: found.append(self.all_of(preview)))  # pages ask from other threads
        thread.start()
        thread.join()
        self.assertIn("150 rows", found[0])
        self.assertIn("&lt;i&gt;", found[0])
        self.assertLess(time.monotonic() - began, 8)
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual([p.name for p in self.dir.iterdir()], ["a.db"])

    def test_data(self):
        self.assertIn("<b>a</b>", self.show("a.jsonl", '{"a":1}\n{"a":2}\nnot json <x>\n').body)
        self.assertIn("&lt;x&gt;", self.show("a.jsonl").body)
        self.assertIn("Name", self.show("a.plist", plistlib.dumps({"Name": "x", "D": b"12"}, fmt=plistlib.FMT_BINARY)).body)
        head = b"{'descr': '<f4', 'fortran_order': False, 'shape': (2, 3), }\n"
        array = b"\x93NUMPY\1\0" + struct.pack("<H", len(head)) + head + struct.pack("<6f", 1, 2, 3, 4, 5.5, 6)
        self.assertIn("5.5", self.show("a.npy", array).body)
        code = b"__import__('os').system('false')\n"
        with self.assertRaises(ValueError):
            self.show("b.npy", b"\x93NUMPY\1\0" + struct.pack("<H", len(code)) + code)
        head = json.dumps({"w": {"dtype": "F32", "shape": [2, 5], "data_offsets": [0, 40]}}).encode()
        self.assertIn("10 parameters", self.show("a.safetensors", struct.pack("<Q", len(head)) + head + bytes(40)).body)

    def test_archives(self):
        pack(self.dir / "a.apk", {"one.txt": "x" * 2000})
        self.assertIn("one.txt", self.show("a.apk").body)
        tar = io.BytesIO()
        with tarfile.open(fileobj=tar, mode="w:xz") as t:
            t.addfile(tarfile.TarInfo("inside.txt"))
        self.assertIn("inside.txt", self.show("a.txz", tar.getvalue()).body)
        ar = lambda name, data: name.encode().ljust(16) + b"0".ljust(12) + b"0".ljust(6) + b"0".ljust(6) + b"644".ljust(8) + str(len(data)).encode().ljust(10) + b"`\n" + data + b"\n" * (len(data) % 2)
        deb = b"!<arch>\n" + ar("debian-binary", b"2.0\n") + ar("control.tar.xz", b"") + ar("data.tar.xz", tar.getvalue())
        self.assertIn("inside.txt", self.show("a.deb", deb).body)
        for name in ("a.7z", "a.rar", "a.iso", "a.cab"):
            with self.assertRaises(media.Unfit):
                self.show(name, b"nothing of the kind" * 40)

    def test_damaged_files_never_hang(self):
        starts = {"7z": b"7z\xbc\xaf\x27\x1c", "rar": b"Rar!\x1a\x07\1\0", "rpm": b"\xed\xab\xee\xdb", "cab": b"MSCF", "doc": b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
                  "msg": b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", "gguf": b"GGUF", "npy": b"\x93NUMPY", "mobi": b"\0" * 60 + b"BOOKMOBI", "dwg": b"AC1032", "cpio": b"070701", "db": b"SQLite format 3\0"}
        for ext, start in starts.items():
            for fill in (b"\0", b"\xff", b"\x01", bytes(range(256))):
                began = time.monotonic()
                try:
                    self.all_of(self.show(f"x.{ext}", (start + fill * 5000)[:5000]))
                except Exception as e:  # the server turns any of these into the plain view
                    self.assertNotIsInstance(e, (MemoryError, RecursionError), ext)
                self.assertLess(time.monotonic() - began, 3, ext)

    def test_markup(self):
        self.assertEqual("".join(b for b, _ in clean("<p>a<b>c</p>d")), "<p>a<b>c</b></p>d")
        parts = clean("<div>" + "<p>x</p>" * 100 + "</div>", every=40)
        self.assertEqual(len(parts), 3)
        self.assertTrue(all(b.count("<div>") == b.count("</div>") for b, _ in parts))
        with self.assertRaises(ValueError):
            parse(b'<!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><x>&b;</x>')


class ServedFormatsTest(unittest.TestCase):
    setUp, serve = test_safety.SafetyTest.setUp, test_safety.SafetyTest.serve

    def test_only_pictures_come_out_of_other_files(self):
        pack(self.root / "c.cbz", {"1.png": PIXEL, "secret.txt": "words", "2.png": "<script>"})
        (self.root / "notes.txt").write_text("words " * 100)
        _, url = self.serve()
        status, body, headers = fetch(url + "c.cbz?inside=1.png")
        self.assertEqual((status, body, headers["Content-Type"]), (200, PIXEL, "image/png"))
        self.assertIn("sandbox", headers["Content-Security-Policy"])
        for wrong in ("c.cbz?inside=secret.txt", "c.cbz?inside=2.png", "c.cbz?inside=nothing", "notes.txt?inside=0%2B50", "notes.txt?inside=..%2Fx", "c.cbz?inside=99999999%2B10"):
            self.assertEqual(fetch(url + wrong)[0], 404, wrong)

    def test_only_viewers_may_run_decoders(self):
        for name in ("a.step", "a.heic", "a.parquet", "a.dxf"):
            (self.root / name).write_bytes(b"x" * 50)
        (self.root / "a.md").write_text("# Hello")
        _, url = self.serve()
        policy = lambda name: fetch(url + name, **DOCUMENT)[2]["Content-Security-Policy"]
        for name in ("a.step", "a.heic", "a.parquet", "a.dxf"):
            self.assertIn("'wasm-unsafe-eval'", policy(name))
            self.assertNotIn("'unsafe-eval'", policy(name))
        self.assertNotIn("wasm", policy("a.md"))
        self.assertNotIn("worker-src", policy("a.md"))

    def test_scripts_of_pages_are_there(self):
        (self.root / "a.txt").write_text("x")
        _, url = self.serve()
        pages = {"viewer3d.js", "picture.js", "table.js", "drawing.js", "viewers.js"}
        workers = {f"{n}.worker.js" for n in ("cad", "ifc", "geometry", "picture", "table", "drawing")}
        wasm = {f"{n}.wasm" for n in ("occt-import-js", "web-ifc", "laz-perf", "libheif", "jxl_dec", "openjpegwasm_decode", "draco_decoder", "basis_transcoder")}
        for name in pages | workers | wasm:
            self.assertEqual(fetch(f"{url}~peek/{name}")[0], 200, name)
        self.assertEqual(fetch(f"{url}~peek/occt-import-js.wasm")[1][:4], b"\0asm")

    def test_damage_is_named(self):
        pack(self.root / "a.pptx", {"x": "y"})
        (self.root / "b.sqlite").write_bytes(b"SQLite format 3\0" + b"\xff" * 5000)
        _, url = self.serve()
        self.assertEqual(fetch(url + "a.pptx", **DOCUMENT)[0], 200)
        self.assertIn(b"Could not preview this file", fetch(url + "b.sqlite", **DOCUMENT)[1])


if __name__ == "__main__":
    unittest.main()
