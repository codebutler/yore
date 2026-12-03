"""Read-only qualification of the two DVDs in #2538. Emits aggregate counts only."""

import argparse
from collections import Counter, defaultdict
import hashlib
import mmap
import re
import struct
import subprocess
from zipfile import ZipFile


def check(ok, message):
    if not ok:
        raise ValueError(message)


def inventory(path):
    listing = subprocess.check_output(
        [
            "xorriso",
            "-indev",
            path,
            "-find",
            "/",
            "-type",
            "f",
            "-exec",
            "report_lba",
            "--",
        ],
        text=True,
    )
    files = {}
    for line in listing.splitlines():
        if line.startswith("File data lba:"):
            match = re.fullmatch(
                r"File data lba:\s+0 ,\s*(\d+) ,\s*\d+ ,\s*(\d+) , '/([^']+)'", line
            )
            check(match, "unsupported ISO extent")
            lba, length, name = match.groups()
            check(name.upper() not in files, "duplicate ISO name")
            files[name.upper()] = (int(lba) * 2048, int(length))
    return files


def road_control(path, county, include_type=True):
    with ZipFile(path) as archive:
        (member,) = [
            n for n in archive.namelist() if n.upper().endswith(county + ".RT1")
        ]
        for line in archive.read(member).splitlines():
            if line[55:56] == b"A" and line[19:49].strip():
                name = line[19:49].strip().upper()
                if include_type:
                    name += line[49:53].strip().upper()
                ends = [
                    (int(line[i : i + 10]) / 1e6, int(line[i + 10 : i + 19]) / 1e6)
                    for i in (190, 209)
                ]
                yield name, ends


def coordinate(record, pos):
    if record[pos] < 240:
        return struct.unpack_from(">H", record, pos)[0], pos + 2
    check(pos + 3 <= len(record), "truncated extended coordinate")
    return 61440 + (int.from_bytes(record[pos : pos + 3], "big") & 0xFFFFF), pos + 3


def count_record_blocks(parcel, descriptor, visit=None):
    table, count, _, blocks, shift, _, first, _ = struct.unpack_from(
        ">HHIBBHHH", parcel, descriptor
    )
    records_per_block = 1 << shift
    check(blocks == (count + records_per_block - 1) // records_per_block, "block count")
    previous_end = first
    for i in range(blocks):
        (offset,) = struct.unpack_from(">H", parcel, table + 2 * i)
        n = min(records_per_block, count - i * records_per_block)
        header_size = parcel[offset]
        length_bytes = iter(parcel[offset + 1 : offset + header_size])
        lengths = []
        for value in length_bytes:
            if value >= 240:
                tail = next(length_bytes, None)
                check(tail is not None, "truncated record length")
                value = 240 + (value - 240) * 256 + tail
            lengths.append(value)
        check(offset == previous_end and len(lengths) == n, "block length table")
        previous_end = offset + header_size + sum(lengths)
        check(previous_end <= len(parcel), "record block crosses parcel end")
        if visit:
            cursor = offset + header_size
            for length in lengths:
                visit(parcel[cursor : cursor + length])
                cursor += length
    return count


def route_parcels(image, start, size, controls):
    # Each block repeats its 256-byte address. The high byte encodes its
    # stored length less eight units on these five regional files.
    address = struct.unpack_from(">I", image, start + 2048)[0] & 0xFFFFFF
    check(0 < address * 256 < size, "invalid region index root")
    root_id = struct.unpack_from(">I", image, start + 2048)[0]
    check(
        struct.unpack_from(">I", image, start + address * 256)[0] == root_id,
        "region root reference",
    )
    counts = Counter()
    endpoints = {
        tuple(round(v * 100000) for v in point)
        for _, ends in controls
        for point in ends
    }
    near = defaultdict(set)
    for x, y in endpoints:
        near[(x // 100, y // 100)].add((x, y))
    county_min_x, county_max_x = (
        min(x for x, y in endpoints),
        max(x for x, y in endpoints),
    )
    county_min_y, county_max_y = (
        min(y for x, y in endpoints),
        max(y for x, y in endpoints),
    )
    local_nodes = set()
    indexed_names = set()

    records = Counter()
    codecs = Counter()
    while address * 256 + 8 <= size:
        pos = start + address * 256
        identifier, _, kind, _ = struct.unpack_from(">IHBB", image, pos)
        if size - address * 256 < 2048:
            # Regional files end on ISO sectors, parcels on 256-byte units.
            break
        check(identifier & 0xFFFFFF == address, "parcel self-address mismatch")
        address += (identifier >> 24) + 8
        check(address * 256 <= size, "parcel overruns region")
        counts[kind] += 1
        parcel_size = ((identifier >> 24) + 8) * 256
        bits = int.from_bytes(image[pos + 9 : pos + 12], "big")
        codec, payload = struct.unpack_from(">HH", image, pos + 12)
        codecs[codec] += 1
        check(
            payload * 8 + bits <= parcel_size * 8, "compressed payload exceeds parcel"
        )
        if kind == 254 and codec == 0:
            nkeys, width = struct.unpack_from(">HH", image, pos + 20)
            check(
                width == 10 and 32 + nkeys * width <= parcel_size,
                "alphabetic key table",
            )
            for j in range(nkeys):
                begin = pos + 32 + j * width
                key = image[begin : begin + width]
                # A NUL before the end rules out truncation at the key width.
                basename, terminator, _ = key.partition(b"\0")
                if terminator and basename.isalpha():
                    indexed_names.add(basename)
        if kind == 0 and image[pos + 91] == 0 and codec == 0:
            parcel = image[pos : pos + parcel_size]
            west, south, east, north = struct.unpack_from(">4i", parcel, 32)
            scale = parcel[90]

            def visit_node(record):
                check(len(record) >= 6, "short node record")
                lat, i = coordinate(record, 2)
                lon, _ = coordinate(record, i)
                x, y = west + (lon << scale), south + (lat << scale)
                check(x <= east and y <= north, "node outside parcel")
                if (
                    county_min_x <= x <= county_max_x
                    and county_min_y <= y <= county_max_y
                ):
                    local_nodes.add((x, y))

            records["nodes"] += count_record_blocks(parcel, 92, visit_node)
            records["segments"] += count_record_blocks(parcel, 108)
            records["uncompressed base parcels"] += 1
        if kind == 0:
            w, s, e, n = struct.unpack_from(">4i", image, pos + 32)
            check(
                -18000000 <= w < e <= 18000000 and -9000000 <= s < n <= 9000000,
                "route rectangle",
            )
    tail = image[start + address * 256 : start + size]
    check(
        len(tail) < 2048 and all(v == 255 for v in tail),
        "invalid region sector padding",
    )
    print(
        "short alphabetic basename keys",
        len(indexed_names),
        "shared with county",
        len(indexed_names & {name for name, _ in controls}),
    )
    for shift in (0, 5000):
        hits = 0
        for x, y in local_nodes:
            x += shift
            hits += any(
                abs(tx - x) <= 30 and abs(ty - y) <= 30
                for i in (-1, 0, 1)
                for j in (-1, 0, 1)
                for tx, ty in near.get((x // 100 + i, y // 100 + j), ())
            )
        print(
            "control window nodes",
            len(local_nodes),
            "within 0.00030 degrees per axis",
            hits,
            "east shift NTU",
            shift,
        )
    print(dict(records), "parcel compression codes", dict(codecs))
    print(
        "consecutive parcels",
        sum(counts.values()),
        "route rectangles",
        counts[0],
        "end unit",
        address,
        "remaining bytes",
        size - address * 256,
        "unique TIGER endpoints",
        len(endpoints),
    )


def inspect_sdal(image, files, control):
    def member(name):
        start, size = files[name]
        return image[start : start + size]

    table = member("MTOC.SDL")
    regions = member("REGION.SDL")
    check(
        regions == member("REGIONS.SDL") and regions[:4] == b"SDAL",
        "region catalogues disagree",
    )
    entries = {}
    for index in range(1, 29):
        pos = 4 + index * 68
        name = table[pos : pos + 16].split(b"\0")[0].decode("ascii")
        check(name in files and name not in entries.values(), "invalid MTOC filename")
        check(
            int.from_bytes(table[pos + 17 : pos + 20], "big") == index, "MTOC ordinal"
        )
        entries[index] = name
    languages = int.from_bytes(regions[27:29], "big")
    pos = 29 + languages * 3
    (count,) = struct.unpack_from(">H", regions, pos)
    masks = {}
    for i in range(count):
        mask, pointer = struct.unpack_from(">HH", regions, pos + 2 + i * 30 + 26)
        check(mask and not (masks.get(pointer, 0) & mask), "duplicate translation")
        masks[pointer] = masks.get(pointer, 0) | mask
    check(
        len(masks) == 5 and all(v == (1 << languages) - 1 for v in masks.values()),
        "incomplete region names",
    )
    controls = list(road_control(control, "47065", include_type=False))
    for index, ptr in enumerate(sorted(masks), 1):
        base = regions[ptr : ptr + 8].split(b"\0")[0].decode("ascii").upper()
        check(
            entries[index] == base + "1.SDL" and entries[index + 6] == base + "0.SDL",
            "region pair",
        )
        start, size = files[entries[index]]
        header = image[start : start + 2048]
        check(
            header[256:].split(b"\0")[0].decode("ascii").upper() == base + "_TM",
            "region database name",
        )
        west, south, east, north = (
            v / 100000 for v in struct.unpack_from(">4i", header, 0x174)
        )
        check(
            -180 <= west < east <= 180 and -90 <= south < north <= 90,
            "regional rectangle",
        )
        inside = sum(
            all(west <= x <= east and south <= y <= north for x, y in ends)
            for _, ends in controls
        )
        print(
            base,
            "control chains wholly within detailed region rectangle",
            inside,
            "/",
            len(controls),
        )
        route_parcels(image, start, size, controls)
    print(
        len(entries),
        "MTOC entries;",
        count,
        "translated labels;",
        len(masks),
        "region pairs",
    )


def inspect_alpine(image, files, control):
    for number in range(3):
        base, size = files[f"DCA0.AR{number}"]
        check(struct.unpack_from("<I", image, base + 8)[0] == size, "AR file size")
        following = image[base + 14 : base + 30].split(b"\0")[0]
        check(
            following == (f"dca0.ar{number + 1}".encode() if number < 2 else b""),
            "AR chain",
        )
        count, index, length, data = struct.unpack_from("<4I", image, base + 32)
        check(
            index == 52 and length == count * 44 and data == index + length,
            "AR directory",
        )
        for i in range(count):
            pos = base + index + i * 44
            extent, offset, aux, aux_length = struct.unpack_from("<4I", image, pos + 24)
            check(data <= offset <= offset + extent <= size, "AR member extent")
            check(aux + aux_length <= size, "AR auxiliary extent")
        print("AR", number, count, "member extents")
    names = set()
    for filename in ("U0130_02.ROA", "U2001_02.CIT", "U2002_02.SIG"):
        base, size = files[filename]
        check(image[base : base + 8] == b"APNHALDB", "Alpine signature")
        (count,) = struct.unpack_from("<H", image, base + 256)
        groups = list(
            struct.iter_unpack("<HHII", image[base + 258 : base + 258 + count * 12])
        )
        check(count and groups[0][2] == 258 + count * 12, "group directory extent")
        end_index = groups[0][3]
        total = 0
        for i, (key, n, index, start) in enumerate(groups):
            next_index, end = groups[i + 1][2:] if i + 1 < count else (end_index, size)
            check(i == 0 or key > groups[i - 1][0], "unsorted group key")
            check(
                index + 6 * n == next_index <= end_index
                and end_index <= start < end <= size,
                "group bounds",
            )
            cursor = 0
            for offset, length in struct.iter_unpack(
                "<IH", image[base + index : base + next_index]
            ):
                check(
                    offset == cursor and length and start + offset + length <= end,
                    "record extent",
                )
                if filename.endswith(".ROA") and key == 0x0430:
                    record = image[
                        base + start + offset : base + start + offset + length
                    ]
                    if record[:5] == b"\x01\x0a\x01\x05\x00":
                        # Simple one-name form with no directional prefix/suffix.
                        suffix = record[5] >> 4
                        if (
                            record[5] & 15 == 0
                            and len(record) == 9 + record[6] + suffix
                        ):
                            names.add(record[9:].upper())
                cursor += length
            check(start + cursor == end, "unaccounted payload")
            total += n
        print(filename, count, "groups;", total, "bounded records")
    controls = list(road_control(control, "12087"))
    base, _ = files["U0001_02.BAS"]
    check(image[base + 280 : base + 288] == b"ALPINE03", "base-map grid")
    origin_y, origin_x, dy, dx, rows, cols = struct.unpack_from(
        "<6i", image, base + 288
    )
    units = 9216000
    check(
        (dy, dx) == (units, units) and rows >= 5 * dy and cols >= 49 * dx,
        "unexpected grid",
    )
    south, west = (origin_y + 4 * dy) / units, (origin_x + 48 * dx) / units
    reference = {
        name
        for name, ends in controls
        if all(west <= x < west + 1 and south <= y < south + 1 for x, y in ends)
    }
    print(
        len(reference & names),
        "shared distinct names;",
        len(names),
        "simple group names;",
        len(reference),
        "TIGER names wholly inside tile;",
        len(controls),
        "named TIGER road chains",
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("edition", choices=["2002", "2003"])
    parser.add_argument("iso")
    parser.add_argument(
        "tiger_zip", help="Matching vintage: Hamilton TN (2002) or Monroe FL (2003)"
    )
    args = parser.parse_args()
    expected_control = {
        "2002": "ee19dea238ab6bbf0b053737dd9b47721f0dfb1570c6d8303caa75adeec876be",
        "2003": "18a9a3dab1ba83dc312a7494fba420e191cb3252599dbd9a159698ead6763775",
    }
    with open(args.tiger_zip, "rb") as control:
        check(
            hashlib.sha256(control.read()).hexdigest()
            == expected_control[args.edition],
            "TIGER archive differs from the period control",
        )
    files = inventory(args.iso)
    with (
        open(args.iso, "rb") as disc,
        mmap.mmap(disc.fileno(), 0, access=mmap.ACCESS_READ) as image,
    ):
        check(
            all(
                0 < start < start + size <= len(image) for start, size in files.values()
            ),
            "ISO file bounds",
        )
        reader = inspect_sdal if args.edition == "2002" else inspect_alpine
        reader(image, files, args.tiger_zip)
