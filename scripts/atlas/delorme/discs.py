"""Check both early editions' vector directories and place records, and Deluxe's display index."""

import argparse
from collections import defaultdict
import math
from pathlib import Path
import struct
import zipfile

from route import degrees, require


def places_1991(root):
    for path in sorted((root / "GAZ").glob("??.GAZ")):
        data = path.read_bytes()
        pos = previous = 0
        while pos < len(data):
            back, size = struct.unpack_from("<HH", data, pos)
            require(
                back == previous and size > 12 and pos + size <= len(data), (path, pos)
            )
            raw = data[pos + 4 : pos + size - 8]
            y, x = struct.unpack_from("<II", data, pos + size - 8)
            yield (path.stem, raw.decode("latin1").upper()), degrees(x, y)
            pos += size
            previous = size


def places_1993(root, stem):
    data = (root / "GAZ" / (stem + ".DAT")).read_bytes()
    index = (root / "GAZ" / (stem + ".IDX")).read_bytes()
    count, indexsize = struct.unpack_from("<II", index)
    require(indexsize == len(index) - 8, stem)
    pos = seen = 0
    name = b""
    while pos < len(data):
        prefix, suffix = data[pos : pos + 2]
        end = pos + 2 + suffix
        require(prefix <= len(name) and end + 13 <= len(data), (stem, pos))
        name = name[:prefix] + data[pos + 2 : end]
        state = data[end : end + 2].decode("latin1")
        y, x = struct.unpack_from("<II", data, end + 2)
        yield (state, name.decode("latin1").upper()), degrees(x, y)
        pos = end + 13
        seen += 1
    require(count == seen, stem)


def compare(rows, archive):
    unique = defaultdict(list)
    bad = total = 0
    for key, point in rows:
        lon, lat = point
        total += 1
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            unique[key].append(point)
        else:
            bad += 1
    distances = []
    with zipfile.ZipFile(archive) as z:
        for row in z.read("places.txt").decode("latin1").splitlines():
            name = row[9:76].strip().upper()
            for suffix in (" CITY", " CDP", " TOWN", " BOROUGH", " VILLAGE"):
                if name.endswith(suffix):
                    name = name[: -len(suffix)]
                    break
            matches = unique.get((row[76:78], name), [])
            if len(matches) == 1:
                lat, lon = [int(s) / 1e6 for s in row.split()[-2:]]
                dx = (matches[0][0] - lon) * 111195 * math.cos(math.radians(lat))
                distances.append(math.hypot(dx, (matches[0][1] - lat) * 111195))
    distances.sort()
    require(distances, "place control")
    print(
        total,
        "place records,",
        bad,
        "out of bounds,",
        len(distances),
        "matched Census rows,",
        sum(d <= 5000 for d in distances),
        "within 5 km, median",
        round(distances[len(distances) // 2]),
        "m",
    )


def early(root, stems):
    for stem in stems:
        data = (root / (stem + ".DAT")).read_bytes()
        data_size = len(data)
        unknown = []
        entries = struct.iter_unpack("<12sIIH", (root / (stem + ".IND")).read_bytes())
        ranges = []
        for name, start, end, reserved in entries:
            require(0 <= start < end <= data_size and reserved == 0, (stem, name))
            ranges.append((start, end))
            if stem == "M1":
                continue
            version, types, *groups = data[start : start + 6]
            if version not in (1, 3, 7):
                # Eight WEST entries point one byte before a plausible header.
                # Report the anomaly without consuming the next member's byte.
                shifted = data[start + 1 : start + 7]
                enddir = start + 7 + 4 * sum(shifted[2:])
                require(stem == "WEST" and shifted[0] == 1 and enddir <= end, name)
                lengths = struct.iter_unpack("<HH", data[start + 7 : enddir])
                require(
                    enddir + shifted[1] + sum(size for size, _ in lengths) == end + 1,
                    name,
                )
                unknown.append(name.decode("ascii"))
                continue
            directory = start + 6 + 4 * sum(groups)
            require(directory <= end, (stem, name))
            blocks = struct.iter_unpack("<HH", data[start + 6 : directory])
            payload = sum(size for size, _ in blocks)
            require(
                directory + payload + types * (6 if version == 7 else 1) == end,
                (stem, name),
            )

        prev = gaps = 0
        for start, end in sorted(ranges):
            require(prev <= start, (stem, start))
            gaps += start - prev
            prev = end
        gaps += data_size - prev
        print(
            stem,
            len(ranges),
            "blocks,",
            gaps,
            "unindexed bytes",
            "unknown street headers",
            unknown,
        )


def display(root):
    data = (root / "Data" / "VEC.VI").read_bytes()
    with (root / "Data" / "VEC.V").open("rb") as vector:
        length = vector.seek(0, 2)
        pos = 5
        tables = []
        for _ in range(data[0]):
            low, high, count = struct.unpack_from("<BBH", data, pos)
            require(low == high, pos)
            pos += 4
            for _ in range(count):
                w, n, e, s, offset = struct.unpack_from("<IIIII", data, pos)
                require(w <= e and n <= s, pos)
                tables.append(offset)
                pos += 20
        require(pos == tables[0], "VEC.VI directory end")
        blocks = empty = 0
        previous = 0
        for start, end in zip(tables, tables[1:] + [len(data)]):
            require(start < end, start)
            offsets = [x for (x,) in struct.iter_unpack("<I", data[start:end])]
            require(offsets[0] == previous, start)
            for a, b in zip(offsets, offsets[1:]):
                require(a <= b <= length, a)
                if a == b:
                    empty += 1
                else:
                    vector.seek(a)
                    require(
                        b - a >= 2 and vector.read(2) in (b"\x06\x0b", b"\x06\x0c"), a
                    )
                    blocks += 1
            previous = offsets[-1]
        require(previous == length, "VEC.V EOF")
        print(
            len(tables),
            "display directories,",
            blocks,
            "nonempty and",
            empty,
            "empty slots",
        )


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    for name in ("v1", "v2", "deluxe_data", "places_zip"):
        args.add_argument(name, type=Path)
    paths = args.parse_args()
    early(paths.v1, ("M1", "WEST", "3_9J", "22103"))
    early(paths.v2, ("ST21113B", "ST2M1T9B"))
    compare(places_1991(paths.v1), paths.places_zip)
    for stem in ("PLACE", "PLACE2"):
        compare(places_1993(paths.v2, stem), paths.places_zip)
    display(paths.deluxe_data)
