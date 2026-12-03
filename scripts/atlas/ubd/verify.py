"""Read extracted UBD media and print aggregate diagnostics. See the catalogue."""

import argparse
import re
import sqlite3
import struct
from collections import defaultdict
from pathlib import Path

import shapefile
from pyproj import Transformer
from shapely import from_wkb, transform
from shapely.geometry import Point, shape


def require(condition, context):
    if not condition:
        raise ValueError(context)


def boundaries(path, year):
    polygons = defaultdict(list)
    if year == 2001:
        with sqlite3.connect(path.resolve().as_uri() + "?immutable=1", uri=True) as db:
            for name, blob in db.execute(
                "SELECT SSC_NAME_2001, SHAPE FROM state_suburb_2001 WHERE STE_CODE_2001='1'"
            ):
                envelope = (blob[3] >> 1) & 7
                offset = 8 + (0, 32, 48, 48, 64)[envelope]
                polygons[name.upper()].append(from_wkb(blob[offset:]))
    else:
        with shapefile.Reader(str(path), encoding="latin1") as reader:
            for row in reader.iterShapeRecords():
                if row.record.STATE_2006 == "1":
                    polygons[row.record.NAME_2006.upper()].append(
                        shape(row.shape.__geo_interface__)
                    )
    return polygons


def tiles(files, year):
    tables = sorted(
        name for name in files if re.fullmatch(r"(key|map[12]?)\.off\d?", name)
    )
    require(len(tables) == (4 if year == 2001 else 12), "offset table inventory")
    for table in tables:
        offsets = files[table].read_bytes()
        descriptors = []
        level_size = last = total = blocks = 0
        for i, (end,) in enumerate(struct.iter_unpack("<I", offsets)):
            if end == 0:
                if i:
                    descriptors.append((4 * (level_size + 1), last))
                    total += last
                level_size = 0
            else:
                require(i and end > last, (table, i, end))
                level_size += 1
                blocks += 1
            last = end
        descriptors.append((4 * (level_size + 1), last))
        total += last
        require(total == files[table.replace(".off", ".cmp")].stat().st_size, table)
        sizes = [length // 4 - 1 for length, _ in descriptors]
        require(sizes == [sizes[0] * 4**i for i in range(len(sizes))], table)
        if year == 2006:
            lines = files[table.replace(".off", ".txt")].read_text().splitlines()
            width, height = map(int, lines[1].split(","))
            require(width * height == sizes[0] * 1024**2, table)
            require(
                descriptors[:-1]
                == [tuple(map(int, row.split(","))) for row in lines[2:6]],
                table,
            )
        print(table, sizes, blocks, "blocks,", total, "bytes")


def grid(files):
    data = files["grid.dat"].read_bytes()
    index = files["grid.ind"].read_bytes()
    for n, (_, _, _, start, xmin, xmax, ymin, ymax) in enumerate(
        struct.iter_unpack("<4sHHI4i", index)
    ):
        require(start == 5 * n, ("grid start", n))
        points = list(struct.iter_unpack("<ii", data[start * 8 : start * 8 + 40]))
        x, y = zip(*points)
        require(len(points) == 5 and points[0] == points[-1], ("ring", n))
        require(
            (min(x), max(x), min(y), max(y)) == (xmin, xmax, ymin, ymax), ("bounds", n)
        )
    require(len(data) == len(index) // 28 * 40, "grid end")
    print(len(index) // 28, "closed grid cells")


def road_controls(path, year):
    lines = defaultdict(list)
    project = Transformer.from_crs(4283, 20256, always_xy=True).transform
    with shapefile.Reader(str(path), encoding="latin1") as reader:
        for row in reader.iterShapeRecords(bbox=(149.8, -35.1, 152.3, -32.3)):
            date_fields = (row.record.FEATREL, row.record.ATTRREL)
            if row.record.NAME and all(d and d.year <= year for d in date_fields):
                lines[row.record.NAME.upper()].append(
                    transform(
                        shape(row.shape.__geo_interface__), project, interleaved=False
                    )
                )
    return lines


def lookup(files, suffix, polygons, roads, year):
    def read(name):
        return files[name + suffix].read_bytes()

    suburbs = [
        re.sub(r" \(\d{4}\)$", "", s.strip('"')).upper()
        for s in read("suburb").decode("cp1252").splitlines()
    ]
    street_bytes = read("streets_n")
    require(len(street_bytes) % 40 == 0, "street record width")
    streets = [
        street_bytes[i : i + 40].decode("cp1252").strip()
        for i in range(0, len(street_bytes), 40)
    ]
    locations = list(struct.iter_unpack("<ff", read("streets_r")))
    easts = struct.iter_unpack("<f", read("suburb.e"))
    norths = struct.iter_unpack("<f", read("suburb.n"))
    centers = [(x, y) for (x,), (y,) in zip(easts, norths, strict=True)]
    require(
        len(centers) == len(suburbs) and len(streets) == len(locations), "point counts"
    )

    if year == 2001:
        names = read("streets.st").decode("cp1252").splitlines()
        lengths = struct.iter_unpack("<H", read("streets.ls"))
        starts = struct.iter_unpack("<I", read("streets.lw"))
        offset = 0
        for name, (count,), (start,) in zip(names, lengths, starts, strict=True):
            require(count and start == offset, ("name slice", start))
            for row in streets[start : start + count]:
                require(row.startswith(name + " "), ("street prefix", start))
            offset += count
        require(offset == len(streets), "street slice coverage")
        print(len(names), "street name groups")

    known = set(suburbs)
    # Use the longest complete locality suffix in the same directory.
    street_localities = []
    for street in streets:
        words = street.upper().split()
        street_localities.append(
            next(
                (
                    s
                    for i in range(1, len(words))
                    if (s := " ".join(words[i:])) in known
                ),
                "",
            )
        )
    short_types = {"HWY": "HIGHWAY", "RD": "ROAD", "ST": "STREET", "AV": "AVENUE"}
    same_name = near = 0
    for street, locality, xy in zip(streets, street_localities, locations, strict=True):
        if not locality or xy[1] < 6000000:
            continue
        words = street.upper().removesuffix(" " + locality).split()
        words[-1] = short_types.get(words[-1], words[-1])
        lines = roads.get(" ".join(words))
        if lines:
            same_name += 1
            near += any(line.distance(Point(xy)) <= 250 for line in lines)
    print(suffix or "base", "GA road name matches", same_name, "within 250 m", near)
    for label, names, coords in [
        ("suburbs", suburbs, centers),
        ("streets", street_localities, locations),
    ]:
        inside = [0, 0]
        transforms = [
            Transformer.from_crs(zone, 4283, always_xy=True) for zone in (28356, 20256)
        ]
        matched = 0
        for index, (name, (x, y)) in enumerate(zip(names, coords, strict=True)):
            if year == 2001 and label == "streets" and index == 7580:
                require(x == y == 286561, "known invalid northing")
                continue
            require(200000 < x < 500000 and 6000000 < y < 6500000, (label, x, y))
            if name in polygons:
                matched += 1
                for i, t in enumerate(transforms):
                    point = Point(t.transform(x, y))
                    inside[i] += any(p.covers(point) for p in polygons[name])
        print(
            suffix or "base",
            label,
            len(coords),
            "matched",
            matched,
            "inside MGA94 / AMG66",
            *inside,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("year", type=int, choices=(2001, 2006))
    parser.add_argument("payload", type=Path)
    parser.add_argument("boundary", type=Path)
    parser.add_argument("roads", type=Path)
    args = parser.parse_args()
    files = {
        re.sub(r"^output\.\d+\.Group\d+_", "", f.name).lower(): f
        for f in args.payload.iterdir()
        if f.is_file()
    }
    tiles(files, args.year)
    if args.year == 2006:
        grid(files)
    polygons = boundaries(args.boundary, args.year)
    roads = road_controls(args.roads, args.year)
    for suffix in ("",) if args.year == 2001 else ("", "1", "2", "3"):
        lookup(files, suffix, polygons, roads, args.year)


if __name__ == "__main__":
    main()
