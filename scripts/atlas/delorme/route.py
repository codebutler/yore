"""Verify the Deluxe setup disc's Route tables and compare named Orange County vertices."""

import math
import struct
import sys
import zipfile
from collections import Counter, defaultdict
from pathlib import Path


def require(condition, location):
    if not condition:
        raise ValueError(f"Invalid data at {location}")


def degrees(x, y):
    return x / 2**23 - 256, 256 - y / 2**23


def county_segments(archive):
    """TIGER 2000 RT1 endpoints and RT2 intermediate vertices, in record sequence."""
    shapes = defaultdict(list)
    roads = defaultdict(list)
    with zipfile.ZipFile(archive) as z:
        for row in z.read("TGR06059.RT2").splitlines():
            require(len(row) == 208 and row[:5] == b"20301", "RT2")
            points = [
                (int(row[i : i + 10]), int(row[i + 10 : i + 19]))
                for i in range(18, 208, 19)
            ]
            shapes[int(row[5:15])].append(
                (int(row[15:18]), [p for p in points if p != (0, 0)])
            )
        for row in z.read("TGR06059.RT1").splitlines():
            require(len(row) == 228 and row[:5] == b"10301", "RT1")
            if row[55:56] != b"A" or not row[19:49].strip():
                continue
            name = b" ".join(
                x.strip()
                for x in (row[17:19], row[19:49], row[49:53], row[53:55])
                if x.strip()
            )
            points = [(int(row[190:200]), int(row[200:209]))]
            for _, intermediate in sorted(shapes[int(row[5:15])]):
                points.extend(intermediate)
            points.append((int(row[209:219]), int(row[219:228])))
            coords = [(x / 1e6, y / 1e6) for x, y in points]
            roads[name.upper()].extend(zip(coords, coords[1:]))
    return roads


def separation(point, segments):
    lon, lat = point
    east = 111195 * math.cos(math.radians(lat))
    best = math.inf
    for (a, b), (c, d) in segments:
        x, y = (a - lon) * east, (b - lat) * 111195
        dx, dy = (c - a) * east, (d - b) * 111195
        length = dx * dx + dy * dy
        t = max(0, min(1, -(x * dx + y * dy) / length)) if length else 0
        best = min(best, math.hypot(x + t * dx, y + t * dy))
    return best


def verify(root, roads):
    tiles = list(struct.iter_unpack("<HHIHIHH", (root / "Nodes.ind").read_bytes()))
    nodes = (root / "Nodes.dat").read_bytes()
    edges = (root / "Edges.dat").read_bytes()
    data = (root / "NameShap.dat").read_bytes()
    seen = bytearray(len(edges) // 11)
    stats = Counter()
    distances = []
    end = 0
    for _, _, _, _, offset, namesize, shapesize in sorted(
        tiles, key=lambda t: (t[4], t[5] + t[6])
    ):
        require(offset == end, offset)
        end += namesize + shapesize
    require(end == len(data), "NameShap.dat EOF")
    nextnode = 0
    for tx, ty, first, count, base, namesize, shapesize in tiles:
        require(first == nextnode, first)
        nextnode += count
        names = {}
        pos = 0
        while pos < namesize:
            size = data[base + pos]
            names[pos] = (
                data[base + pos + 1 : base + pos + 1 + size].upper().split(b"|")
            )
            pos += size + 1
        require(pos == namesize, base)
        base += namesize
        shapes = {}
        pos = 0
        while pos < shapesize:
            countpts = data[base + pos]
            shapes[pos] = [
                degrees(*struct.unpack_from("<II", data, base + pos + 1 + 8 * i))
                for i in range(countpts)
            ]
            stats["stored shape vertices"] += countpts
            pos += 1 + 8 * countpts
        require(pos == shapesize, base)
        for node in range(first, nextnode):
            x, y, packed = struct.unpack_from("<III", nodes, node * 12)
            require((x >> 23, y >> 23) == (tx, ty), node)
            start = packed & 0xFFFFFFF
            for j in range(start, start + (packed >> 28)):
                target, _, name, shape, _ = struct.unpack_from("<IHHHB", edges, j * 11)
                require(not seen[j] and target < len(nodes) // 12, j)
                seen[j] = 1
                labels = [] if name == 65535 else names[name]
                middle = [] if shape == 65535 else shapes[shape]
                stats["named edges"] += bool(labels)
                for lon, lat in middle:
                    require(-180 <= lon <= 180 and -90 <= lat <= 90, j)
                    if not labels or not (
                        -117.95 <= lon <= -117.85 and 33.65 <= lat <= 33.80
                    ):
                        continue
                    stats["named control vertices"] += 1
                    segments = [
                        segment for label in labels for segment in roads.get(label, [])
                    ]
                    if segments:
                        distances.append(separation((lon, lat), segments))
    require(
        nextnode * 12 == len(nodes) and len(seen) * 11 == len(edges) and all(seen),
        "graph coverage",
    )
    print(len(tiles), "tiles,", nextnode, "nodes,", len(seen), "edges,", dict(stats))
    require(distances, "no matching roads")
    distances.sort()
    print(
        len(distances),
        "matching vertices,",
        sum(d <= 100 for d in distances),
        "within 100 m,",
        [round(distances[int(q * len(distances))], 1) for q in (0.5, 0.9)],
        "median and p90 metres",
    )


if __name__ == "__main__":
    verify(Path(sys.argv[1]), county_segments(sys.argv[2]))
