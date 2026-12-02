"""Audit City Select TDB records and IMG allocation tables without reading locked geometry."""
import argparse
from collections import Counter
from datetime import date
from pathlib import Path
import struct
import zlib


def check(condition, message):
    if not condition:
        raise ValueError(message)


def catalog(path):
    data = path.read_bytes()
    offset = 0
    counts = Counter()
    tiles = {}
    while offset < len(data):
        kind, length = struct.unpack_from("<BH", data, offset)
        offset += 3
        record = data[offset:offset + length]
        check(len(record) == length, "truncated TDB block")
        offset += length
        counts[hex(kind)] += 1
        if kind == 0x54:
            check(length == 20 and offset == len(data), "misplaced TDB checksum")
            claimed = bytes(record[i] for i in (2, 9, 12, 17))
            checksum = zlib.crc32(data[:offset - length - 3])
            check(checksum == int.from_bytes(claimed, "big"), "TDB CRC mismatch")
        if kind != 0x4c:
            continue
        north, east, south, west = struct.unpack_from("<4i", record, 8)
        check(north >= south and east >= west, "reversed tile bounds")
        name_end = record.index(0, 24)
        parts, count = struct.unpack_from("<HH", record, name_end + 1)
        check(count > 0 and parts == count + 1, "invalid TDB member count")
        sizes = struct.unpack_from(f"<{count}I", record, name_end + 5)
        names = record[name_end + 5 + count * 4 + 7:].rstrip(b"\0").split(b"\0")
        check(len(names) == count, "incorrect number of TDB names")
        members = {name.decode("ascii"): size for name, size in zip(names, sizes)}
        key = names[0].split(b".")[0].decode()
        check(len(members) == count and key not in tiles, "duplicate TDB entry")
        check(all(name.split(".")[0] == key for name in members), "mixed TDB member ids")
        tiles[key] = members
    check(bool(tiles) and counts["0x54"] == 1, "incomplete tile catalog")
    print("TDB blocks", sorted(counts.items()))
    return tiles


def inspect_img(path):
    with path.open("rb") as stream:
        header = stream.read(512)
        if len(header) < 512:
            return
        # Standard container-wide XOR encoding; inspect directory and common headers only.
        table = bytes(x ^ header[0] for x in range(256))
        header = header.translate(table)
        if header[16:22] != b"DSKIMG":
            return
        block = 1 << (header[97] + header[98])
        length = path.stat().st_size
        stream.seek(header[64] * 512)
        directory = stream.read(512).translate(table)
        check(directory[:12] == b"\x01           ", "missing IMG directory")
        end = int.from_bytes(directory[12:16], "little")
        check(stream.tell() <= end <= length and end % 512 == 0, "invalid directory size")
        files = {}
        allocated = set()
        while stream.tell() < end:
            entry = stream.read(512).translate(table)
            if entry[0] == 0 or entry[1:12] == b"           ":
                continue
            check(entry[0] == 1, "invalid directory entry")
            name = entry[1:9].decode().strip() + "." + entry[9:12].decode()
            size = int.from_bytes(entry[12:16], "little")
            part = int.from_bytes(entry[17:19], "little")
            if part == 0:
                check(name not in files, "duplicate IMG member")
                files[name] = (size, [])
            _, blocks = files[name]
            check(len(blocks) == part * 240, "missing IMG allocation part")
            for index in struct.unpack_from("<240H", entry, 32):
                if index == 0xffff:
                    continue
                check(end <= index * block < length and index not in allocated,
                      "overlapping or out-of-range IMG block")
                allocated.add(index)
                blocks.append(index)
        members = {}
        tre = None
        for name, (size, blocks) in files.items():
            check(len(blocks) == (size + block - 1) // block, "incorrect allocated block count")
            members[name] = size
            if name.endswith(".TRE"):
                stream.seek(blocks[0] * block)
                tre = stream.read(21).translate(table)
                check(tre[2:12] == b"GARMIN TRE", "invalid TRE header")
        if tre:
            year, month, day = struct.unpack_from("<HBB", tre, 14)
            return members, tre[13], date(year, month, day), len(allocated)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tdb", type=Path)
    parser.add_argument("payload", type=Path)
    parser.add_argument("--missing", metavar="MEMBER_ID",
                        help="require this exact TDB member id to be absent")
    args = parser.parse_args()
    expected = catalog(args.tdb)
    flags = Counter()
    dates = []
    total_blocks = 0
    overview_count = 0
    for path in sorted(args.payload.rglob("*")):
        if not path.is_file():
            continue
        result = inspect_img(path)
        if not result:
            continue
        members, flag, stamp, blocks = result
        key = next(iter(members)).split(".")[0]
        if key not in expected:
            check(flag == 0 and path.stem.lower() == args.tdb.stem.lower(),
                  "unexpected map outside TDB detail catalog")
            overview_count += 1
            print("overview", path.name, stamp)
            continue
        check(expected.pop(key) == members, f"{path}: TDB/IMG member sizes differ")
        flags[hex(flag)] += 1
        dates.append(stamp)
        total_blocks += blocks
    check(overview_count == 1, "expected exactly one overview")
    missing = {args.missing} if args.missing else set()
    check(set(expected) == missing, f"unmatched TDB member ids: {sorted(expected)}")
    if missing:
        print("confirmed absent", args.missing)
    print("detail TRE flags", sorted(flags.items()), "dates", min(dates), max(dates),
          "allocated detail blocks", total_blocks)


if __name__ == "__main__":
    main()
