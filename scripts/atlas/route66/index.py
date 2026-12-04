"""Cross-check Europe 2000's independent PDI directory against its PDL tiles."""
from pathlib import Path
import struct
import sys

from verify import check, tiles


def verify_index(pdi, pdl):
    index = pdi.read_bytes()
    header = struct.unpack_from(">4I", index)
    check(header[:3] == (1, 3, 211), 0, "unexpected PDI version")
    cursor = 16
    count = entries = 0
    for _, bounds, layers in tiles(pdl.read_bytes()):
        west, south, east, north = struct.unpack_from(">4i", index, cursor)
        check(bounds == (west, east, south, north), cursor, "PDI and INFO bounds differ")
        cursor += 16
        for _ in range(2):
            cursor += 1 + index[cursor]
        size, = struct.unpack_from(">I", index, cursor)
        cursor += 4
        check(size == len(layers), cursor, "PDI drawing layer count")
        for start, _ in layers.values():
            cursor += 1 + index[cursor]
            offset, = struct.unpack_from(">I", index, cursor)
            check(offset == start - 4, cursor, "PDI layer offset")
            cursor += 4
        entries += size
        count += 1
    check(cursor == len(index) and count == header[3], cursor, "PDI extent or tile count")
    print(count, "tiles and", entries, "layer offsets agree")


if __name__ == "__main__":
    verify_index(Path(sys.argv[1]), Path(sys.argv[2]))
