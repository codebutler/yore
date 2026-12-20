"""Decode SEDAC/CIESIN gROADS v1 regional shapefile archives + GeoNames cities
into tippecanoe GeoJSONSeq (`transport.jsonl`) and `cities.json.gz` for
Atlas's World c. 2005 transport disc (`atlas-world-2005`).

Run via:
  uv run --with pyogrio python3 scripts/atlas/groads/decode.py \
    <groads_dir> <geonames_allCountries_zip> <out_dir>
"""

import gzip
import io
import json
import struct
import sys
import zipfile
from pathlib import Path

import pyogrio.raw as raw


def classify_groads(fclass: int) -> tuple[str, int]:
    """Map gROADS v1 FCLASS (1..6, 0=unspecified) to Atlas (cls, minzoom)."""
    if fclass in (1, 2):
        return ("P", 3)
    if fclass == 3:
        return ("S", 5)
    if fclass in (0, 4):
        return ("O", 6)
    return ("O", 8)


def iter_wkb_lines(wkb: bytes):
    """Yield [[lon, lat], ...] from WKB LineString or MultiLineString."""
    if not wkb or len(wkb) < 5:
        return
    view = memoryview(wkb)

    def read_line(off: int):
        bo = "<" if view[off] == 1 else ">"
        gtype = struct.unpack_from(bo + "I", view, off + 1)[0]
        off += 5
        if gtype % 1000 != 2:
            raise ValueError(f"Expected WKB LineString, got {gtype}")
        has_z = (gtype & 0x80000000) != 0 or gtype in (1002, 3002)
        has_m = (gtype & 0x40000000) != 0 or gtype in (2002, 3002)
        stride = 16 + (8 if has_z else 0) + (8 if has_m else 0)
        npts = struct.unpack_from(bo + "I", view, off)[0]
        off += 4
        pts = []
        for _ in range(npts):
            x, y = struct.unpack_from(bo + "dd", view, off)
            pts.append([round(x, 5), round(y, 5)])
            off += stride
        return pts, off

    bo = "<" if view[0] == 1 else ">"
    gtype = struct.unpack_from(bo + "I", view, 1)[0]
    base = gtype % 1000
    if base == 2:
        pts, _ = read_line(0)
        yield pts
    elif base == 5:
        nparts = struct.unpack_from(bo + "I", view, 5)[0]
        off = 9
        for _ in range(nparts):
            pts, off = read_line(off)
            yield pts


def load_geonames_cities(geonames_zip: Path, min_pop: int = 15000):
    """Extract populated places with population >= min_pop from GeoNames allCountries.zip."""
    cities = []
    with zipfile.ZipFile(geonames_zip) as zf:
        txt_name = next(n for n in zf.namelist() if n.endswith(".txt"))
        with zf.open(txt_name) as fh:
            for line in io.TextIOWrapper(fh, encoding="utf-8", errors="replace"):
                parts = line.split("\t")
                if len(parts) < 15:
                    continue
                if parts[6] != "P":
                    continue
                pop_s = parts[14]
                if not pop_s or not pop_s.isdigit():
                    continue
                pop = int(pop_s)
                if pop < min_pop:
                    continue
                name = parts[1].strip()
                if not name:
                    continue
                try:
                    lat = round(float(parts[4]), 5)
                    lon = round(float(parts[5]), 5)
                except ValueError:
                    continue
                cities.append(
                    {
                        "name": name,
                        "lon": lon,
                        "lat": lat,
                        "pop": pop,
                        "weight": pop,
                    }
                )
    cities.sort(key=lambda c: -c["pop"])
    return cities


def decode(groads_dir: Path, geonames_zip: Path, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    zips = sorted(groads_dir.glob("groads-v1-*-shp.zip"))
    if not zips:
        raise FileNotFoundError(f"No groads-v1-*-shp.zip files in {groads_dir}")

    roads_total = 0
    by_class = {"P": 0, "S": 0, "O": 0}
    regions: dict[str, int] = {}

    jsonl_path = out_dir / "transport.jsonl"
    with jsonl_path.open("w", encoding="utf-8") as out:
        for zpath in zips:
            with zipfile.ZipFile(zpath) as zf:
                shp = next(n for n in zf.namelist() if n.endswith(".shp"))
            meta, _, geoms, fields = raw.read(
                f"/vsizip/{zpath}/{shp}",
                columns=["FCLASS", "EXS"],
            )
            cols = dict(zip(meta["fields"], fields))
            fclasses = cols["FCLASS"].tolist()
            exss = cols["EXS"].tolist()
            reg_count = 0
            for geom, fc, exs in zip(geoms, fclasses, exss):
                if geom is None:
                    continue
                # EXS == 2 is under construction / unverified proposed
                if exs is not None and int(exs) == 2:
                    continue
                cls, minzoom = classify_groads(int(fc or 0))
                for pts in iter_wkb_lines(geom):
                    if len(pts) < 2:
                        continue
                    feat = {
                        "type": "Feature",
                        "tippecanoe": {"layer": "roads", "minzoom": minzoom},
                        "properties": {"cls": cls},
                        "geometry": {"type": "LineString", "coordinates": pts},
                    }
                    out.write(json.dumps(feat, separators=(",", ":")) + "\n")
                    roads_total += 1
                    reg_count += 1
                    by_class[cls] += 1
            regions[zpath.name] = reg_count
            print(f"decoded {zpath.name}: {reg_count} segments", file=sys.stderr, flush=True)

        cities = load_geonames_cities(geonames_zip, min_pop=15000)
        for city in cities:
            pop = city["pop"]
            zoom = 1 if pop >= 1_000_000 else 4 if pop >= 200_000 else 6 if pop >= 50_000 else 8
            feat = {
                "type": "Feature",
                "tippecanoe": {"layer": "places", "minzoom": zoom},
                "properties": {"name": city["name"], "weight": str(city["weight"])},
                "geometry": {"type": "Point", "coordinates": [city["lon"], city["lat"]]},
            }
            out.write(json.dumps(feat, ensure_ascii=False, separators=(",", ":")) + "\n")

    with gzip.open(out_dir / "cities.json.gz", "wb") as gz:
        gz.write(json.dumps(cities, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))

    stats = {
        "roads": roads_total,
        "byClass": by_class,
        "cities": len(cities),
        "regions": regions,
    }
    (out_dir / "stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(stats))


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit("Usage: decode.py <groads_dir> <geonames_allCountries_zip> <out_dir>")
    decode(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]))
