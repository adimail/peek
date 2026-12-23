"""Rendered previews, kept while the file on disk stays the same."""
import threading
from collections import OrderedDict
from concurrent.futures import Future


def _size(preview):
    stream = getattr(preview, "stream", None)
    return len(preview.body) + (stream.size() if stream else 0)


class RenderCache:
    """At most `count` entries and `size` characters. Safe to share between threads:
    two requests for the same file (hover, then click) do the work once."""

    def __init__(self, count=64, size=48_000_000):
        self.count, self.size = count, size
        self._items = OrderedDict()
        self._lock = threading.Lock()

    def get(self, path, make):
        stat = path.stat()
        key = (str(path), stat.st_mtime_ns, stat.st_size)
        with self._lock:
            future = self._items.get(key)
            mine = future is None
            if mine:
                for old in [k for k in self._items if k[0] == key[0] and self._items[k].done()]:
                    del self._items[old]  # the file as it was before
                future = self._items[key] = Future()
            self._items.move_to_end(key)
        if mine:
            try:
                future.set_result(make())
            except BaseException as e:
                future.set_exception(e)
                with self._lock:
                    self._items.pop(key, None)
            self._trim()
        return future.result()

    def _trim(self):
        with self._lock:
            sizes = {k: _size(f.result()) for k, f in self._items.items()
                     if f.done() and not f.exception()}
            total = sum(sizes.values())
            for key in list(sizes)[:-1]:  # oldest first, always keep the newest
                if len(self._items) <= self.count and total <= self.size:
                    break
                total -= sizes[key]
                del self._items[key]
