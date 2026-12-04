"""Measure NWB vertices against the finest available PDL road linework."""
import argparse
from math import cos, hypot, radians
from pathlib import Path
from statistics import median
import struct

import shapefile
from pyproj import Transformer

from verify import check, shapes, tiles


CONTROLS = {("Amsterdam", "Damrak"), ("Rotterdam", "Coolsingel"), ("Maastricht", "Vrijthof")}


def reference(directory):
    definition = (directory / "Definitie.txt").read_text(encoding="latin1")
    check(any("Peildatum" in line and "01-01-1997" in line for line in definition.splitlines()),
          0, "expected 1997 NWB")
    project = Transformer.from_crs((directory / "Wegvakken.prj").read_text(), 4326, always_xy=True)
    points = {key: set() for key in CONTROLS}
    with shapefile.Reader(shp=str(directory / "Wegvakken.shp"), dbf=str(directory / "Wegvakken.dbf"),
                          encoding="latin1") as source:
        for record in source.iterRecords(fields=["STT_NAAM", "WPSNAAM"]):
            key = record.WPSNAAM, record.STT_NAAM
            if key in points:
                points[key].update(project.transform(x, y) for x, y in source.shape(record.oid).points)
    return points


def segments(data, bounds, layers):
    west, east, south, north = [x / 1e6 for x in bounds]
    aspect = cos(radians((north + south) / 2))
    dy = max(north - south, (east - west) * aspect) / 65535
    dx = dy / aspect
    for layer, (start, end) in layers.items():
        if not (layer.startswith("R") and layer[1:].isdigit()):
            continue
        for kind, payload in shapes(data, start, end):
            if kind == "S":
                previous = None
                for x, y in struct.iter_unpack("<HH", payload):
                    point = west + x * dx, south + y * dy
                    if previous:
                        yield (*previous, *point)
                    previous = point


def distance(point, edge):
    x, y = point
    ax, ay, bx, by = edge
    aspect = cos(radians(y))
    u, v = (bx - ax) * aspect, by - ay
    ex, ey = (x - ax) * aspect, y - ay
    t = max(0, min(1, (ex * u + ey * v) / (u*u + v*v))) if u or v else 0
    return 111200 * hypot(ex - t*u, ey - t*v)


def compare(path, controls):
    data = path.read_bytes()
    directory = list(tiles(data))
    for key, vertices in sorted(controls.items()):
        check(vertices, 0, f"missing NWB control {key}")
        residuals = []
        for x, y in vertices:
            nearby = [(level, bounds, layers) for level, bounds, layers in directory
                      if bounds[0] <= x*1e6 <= bounds[1] and bounds[2] <= y*1e6 <= bounds[3]]
            finest = min(level for level, _, _ in nearby)
            residuals.append(min(distance((x, y), edge) for level, bounds, layers in nearby
                                 if level == finest for edge in segments(data, bounds, layers)))
        print(*key, len(vertices), f"median {median(residuals):.1f} m, maximum {max(residuals):.1f} m")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("nwb", type=Path)
    parser.add_argument("pdl", type=Path, nargs="+")
    args = parser.parse_args()
    controls = reference(args.nwb)
    for path in args.pdl:
        print(path.name)
        compare(path, controls)
