"""Check Navi's Tokyo address directory against MLIT's March 2009 polygons."""
import hashlib
import struct
import sys
from collections import defaultdict
from pathlib import Path

import shapefile
from shapely.geometry import Point, shape

from verify import files, members, require, unpack_layla


def tokyo(source, base, length):
    entries = members(source, base, length, require_dense_ids=True)

    def read(index):
        offset, packed, size = entries[index]
        source.seek(base + offset)
        data = source.read(packed)
        return data if packed == size else unpack_layla(data, size)

    directory = read(0).decode("ascii").splitlines()
    require("Ex_ADR13.DAT,14,14" in directory, "Tokyo member identity")
    data = read(14)
    cursor, end = struct.unpack_from(">II", data, 4)
    require(28 <= cursor <= end <= len(data), "municipality extent")
    while cursor < end:
        flag, length = data[cursor:cursor + 2]
        require(flag in (0xf2, 0xd2), "Tokyo address record variant")
        name = data[cursor + 2:cursor + 2 + length].decode("cp932")
        cursor += 2 + length
        lat, lon = struct.unpack_from(">II", data, cursor)
        cursor += 8 + (5 if flag == 0xf2 else 0)
        cursor += data[cursor] + 1
        yield name, lon / 7372800, lat / 7372800
    require(cursor == end, "municipalities exceed directory")


def compare(points, control):
    require(hashlib.sha256(control.read_bytes()).hexdigest() ==
            "cd30e5005c04be5b106406825b20ac3ac1955ad3dc447d002cfd42e530e265e7", "Tokyo N03 identity")
    polygons = defaultdict(list)
    with shapefile.Reader(str(control), encoding="cp932") as boundaries:
        for record in boundaries.iterShapeRecords():
            polygons[record.record["N03_004"] or record.record["N03_003"]].append(shape(record.shape.__geo_interface__))
    names = sum(name in polygons for name, x, y in points)
    inside = sum(any(p.covers(Point(x, y)) for p in polygons[name]) for name, x, y in points)
    require((len(points), names, inside) == (62, 62, 61), "Tokyo control differs from qualification")
    print(f"{len(points)} municipalities, {names} exact names, {inside} points in same-name polygon")


if __name__ == "__main__":
    with Path(sys.argv[1]).open("rb") as source:
        _, sector, size = next(row for row in files(source) if row[0].endswith("/MNSEAD01.DAT"))
        compare(list(tokyo(source, sector * 2048, size)), Path(sys.argv[2]))
