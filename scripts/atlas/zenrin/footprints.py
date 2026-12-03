"""Test OEM tile footprint units against independently mapped GSI 2000 settlements."""
import hashlib
import math
import statistics
import struct
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

from pyproj import Transformer

from verify import UNREADABLE, files, require


def city_halls(path):
    data = path.read_bytes()
    _, _, _, _, spatial, spatial_size, labels, labels_size = struct.unpack_from("<8I", data)
    require(spatial + spatial_size == labels and labels + labels_size == len(data), "city hall sections")
    position, total = struct.unpack_from("<II", data, spatial + 6)
    records, count, pool, pool_size = struct.unpack_from("<4I", data, labels)
    require(position + total * 12 == spatial_size and total == count and
            records + count * 21 == pool and pool + pool_size == labels_size, "city hall counts")
    seen = set()
    for offset in range(0, total * 12, 12):
        x, y, record = struct.unpack_from("<III", data, spatial + position + offset)
        require(record % 21 == 0 and record < total * 21 and record not in seen, "city hall link")
        seen.add(record)
        name, backlink = struct.unpack_from("<II", data, labels + records + record)
        require(backlink == offset and name < pool_size, "city hall backlink")
        start = labels + pool + name
        yield data[start:data.index(0, start)].decode("cp932"), x / 36000, y / 36000


def compare(archive, city_file, images):
    with zipfile.ZipFile(archive) as control:
        points = control.read("popp.shp")
        names = control.read("popp.dbf")
    require(hashlib.sha256(points).hexdigest() ==
            "dbb04a43992cdbcd40f901221937ff4f3dd9a65ba1bb41bbbfa0c95835954938", "GSI 1.0 control")
    transform = Transformer.from_crs(4326, 4301, always_xy=True)
    locations = [transform.transform(*struct.unpack_from("<dd", points, i + 12))
                 for i in range(100, len(points), 28)]
    require(hashlib.sha256(names).hexdigest() ==
            "a2533c856a561805f0ec2bb1a5b56cc454e72d32068f2a595f05d39b14da41b3", "GSI name control")
    header, width = struct.unpack_from("<HH", names, 8)
    roman = ["SAPPORO", "SENDAI", "YOKOHAMA", "NAGOYA", "OSAKA", "HIROSHIMA", "NAGASAKI", "NAHA"]
    japanese = ["札幌", "仙台", "横浜", "名古屋", "大阪", "広島", "長崎", "那覇"]
    city_names = dict(zip((name + "市役所" for name in japanese), roman))
    controls = defaultdict(list)
    for i, point in enumerate(locations):
        start = header + i * width + 64
        controls[names[start:start + 100].decode("ascii").strip()].append(point)
    distances = []
    for name, x, y in city_halls(city_file):
        if name in city_names:
            distances.append(min(111195 * math.hypot(y - lat, (x - lon) * math.cos(math.radians(y)))
                                 for lon, lat in controls[city_names[name]]))
    require(len(distances) == len(roman), "city hall crosswalk coverage")
    print(f"{len(distances)} city halls, median {statistics.median(distances):.0f} m, max {max(distances):.0f} m")
    for image in images:
        by_degree = defaultdict(list)
        with image.open("rb") as source:
            for name, sector, size in files(source):
                if "/TOWNMP/" not in name or not name.endswith(".MAP") or name in UNREADABLE:
                    continue
                source.seek(sector * 2048 + 4)
                w, e, n, s = [v / 36000 for v in struct.unpack("<4I", source.read(16))]
                for x in range(int(w), int(e) + 1):
                    by_degree[x].append((w, e, n, s))
        matches = sum(any(w <= x <= e and s <= y <= n for w, e, n, s in by_degree[int(x)])
                      for x, y in locations)
        print(f"{image.name}: {matches} of {len(locations)} settlement points inside a valid tile")


if __name__ == "__main__":
    compare(Path(sys.argv[1]), Path(sys.argv[2]), [Path(p) for p in sys.argv[3:]])
