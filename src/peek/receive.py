"""Fetches shared files from another peek, over several connections at once.

The sender lays all files end to end as one long stream. Any piece of it can be
asked for, so one huge file and thousands of tiny ones travel equally fast."""
import bisect
import http.client
import json
import os
import queue
import re
import shutil
import threading
import time
import unicodedata
from collections import deque
from itertools import accumulate
from pathlib import Path
from urllib.parse import urlsplit

from .media import human

PIECE = 32 * 1024 * 1024
PIECE_FILES = 500  # creating files is the slow part when they are tiny, so spread that too
CONNECTIONS = 4
TRIES = 4
PATIENCE = 60  # seconds to wait for a network that went away


class Progress:
    """Bytes moved so far, and how fast."""

    def __init__(self, total=0):
        self.total, self.done = total, 0
        self.lock = threading.Lock()
        self.samples = deque([(time.monotonic(), 0)], maxlen=64)
        self.began = time.monotonic()
        self.ended = None

    def add(self, n):
        with self.lock:
            self.done = min(self.done + n, self.total)
            now = time.monotonic()
            if now - self.samples[-1][0] > 0.05:
                self.samples.append((now, self.done))

    def finish(self):
        self.ended = time.monotonic()

    def speed(self):
        """Bytes a second: lately while running, overall once finished."""
        with self.lock:
            if self.ended:
                return self.done / max(self.ended - self.began, 0.001)
            now = time.monotonic()
            recent = next((s for s in self.samples if now - s[0] < 2), self.samples[-1])
            return (self.done - recent[1]) / max(now - recent[0], 0.05)


def safe_name(name):
    """One path part from another computer, or an error if it tries anything."""
    name = name.encode("utf-8", "replace").decode()
    if name in ("", ".", "..") or "/" in name or "\0" in name or len(name.encode()) > 255:
        raise ValueError(f"The sender used a bad file name: {name[:60]!r}")
    name = re.sub(r"[\x00-\x1f\x7f]", "_", name)  # codes that a terminal would obey
    if os.name == "nt":
        name = re.sub(r'[<>:"|?*\\]', "_", name).rstrip(". ") or "_"
        if re.match(r"(?i)(con|prn|aux|nul|com\d|lpt\d)(\.|$)", name):
            name = "_" + name
    return name


def free_path(folder, name):
    """name in folder, or "name (2)" and so on if that is taken."""
    stem, suffix = os.path.splitext(name)
    for i in range(1, 10_000):
        path = folder / (name if i == 1 else f"{stem} ({i}){suffix}")
        if not os.path.lexists(path):
            return path
    raise OSError("Too many files with this name")


SET_TIME_BY_FD = os.utime in os.supports_fd


class Cancelled(Exception):
    pass


class Download:
    def __init__(self, link, folder, own_name=""):
        url = urlsplit(link if "://" in link else "http://" + link)
        token = url.path.strip("/").split("/")[0]
        if url.scheme != "http" or not url.hostname or not re.fullmatch(r"[A-Za-z0-9_-]{6,64}", token):
            raise ValueError("That doesn't look like a peek link")
        self.host, self.port, self.token = url.hostname, url.port or 80, token
        self.folder, self.own_name = Path(folder), own_name
        self.progress = Progress()
        self.status, self.error, self.title, self.path = "starting", "", "", None
        self.count = 0
        self._stop = False
        self._failure = None

    def cancel(self):
        self._stop = True

    def run(self):
        """Does everything. The outcome is in status: done, failed or cancelled."""
        stage = None
        try:
            stage = self._run()
        except Cancelled:
            self.status = "cancelled"
        except Exception as e:  # whatever the other side sent, this ends with an answer
            self.status, self.error = "failed", str(e) or type(e).__name__
        finally:
            self.progress.finish()
            if stage is None and self._stage:
                shutil.rmtree(self._stage, ignore_errors=True)  # only ever our own unfinished copy
        return self.status == "done"

    _stage = None

    def _connect(self):
        return http.client.HTTPConnection(self.host, self.port, timeout=30)

    def _headers(self):
        return {"X-Peek": self.own_name.encode("ascii", "replace").decode() or "1"}

    def _manifest(self):
        connection = self._connect()
        try:
            connection.request("GET", f"/{self.token}/~peek/manifest", headers=self._headers())
            response = connection.getresponse()
            if response.status != 200:
                raise ValueError("This isn't being shared any more. Ask for a new link.")
            data = response.read(256_000_001)
            if len(data) > 256_000_000:
                raise ValueError("Too many files")
            return json.loads(data)
        finally:
            connection.close()

    def _run(self):
        manifest = self._manifest()
        self.title = safe_name(str(manifest["name"]))
        ident, files, taken = str(int(manifest["id"])), [], set()
        for rel, size, modified in manifest["files"]:
            if type(rel) is not str or type(size) is not int or size < 0:
                raise ValueError("The sender's file list is damaged")
            parts = [safe_name(p) for p in rel.split("/")]
            # Two names that differ only in case are one file on many disks.
            stem, suffix = os.path.splitext(parts[-1])
            for i in range(2, 10_000):
                key = unicodedata.normalize("NFC", "/".join(parts)).casefold()
                if key not in taken:
                    break
                parts[-1] = f"{stem} ({i}){suffix}"
            taken.add(key)
            modified = float(modified)
            files.append(("/".join(parts), size, modified if 0 <= modified < 1 << 33 else 0.0))
        if not manifest["folder"] and len(files) != 1:
            raise ValueError("The sender's file list is damaged")
        self.count, total = len(files), sum(f[1] for f in files)
        self.folder.mkdir(parents=True, exist_ok=True)
        if total > shutil.disk_usage(self.folder).free:
            raise OSError(f"Not enough space: this needs {human(total)}")
        self.progress.total = total

        self._stage = stage = free_path(self.folder, f".{self.title[:80]}.peek-part")
        stage.mkdir()
        for parent in {os.path.dirname(rel) for rel, _, _ in files}:
            (stage / parent).mkdir(parents=True, exist_ok=True)
        self._where = [os.path.join(stage, rel) for rel, _, _ in files]
        self._dated = bytearray(len(files))
        for where, (_, size, _) in zip(self._where, files):
            if not size:
                open(where, "wb").close()
        if total:
            self.status = "running"
            self._fetch(ident, files, total)
        for where, dated, (_, _, modified) in zip(self._where, self._dated, files):
            if dated:
                continue
            try:
                os.utime(where, (modified, modified))
            except (OSError, OverflowError, ValueError):
                pass
        final = free_path(self.folder, self.title)
        if manifest["folder"]:
            stage.rename(final)
        else:
            (stage / files[0][0]).rename(final)
            stage.rmdir()
        self.path, self.status = final, "done"
        return final

    def _fetch(self, ident, files, total):
        starts = [0, *accumulate(f[1] for f in files)]
        pieces = queue.SimpleQueue()
        at = 0
        while at < total:
            last = bisect.bisect_right(starts, at) - 1 + PIECE_FILES
            end = min(at + PIECE, starts[min(last, len(files))])
            pieces.put((at, end))
            at = end
        workers = [threading.Thread(target=self._work, args=(ident, files, starts, pieces), daemon=True)
                   for _ in range(min(CONNECTIONS, pieces.qsize()))]
        for w in workers:
            w.start()
        for w in workers:
            w.join()
        if self._failure:
            raise self._failure
        if self._stop:
            raise Cancelled

    def _work(self, ident, files, starts, pieces):
        connection, buffer = self._connect(), memoryview(bytearray(1 << 20))
        try:
            while not self._stop and not self._failure:
                try:
                    at, end = pieces.get_nowait()
                except queue.Empty:
                    return
                tries, moved = 0, time.monotonic()
                while at < end and not self._stop and not self._failure:
                    before, answered = at, False
                    try:
                        connection.request("GET", f"/{self.token}/~peek/stream?id={ident}",
                                           headers={**self._headers(), "Range": f"bytes={at}-{end - 1}"})
                        response, answered = connection.getresponse(), True
                        if response.status != 206:
                            raise ValueError("The sender stopped sharing, or the files changed")
                        at = self._save(response, at, end, files, starts, buffer)
                        if at < end:
                            raise ConnectionError("The connection was lost")
                    except (OSError, http.client.HTTPException) as e:
                        connection.close()  # the next request opens a new one
                        if at > before:
                            tries, moved = 0, time.monotonic()
                        tries += 1
                        # Refused means the sender is gone. No answer at all may be Wi-Fi that comes back.
                        patient = (not answered and not isinstance(e, ConnectionRefusedError)
                                   and time.monotonic() - moved < PATIENCE)
                        if tries >= TRIES and not patient:
                            raise
                        time.sleep(min(0.3 * tries, 3))
        except Exception as e:
            self._failure = self._failure or e
        finally:
            connection.close()

    def _save(self, response, at, end, files, starts, buffer):
        """Writes the stream from `at` into the right files; returns where it got to.

        Reads big blocks and cuts them into files, not the other way around: that
        is what makes thousands of tiny files quick."""
        i, fd = bisect.bisect_right(starts, at) - 1, -1
        begun = at
        flags = os.O_WRONLY | os.O_CREAT | getattr(os, "O_BINARY", 0)
        try:
            while at < end and not self._stop:
                try:
                    n = response.readinto(buffer[:min(len(buffer), end - at)])
                except (ConnectionError, TimeoutError, http.client.HTTPException):
                    return at  # keep what arrived; the caller asks again from here
                if not n:
                    return at
                block = buffer[:n]
                while block:
                    if at >= starts[i + 1]:  # on to the next file, past any empty ones
                        i = bisect.bisect_right(starts, at, i) - 1
                    if fd < 0:
                        fd = os.open(self._where[i], flags, 0o644)
                        if at > starts[i]:
                            os.lseek(fd, at - starts[i], os.SEEK_SET)
                    wrote = os.write(fd, block[:starts[i + 1] - at])
                    block = block[wrote:]
                    at += wrote
                    if at == starts[i + 1]:
                        if SET_TIME_BY_FD and starts[i] >= begun:  # all of it came through here
                            os.utime(fd, (files[i][2], files[i][2]))
                            self._dated[i] = 1
                        os.close(fd)
                        fd = -1
                self.progress.add(n)
        finally:
            if fd >= 0:
                os.close(fd)
        return at
