"""Extract CT or WY route lines for the Trip Planner 98 measurement in §5.11.

python3 scripts/atlas/mappoint/trip-planner.py path/to/data CT > ct.json
Output rows contain road class, lon/lat line and two block-local node IDs.
"""

import argparse
import json
import struct
import sys
from pathlib import Path

DEGREES = 180 / 2**31
STATES = Path(__file__).resolve().parents[3] / "apps/atlas/us.json"


class Cursor:
    def __init__(self, data, offset):
        self.data = data
        self.pos = offset

    def byte(self):
        value = self.data[self.pos]
        self.pos += 1
        return value

    def coordinate(self):
        first = self.byte()
        extra = (0, 3, 1, 2)[first >> 6]
        value = first & 63
        for _ in range(extra):
            value = value * 256 + self.byte()
        return value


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


def extract(directory, state):
    rings = next(s["rings"] for s in json.loads(STATES.read_text())["states"] if s["abbr"] == state)
    xs, ys = zip(*(point for ring in rings for point in ring))
    west, east, south, north = min(xs), max(xs), min(ys), max(ys)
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
    lines = []
    shaped = set()
    references = set()
    for tile, ((_, count, *_), (x, y, xmax, ymax, _, size)) in enumerate(zip(blocks, bounds)):
        end = coords.pos + size
        selected = {}
        for i in range(count):
            remote, a, b, length_code, road_class, _, _ = struct.unpack_from("<HBBHBBB", routes, edge_at)
            edge_at += 9
            assert remote and a and b
            start = nodes[tile][b - 1]
            finish = nodes[remote - 1][a - 1]
            lon, lat = [(u + v) * DEGREES / 2 for u, v in zip(start, finish)]
            if west <= lon <= east and south <= lat <= north and any(inside(lon, lat, r) for r in rings):
                start_id, finish_id = f"{tile + 1}/{b}", f"{remote}/{a}"
                key = (tuple(sorted((start_id, finish_id))), road_class, length_code)
                selected[i] = road_class, start, finish, start_id, finish_id, key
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
            road_class, start, finish, start_id, finish_id, key = selected[i]
            if not line:
                references.add(key)
                continue
            shaped.add(key)
            assert len(line) >= 2
            # Shapes are quantized. The graph supplies the exact junctions.
            for j, endpoint in [(0, start), (-1, finish)]:
                exact = [v * DEGREES for v in endpoint]
                assert max(abs(u - v) for u, v in zip(exact, line[j])) < 0.00015
                line[j] = exact
            lines.append([road_class, line, start_id, finish_id])
        assert coords.pos == end
    assert edge_at == len(routes) and coords.pos == len(geom)
    assert references <= shaped, "empty geometry without a matching shaped edge"
    return lines


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("state", choices=["CT", "WY"])
    args = parser.parse_args()
    json.dump(extract(args.directory, args.state), sys.stdout, separators=(",", ":"))
