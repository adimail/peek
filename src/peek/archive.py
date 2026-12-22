"""A zip made while it is sent. Files are stored, not compressed, so the size is
known up front (browsers can show progress) and bodies go straight from disk."""
import os
import struct
import time
import zlib
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from itertools import islice

BIG = 0xFFFFFFFF
SMALL = 128 * 1024
AHEAD = 6  # checksums worked out in advance


def _checksum(path):
    crc = 0
    with open(path, "rb", buffering=0) as f:
        buffer = memoryview(bytearray(1 << 20))
        while n := f.readinto(buffer):
            crc = zlib.crc32(buffer[:n], crc)
    return crc


class Zip:
    def __init__(self, files):
        """files: [(name in the zip, path, size, modified)]"""
        self.files, self.starts, offset = [], [], 0
        for name, path, size, modified in files:
            encoded = name.encode("utf-8", "replace")
            self.files.append((encoded, path, size, self._dos_time(modified)))
            self.starts.append(offset)
            offset += len(self._local(encoded, size, 0, 0)) + size
        self.body = offset
        self.size = offset + len(self._directory([0] * len(self.files)))

    @staticmethod
    def _dos_time(modified):
        t = time.localtime(max(modified, 315532800 + 86400))
        return ((min(t.tm_year, 2107) - 1980) << 25 | t.tm_mon << 21 | t.tm_mday << 16
                | t.tm_hour << 11 | t.tm_min << 5 | t.tm_sec // 2)

    @staticmethod
    def _local(name, size, stamp, crc):
        extra = struct.pack("<HHQQ", 1, 16, size, size) if size >= BIG else b""
        short = min(size, BIG)
        return struct.pack("<IHHHIIIIHH", 0x04034B50, 45 if extra else 20, 0x800, 0, stamp, crc,
                           short, short, len(name), len(extra)) + name + extra

    def _directory(self, checksums):
        parts = []
        for (name, _, size, stamp), start, crc in zip(self.files, self.starts, checksums):
            wide = ([size, size] if size >= BIG else []) + ([start] if start >= BIG else [])
            extra = struct.pack(f"<HH{len(wide)}Q", 1, 8 * len(wide), *wide) if wide else b""
            short = min(size, BIG)
            parts.append(struct.pack("<IHHHHIIIIHHHHHII", 0x02014B50, 3 << 8 | 45, 45 if wide else 20,
                                     0x800, 0, stamp, crc, short, short, len(name), len(extra), 0, 0, 0,
                                     0o100644 << 16, min(start, BIG)) + name + extra)
        table, count = b"".join(parts), len(parts)
        end = b""
        if count >= 0xFFFF or self.body >= BIG or len(table) >= BIG:
            end = struct.pack("<IQHHIIQQQQ", 0x06064B50, 44, 45, 45, 0, 0, count, count, len(table),
                              self.body)
            end += struct.pack("<IIQI", 0x07064B50, 0, self.body + len(table), 1)
        end += struct.pack("<IHHHHIIH", 0x06054B50, 0, 0, min(count, 0xFFFF), min(count, 0xFFFF),
                           min(len(table), BIG), min(self.body, BIG), 0)
        return table + end

    def send(self, write, send_file):
        """send_file(file, start, count) returns False when it could not send it all."""
        checksums, waiting, small = [], deque(), bytearray()
        large = iter([path for _, path, size, _ in self.files if size > SMALL])
        pool = ThreadPoolExecutor(2)

        def flush():
            if small:
                write(small)
                small.clear()

        try:
            for name, path, size, stamp in self.files:
                with open(path, "rb", buffering=0) as f:
                    if os.fstat(f.fileno()).st_size != size:
                        return False
                    if size <= SMALL:  # many of these fill whole packets together
                        data = f.read() if size else b""
                        if len(data) != size:
                            return False
                        crc = zlib.crc32(data)
                        small += self._local(name, size, stamp, crc)
                        small += data
                        if len(small) >= 1 << 20:
                            flush()
                    else:
                        for upcoming in islice(large, AHEAD - len(waiting)):
                            waiting.append(pool.submit(_checksum, upcoming))
                        flush()
                        crc = waiting.popleft().result()
                        write(self._local(name, size, stamp, crc))
                        if not send_file(f, 0, size):
                            return False
                checksums.append(crc)
            flush()
            write(self._directory(checksums))
            return True
        finally:
            pool.shutdown(wait=False, cancel_futures=True)
