"""Rendered previews, kept while the file on disk stays the same."""
import threading
from collections import OrderedDict
from concurrent.futures import Future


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
            sizes = {k: len(f.result().body) for k, f in self._items.items()
                     if f.done() and not f.exception()}
            total = sum(sizes.values())
            for key in list(sizes)[:-1]:  # oldest first, always keep the newest
                if len(self._items) <= self.count and total <= self.size:
                    break
                total -= sizes[key]
                del self._items[key]
