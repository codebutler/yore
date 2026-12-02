"""Read ROUTE 66 R66MAP vector blocks and check every declared extent."""
import argparse
from collections import Counter
from pathlib import Path
import re
import struct


def check(condition, position, detail):
    if not condition:
        raise ValueError(f"byte {position}: {detail}")


def tiles(data):
    start = 0
    while start < len(data):
        version, size, count = struct.unpack_from("<III", data, start)
        end = start + size
        check(version == 1 and count > 0 and 12 + 8 * count <= size
              and end <= len(data), start, "invalid tile extent")
        cursor = start + 12 + 8 * count
        layers = {}
        for index in range(count):
            tag, offset = struct.unpack_from("<4sI", data, start + 12 + index * 8)
            name = bytes(c ^ 0x3b for c in tag).decode("ascii")
            check(start + offset == cursor and cursor + 4 <= end and name not in layers,
                  cursor, "invalid layer directory")
            length, = struct.unpack_from("<I", data, cursor)
            layers[name] = (cursor + 4, cursor + 4 + length)
            check(cursor + 4 + length <= end, cursor, "layer exceeds tile")
            cursor += 4 + length
        check(cursor == end and "INFO" in layers, start, "incomplete tile")
        a, b = layers.pop("INFO")
        info = bytes(c ^ 0x3b for c in data[a:b])
        match = re.fullmatch(rb"\(R66MAP(\d+)\)\((-?\d+) (-?\d+) (-?\d+) (-?\d+)\)", info)
        check(match, a, "invalid INFO bounds")
        scale, west, east, south, north = map(int, match.groups())
        check(west < east and south < north, a, "inverted bounds")
        yield scale, (west, east, south, north), layers
        start = end


def shapes(data, start, end):
    while start < end:
        check(start + 4 <= end, start, "short shape header")
        count, kind = struct.unpack_from("<HH", data, start)
        stop = start + 4 + count * 4
        check(kind in (0x5300, 0x4600, 0x6b00) and count and stop <= end,
              start, "invalid shape opcode or point count")
        yield chr(kind >> 8), memoryview(data)[start + 4:stop]
        start = stop


def verify(path):
    data = path.read_bytes()
    counts = Counter()
    for _, _, layers in tiles(data):
        counts["tiles"] += 1
        for start, end in layers.values():
            counts["drawing layers"] += 1
            for kind, payload in shapes(data, start, end):
                counts[kind] += 1
                if kind in ("S", "F"):
                    counts["points"] += len(payload) // 4
    check(counts["tiles"], 0, "empty map")
    print(path.name, dict(counts))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdl", type=Path, nargs="+")
    for path in parser.parse_args().pdl:
        verify(path)
