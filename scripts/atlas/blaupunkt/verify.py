"""Inspect the four TravelPilot images locally. Output inventory metadata and counts."""
import argparse
import hashlib
import json
import math
import statistics
import struct
from collections import Counter, defaultdict
from pathlib import Path


def require(ok, message):
    if not ok:
        raise ValueError(message)


def u32(data, offset):
    return struct.unpack_from("<I", data, offset)[0]


class Disc:
    """These four primary ISO9660 volumes have flat directories and single extents."""

    def __init__(self, path):
        self.file = path.open("rb")
        self.size = path.stat().st_size
        for self.stride, self.skip in [(2048, 0), (2352, 16), (2448, 16)]:
            pvd = self.read(16, 2048)
            if pvd[:7] == b"\x01CD001\x01":
                break
        else:
            raise ValueError("missing primary volume descriptor")
        self.volume = pvd[40:72].decode().strip()
        self.date = pvd[813:827].decode()
        self.files = {}
        directory = self.read(u32(pvd, 158), u32(pvd, 166))
        i = 0
        while i < len(directory):
            length = directory[i]
            if not length:
                i = (i // 2048 + 1) * 2048
                continue
            record = directory[i:i + length]
            i += length
            name = record[33:33 + record[32]]
            if name in (b"\x00", b"\x01"):
                continue
            name = name.decode().removesuffix(";1")
            start, size = u32(record, 2), u32(record, 10)
            require(int.from_bytes(record[6:10], "big") == start and
                    int.from_bytes(record[14:18], "big") == size, name)
            require(not record[25] & 130 and name not in self.files, name)
            self.files[name] = start, size

    def read(self, sector, size):
        self.file.seek(sector * self.stride)
        sectors = (size + 2047) // 2048
        raw = self.file.read(sectors * self.stride)
        require(len(raw) == sectors * self.stride, "short extent")
        if self.skip:
            raw = b"".join(raw[i+self.skip:i+self.skip+2048]
                           for i in range(0, len(raw), self.stride))
        return raw[:size]


def traffic(data):
    header, version, total, start, span = struct.unpack_from("<HHIII", data)
    require(version in (0, 14), "unknown traffic table")
    unit = 2 if version == 14 else 1
    end = (start + span) * unit
    require(total * unit == len(data) and header == start and end <= len(data), "NTL header")
    rows = struct.iter_unpack("<IIHH", data[start*unit:end])
    groups = {}
    points = defaultdict(list)
    counts = Counter()
    previous = -1
    for key, base, size, relative in rows:
        base, size, relative = base*unit, size*unit, relative*unit
        require(key > previous and end <= base < base+size <= len(data), "NTL index")
        previous = key
        require(groups.setdefault(base, size) == size, "conflicting NTL block length")
        offset = base + relative
        require(relative + (16 if relative else 25) <= size, "NTL reference outside block")
        id_offset = offset + (2 if not relative and unit == 1 else 0)
        require(struct.unpack_from("<H", data, id_offset)[0] == key, "location ID mismatch")
        name_end = data.index(0, base + 24, base + size)
        name = data[base+24:name_end].decode("latin1").casefold()
        if not relative:
            counts["block IDs"] += 1
            continue
        x, y = (v * 360 / 2**32 for v in struct.unpack_from("<ii", data, offset+8))
        if x == y == 0:
            counts["zero pairs"] += 1
        elif 0 < x < 20 and 45 < y < 56:
            counts["regional pairs"] += 1
            points[name].append((x, y))
        else:
            counts["outside regional window"] += 1
    for base, size in sorted(groups.items()):
        require(base == end, "gap or overlap in traffic blocks")
        end += size
    require(end == len(data) and counts["block IDs"] == len(groups), "NTL block coverage")
    return dict(counts), points


def controls(points, features):
    distances = []
    for row in features:
        props = row["properties"]
        if props["CNTR_CODE"] not in ("DE", "NL", "BE", "LU"):
            continue
        name = props["NUTS_NAME"].split(",")[0].casefold()
        if name not in points:
            continue
        lon, lat = row["geometry"]["coordinates"]
        # Nearest member of the named traffic block to the regional label point.
        distances.append(min(6371 * 2 * math.asin(math.sqrt(
            math.sin(math.radians(y-lat)/2)**2 +
            math.cos(math.radians(lat))*math.cos(math.radians(y)) *
            math.sin(math.radians(x-lon)/2)**2)) for x, y in points[name]))
    return {"matched regions": len(distances), "median km": statistics.median(distances),
            "within 20 km": sum(d <= 20 for d in distances)} if distances else {}


# Independent built-up-area records in the 1992 DCW EURNASIA gazetteer.
# Coordinates are rounded to the published thousandth of a degree.
DCW = {
    "Germany": [("BERLIN", 13.328, 52.516), ("HAMBURG", 10.028, 53.571),
                ("LEIPZIG", 12.398, 51.349), ("DRESDEN", 13.705, 51.046),
                ("BONN", 7.100, 50.735), ("FRANKFURT AM MAIN", 8.668, 50.130),
                ("KARLSRUHE", 8.394, 49.005), ("STUTTGART", 9.182, 48.791)],
    "Benelux": [("AMSTERDAM", 4.895, 52.373), ("UTRECHT", 5.112, 52.100),
                ("ROTTERDAM", 4.485, 51.926), ("GENT", 3.736, 51.048),
                ("BRUXELLES", 4.368, 50.837), ("LUXEMBOURG", 6.120, 49.608)],
}


def features(tile, layout, lon, lat, shift, panel, counts, matches, roads, residuals):
    """Read object arrays and vertex spans. Coordinates are signed local grid units."""
    dx = layout == "dx"
    descriptor = {"dx": 4, "1998": 28, "south": 26}[layout]
    extra = 2 if dx else 0
    for kind, width in enumerate((14+extra, 10+extra, 10+extra)):
        start, count = struct.unpack_from("<HH", tile, descriptor + kind*4)
        require(start+width*count <= len(tile), "feature array outside tile")
        counts[("areas", "lines", "points")[kind]] += count
        for pos in range(start, start+width*count, width):
            if kind < 2:
                pointer = pos + (6 if kind == 0 else 2) + extra
                vertices, n = struct.unpack_from("<HH", tile, pointer)
                require(vertices+4*n <= len(tile), "vertex span outside tile")
                if kind == 1 and roads:
                    pairs = struct.iter_unpack("<hh", tile[vertices:vertices+4*n])
                    line = [(lon+x*shift, lat+y*shift) for x, y in pairs]
                    for key, cx, cy in roads:
                        aspect = math.cos(math.radians(cy))
                        for (ax, ay), (bx, by) in zip(line, line[1:]):
                            u, v = (bx-ax)*aspect, by-ay
                            dx0, dy0 = (cx-ax)*aspect, cy-ay
                            t = min(1, max(0, (dx0*u+dy0*v)/(u*u+v*v))) if u or v else 0
                            distance = math.hypot(dx0-t*u, dy0-t*v)*111200
                            residuals[key] = min(residuals.get(key, math.inf), distance)
                if kind == 0 and n and tile[vertices:vertices+4] == tile[vertices+4*n-4:vertices+4*n]:
                    counts["explicitly closed areas"] += 1
                counts["area vertices" if kind == 0 else "line vertices"] += n
            else:
                x, y, attrs, n = struct.unpack_from("<hhHH", tile, pos+2+extra)
                if not n or attrs+2 > len(tile) or tile[attrs+1] != 0xf1:
                    continue
                end = attrs+tile[attrs]
                if end > len(tile) or end <= attrs+2:
                    continue
                label = bytes(tile[attrs+2:end]).split(b"\0")[0].upper().split(b"/")
                for name, cx, cy in panel:
                    if name.encode() in label:
                        px, py = lon+x*shift, lat+y*shift
                        km = math.hypot((px-cx)*math.cos(math.radians(cy)), py-cy)*111.2
                        matches[name] = min(matches.get(name, math.inf), km)


def map_tiles(data, volume):
    header = int.from_bytes(data[:2], "little")
    dx = volume in ("cd1-1151 v2", "cd1-1800 v4")
    width = 8 if dx else 6
    require(u32(data, 4 if dx else 2) == len(data), "map length")
    west, south, east, north = (v*360/2**32 for v in
                                struct.unpack_from("<4i", data, 8 if dx else 6))
    panel = DCW["Benelux" if volume == "cd1-1151 v2" else "Germany"]
    grid = [(0, 0)]
    cols = rows = 1
    cursor = header
    roads = []
    if volume == "cd1-1151 v2":
        source = Path(__file__).resolve().parents[1] / "mapsource/nwb-2001.tsv"
        for line in source.read_text().splitlines():
            key, lat, lon = line.split("\t")
            roads.append((key, float(lon), float(lat)))
    blocks = set()
    center = 8 if b"map_tools-Version" in data[:header] else 6
    result = []
    for level in range(4):
        desc = header - 64 + level * 16
        number, nx, ny = data[desc:desc+3]
        count, index = struct.unpack_from("<II", data, desc+8)
        require(number == level and index == cursor and count == len(grid)*nx*ny, "level index")
        grid = [(col*nx+x, row*ny+y) for col, row in grid for y in range(ny) for x in range(nx)]
        cols *= nx
        rows *= ny
        cursor += width * count
        residuals = {}
        counts = Counter()
        matches = {}
        layout = "dx" if dx else ("1998" if center == 8 else "south")
        scale = (1 << data[desc+3])*360/2**32
        hits = set()
        max_deviation = 0
        for k, (col, row) in enumerate(grid):
            offset, size = struct.unpack_from("<II" if dx else "<IH", data, index+k*width)
            require(size > 0 and offset+size <= len(data), "map extent")
            stored = int.from_bytes(data[offset:offset+(4 if dx else 2)], "little")
            require(stored == size, "tile length")
            blocks.add((offset, size))
            lon = west+(col+0.5)*(east-west)/cols
            lat = south+(row+0.5)*(north-south)/rows
            if not dx:
                x, y = struct.unpack_from("<ii", data, offset+center)
                max_deviation = max(max_deviation, abs(x*360/2**32-lon), abs(y*360/2**32-lat))
            nearby = [(key, x, y) for key, x, y in roads
                      if abs(x-lon) <= 0.1+(east-west)/(2*cols)
                      and abs(y-lat) <= 0.1+(north-south)/(2*rows)] if level == 3 else []
            features(memoryview(data)[offset:offset+size], layout, lon, lat, scale,
                     panel, counts, matches, nearby, residuals)
            for name, x, y in panel:
                if abs(x-lon) <= (east-west)/(2*cols) and abs(y-lat) <= (north-south)/(2*rows):
                    if name.encode() in data[offset:offset+size].upper():
                        hits.add(name)
        closed = counts["explicitly closed areas"]
        require(closed == (0 if layout == "1998" else counts["areas"]), "ring closure")
        require(max_deviation < 0.000001, "stored tile centre disagrees with grid")
        result.append(dict(tiles=count, raw_name_tile_hits=len(hits), objects=counts,
                           NWB_nearest_line_m={k: round(v) for k, v in residuals.items()},
                           max_center_error=round(max_deviation, 7) if not dx else None,
                           DCW_point_error_km={k: round(v, 2) for k, v in matches.items()}))
    for offset, size in sorted(blocks):
        require(offset == cursor, "tile gap or overlap")
        cursor += size
    require(cursor == len(data), "map tail")
    return {"bbox": [round(v, 4) for v in (west, south, east, north)],
            "levels": result,
            "distinct blocks": len(blocks)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("--nuts", type=Path)
    parser.add_argument("--inventory", action="store_true")
    args = parser.parse_args()
    disc = Disc(args.image)
    pins = {
        "p1092w571v1": "76499d84cf58a5f9b11174698b46198fafdf8a12107993a593a46bb75127351b",
        "cd1-1151 v2": "d9b5b7e31b228ada0ab58432e14cce1b4ff3a60178a75951889e34fa53afffb5",
        "cd1-1586 v3": "3547cd0ef0cc0d4935de94d565c95dc2a660a693370c2751b2568adb41d0fdf9",
        "cd1-1800 v4": "de921f3b778034991d6e5dd07e2618a96977d5f7fe21d256604722b4d2a67796",
    }
    disc.file.seek(0)
    digest = hashlib.sha256()
    for chunk in iter(lambda: disc.file.read(1024*1024), b""):
        digest.update(chunk)
    require(pins.get(disc.volume) == digest.hexdigest(), "unknown image SHA256")
    short = {}
    entries = []
    report = {"volume": disc.volume, "mastered": disc.date, "files": len(disc.files)}
    for name, (start, size) in sorted(disc.files.items()):
        available = min(size, max(0, disc.size//disc.stride - start)*2048)
        if available != size:
            short[name] = size - available
        payload = disc.read(start, available)
        entries.append(f"{name}\t{start}\t{size}\t{available}\t{hashlib.sha256(payload).hexdigest()}\n")
        if name == "MAP00001.MAP":
            report["map"] = map_tiles(payload, disc.volume)
        if name.endswith(".NTL"):
            counts, points = traffic(payload)
            report[name] = counts
            if args.nuts and points:
                counts.update(controls(points, json.loads(args.nuts.read_text())["features"]))
    expected_short = {
        "p1092w571v1": {"CDF01504.DAT": 249024, "INFO.TXT": 818},
        "cd1-1586 v3": {"QUADIDX.DAT": 358256, "INFO.TXT": 725, "THE_END.TXT": 16384},
    }
    require(short == expected_short.get(disc.volume, {}), "unexpected missing extents")
    report["missing bytes"] = short
    inventory = "".join(entries)
    if args.inventory:
        print(inventory, end="")
    report["inventory SHA256"] = hashlib.sha256(inventory.encode()).hexdigest()
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
