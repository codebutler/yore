"""Check compressed WEUR8 NAMES.DAT pages, object keys and spelling extents."""
from pathlib import Path
import struct
import sys
import zlib

from verify import check


def verify_names(path):
    data = path.read_bytes()
    major, minor, kind, pages, limit, _ = struct.unpack_from("<6I", data)
    check((major, minor, kind, limit) == (1, 3, 100, 2048) and pages > 0, 0, "unexpected header")
    index_end = 24 + pages * 8
    index = list(struct.iter_unpack("<II", data[24:index_end]))
    check(index[0][1] == index_end, 24, "first page offset")
    index.append((1 << 32, len(data)))
    records = spellings = 0
    for (key, start), (next_key, end) in zip(index, index[1:]):
        inflater = zlib.decompressobj()
        block = inflater.decompress(data[start:end], limit + 1)
        check(inflater.eof and not inflater.unused_data and 2 <= len(block) <= limit,
              start, "invalid compressed page")
        count, = struct.unpack_from("<H", block)
        cursor = 2 + 3 * count
        check(count > 0 and cursor < len(block), start, "invalid page directory")
        previous = -1
        for i in range(count):
            delta, offset = struct.unpack_from("<BH", block, 2 + 3 * i)
            check(previous < delta and key + delta < next_key and offset == cursor,
                  start, "invalid object directory")
            previous = delta
            variants = block[cursor]
            cursor += 1
            for _ in range(variants):
                size = block[cursor]
                cursor += 1 + size + 3
            spellings += variants
        check(cursor == len(block), start, "name lengths differ from page extent")
        records += count
    print(f"{pages} pages, {records} name records, {spellings} spellings")


if __name__ == "__main__":
    verify_names(Path(sys.argv[1]))
