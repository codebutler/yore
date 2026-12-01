"""Extract Trip Planner 98 route lines for the US edition and §5.11 measurements.

python3 scripts/atlas/mappoint/trip-planner.py path/to/data CT > ct.json
Output rows contain road class, lon/lat line and two block-local node IDs.
"""

import argparse
import json
import struct
import sys
from pathlib import Path

from trip_attributes import Cursor, US_REGIONS, edge_attributes

DEGREES = 180 / 2**31
STATES = Path(__file__).resolve().parents[3] / "apps/atlas/us.json"


def inside(x, y, ring):
    crossed = False
    ax, ay = ring[-1]
    for bx, by in ring:
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            crossed = not crossed
        ax, ay = bx, by
    return crossed


def signed(value, first):
    magnitude = value >> 1
    if first and magnitude >= 1 << 23:
        magnitude -= 1 << 24
    return -magnitude if value & 1 else magnitude


def in_state(state):
    rings = next(s["rings"] for s in json.loads(STATES.read_text())["states"] if s["abbr"] == state)
    xs, ys = zip(*(point for ring in rings for point in ring))
    west, east, south, north = min(xs), max(xs), min(ys), max(ys)
    return lambda lon, lat: (west <= lon <= east and south <= lat <= north
                             and any(inside(lon, lat, r) for r in rings))


def extract(directory, state, attributes=False, domestic=False):
    keep = in_state(state) if state else lambda lon, lat: True
    index = (directory / "USARoute.NDX").read_bytes()
    routes = (directory / "USARoute.DAT").read_bytes()
    geom = (directory / "USAGeom.DAT").read_bytes()
    block_count = struct.unpack_from("<I", index, 516)[0]
    _, boxes, nodes_at, shapes_at, geom_count = struct.unpack_from("<5I", geom, 512)
    assert block_count == geom_count and boxes + 24 * block_count == nodes_at
    blocks = list(struct.iter_unpack("<7I", index[520:]))
    assert len(blocks) == block_count
    bounds = list(struct.iter_unpack("<4iII", geom[boxes:nodes_at]))
    coords = Cursor(geom, nodes_at)
    nodes = []
    for (count, *_), (x, y, xmax, ymax, size, _) in zip(blocks, bounds):
        end = coords.pos + size
        points = [(x + coords.coordinate(), y + coords.coordinate()) for _ in range(count)]
        assert coords.pos == end
        xx, yy = zip(*points)
        assert (min(xx), min(yy), max(xx), max(yy)) == (x, y, xmax, ymax)
        nodes.append(points)
    assert coords.pos == shapes_at

    edge_at = struct.unpack_from("<I", routes, 512)[0]
    divisor, multiplier = struct.unpack_from("<HH", routes, 524)
    meters_per_unit = multiplier / divisor
    metadata = edge_attributes(directory, blocks) if attributes or domestic else None
    classes = (directory / "USARoads.DAT").read_bytes() if attributes else None
    if classes:
        nclasses, table = struct.unpack_from("<II", classes, 512)
    shaped = set()
    references = set()
    for tile, ((_, count, *_), (x, y, xmax, ymax, _, size)) in enumerate(zip(blocks, bounds)):
        rows = next(metadata) if metadata else None
        end = coords.pos + size
        selected = {}
        for i in range(count):
            remote, a, b, length_code, road_class, speed, flag = struct.unpack_from("<HBBHBBB", routes, edge_at)
            edge_at += 9
            assert remote and a and b
            start = nodes[tile][b - 1]
            finish = nodes[remote - 1][a - 1]
            lon, lat = [(u + v) * DEGREES / 2 for u, v in zip(start, finish)]
            if keep(lon, lat):
                start_id, finish_id = f"{tile + 1}/{b}", f"{remote}/{a}"
                key = (tuple(sorted((start_id, finish_id))), road_class, length_code)
                selected[i] = road_class, start, finish, start_id, finish_id, key, speed, flag
        if not selected:
            coords.pos = end
            continue
        # The shapes are stored in reverse order within each block.
        for i in reversed(range(count)):
            length = coords.byte()
            if length >= 248:
                length = (length - 248) * 256 + coords.byte()
            px, py = (x + xmax) // 2, (y + ymax) // 2
            line = []
            for k in range(length):
                px += signed(coords.coordinate(), k == 0) * 128
                py += signed(coords.coordinate(), k == 0) * 128
                if i in selected:
                    line.append([px * DEGREES, py * DEGREES])
            if i not in selected:
                continue
            road_class, start, finish, start_id, finish_id, key, speed, flag = selected[i]
            if not line:
                if road_class == 0:
                    assert key[2] == 0 and start == finish and flag == 0
                    continue
                references.add(key)
                continue
            shaped.add(key)
            if domestic and (not rows[i] or rows[i][1] not in US_REGIONS):
                continue
            assert len(line) >= 2
            # Shapes are quantized. The graph supplies the exact junctions.
            for j, endpoint in [(0, start), (-1, finish)]:
                exact = [v * DEGREES for v in endpoint]
                assert max(abs(u - v) for u, v in zip(exact, line[j])) < 0.00015
                line[j] = exact
            if attributes:
                assert 1 <= road_class <= nclasses
                names, region, bearing, sides = rows[i]
                yield dict(line=line, start=start_id, finish=finish_id, length=key[2],
                           roadClass=road_class, meters=key[2] * meters_per_unit, factor=speed, flags=flag,
                           category=classes[table + 4 * (road_class - 1)], names=names,
                           region=region, bearing=bearing, sides=sides, state=US_REGIONS.get(region))
            else:
                yield [road_class, line, start_id, finish_id]
        assert coords.pos == end
    assert edge_at == len(routes) and coords.pos == len(geom)
    assert references <= shaped, "empty geometry without a matching shaped edge"
    if metadata is not None:
        assert next(metadata, None) is None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("state", choices=["CT", "WY", "all"])
    parser.add_argument("--details", action="store_true", help="stream one JSON row per shaped record, including native attributes")
    args = parser.parse_args()
    rows = extract(args.directory, None if args.state == "all" else args.state, args.details, args.state == "all")
    if args.details:
        for row in rows:
            print(json.dumps(row, separators=(",", ":")))
    else:
        json.dump(list(rows), sys.stdout, separators=(",", ":"))
