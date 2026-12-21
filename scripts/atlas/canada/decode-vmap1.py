"""Decode NRCan VMap Level 1 (1:250,000) shapefile library zips for Canada.

Reads roadl.shp (operational roads), builtupa.shp (urban area polygons), and
builtupp.shp (settlement points) across all vmap1_lib_*_shp.zip archives and
emits roads.ndjson, places.json, and stats.json for build-canada-vmap1-edition.ts.

Run via:
  uv run --with pyogrio --with shapely python3 scripts/atlas/canada/decode-vmap1.py \
    <vmap1_shp_dir> <out_dir>
"""

import json
import re
import struct
import sys
import zipfile
from pathlib import Path

import pyogrio.raw as raw
from shapely import from_wkb

UNKNOWN_NAMES = {"", "UNK", "N/A", "UNKNOWN", "NONE", "NULL"}


def draw_class(rtt: int | None) -> str:
    if rtt in (15, 13):
        return "P"
    if rtt == 14:
        return "S"
    return "L"


def clean_name(raw_name: str | None) -> str:
    if raw_name is None:
        return ""
    s = str(raw_name).strip()
    if not s or s.upper() in UNKNOWN_NAMES:
        return ""
    if s == s.upper():
        return re.sub(r"[A-Za-zÀ-ÖØ-öø-ÿ]+", lambda m: m.group(0).capitalize(), s)
    return s


def iter_wkb_lines(wkb: bytes):
    """Yield [[lon, lat], ...] from WKB LineString or MultiLineString."""
    if not wkb or len(wkb) < 5:
        return
    view = memoryview(wkb)

    def read_line(off: int):
        bo = "<" if view[off] == 1 else ">"
        gtype = struct.unpack_from(bo + "I", view, off + 1)[0]
        off += 5
        base = (gtype & 0x3FFFFFFF) % 1000
        if base != 2:
            raise ValueError(f"Expected WKB LineString, got {gtype}")
        has_z = (gtype & 0x80000000) != 0 or ((gtype & 0x3FFFFFFF) // 1000) in (1, 3)
        has_m = (gtype & 0x40000000) != 0 or ((gtype & 0x3FFFFFFF) // 1000) in (2, 3)
        stride = 16 + (8 if has_z else 0) + (8 if has_m else 0)
        npts = struct.unpack_from(bo + "I", view, off)[0]
        off += 4
        pts = []
        for _ in range(npts):
            x, y = struct.unpack_from(bo + "dd", view, off)
            pts.append([round(x, 6), round(y, 6)])
            off += stride
        return pts, off

    bo = "<" if view[0] == 1 else ">"
    gtype = struct.unpack_from(bo + "I", view, 1)[0]
    base = (gtype & 0x3FFFFFFF) % 1000
    if base == 2:
        pts, _ = read_line(0)
        yield pts
    elif base == 5:
        nparts = struct.unpack_from(bo + "I", view, 5)[0]
        off = 9
        for _ in range(nparts):
            pts, off = read_line(off)
            yield pts


def decode(vmap1_dir: Path, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    zips = sorted(vmap1_dir.glob("vmap1_lib_*_shp.zip"))
    if not zips:
        raise FileNotFoundError(f"No vmap1_lib_*_shp.zip files in {vmap1_dir}")

    roads_total = 0
    named_total = 0
    by_class = {"P": 0, "S": 0, "L": 0}

    # Merge same-name built-up polygons within 0.3° (largest area centroid wins)
    area_places: dict[str, list[dict]] = {}
    point_places: list[tuple[str, float, float]] = []

    with (out_dir / "roads.ndjson").open("w", encoding="utf-8") as out:
        for zpath in zips:
            with zipfile.ZipFile(zpath) as zf:
                names_in_zip = zf.namelist()
            road_shps = [n for n in names_in_zip if n.endswith("roadl.shp")]
            area_shps = [n for n in names_in_zip if n.endswith("builtupa.shp")]
            pt_shps = [n for n in names_in_zip if n.endswith("builtupp.shp")]

            for shp in road_shps:
                meta, _, geoms, fields = raw.read(
                    f"/vsizip/{zpath}/{shp}",
                    columns=["rtt", "nam", "exs"],
                )
                cols = dict(zip(meta["fields"], fields))
                for geom, rtt, nam, exs in zip(
                    geoms, cols["rtt"].tolist(), cols["nam"].tolist(), cols["exs"].tolist()
                ):
                    if geom is None:
                        continue
                    # Operational (28) or unspecified (0); skip under construction/abandoned
                    if exs is not None and int(exs) not in (0, 28):
                        continue
                    cls = draw_class(int(rtt) if rtt is not None else None)
                    nm = clean_name(nam)
                    rnames = [nm] if nm else []
                    for pts in iter_wkb_lines(geom):
                        if len(pts) < 2:
                            continue
                        row = {"points": pts, "names": rnames, "district": "CA", "draw": cls}
                        out.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
                        roads_total += 1
                        by_class[cls] += 1
                        if rnames:
                            named_total += 1

            for shp in area_shps:
                meta, _, geoms, fields = raw.read(f"/vsizip/{zpath}/{shp}", columns=["nam"])
                for geom, nam in zip(geoms, fields[0].tolist()):
                    if geom is None:
                        continue
                    nm = clean_name(nam)
                    if not nm:
                        continue
                    poly = from_wkb(geom)
                    area = float(poly.area)
                    pt = poly.representative_point()
                    lon, lat = float(pt.x), float(pt.y)
                    key = nm.lower()
                    clusters = area_places.setdefault(key, [])
                    merged = False
                    for cl in clusters:
                        if abs(cl["lon"] - lon) < 0.35 and abs(cl["lat"] - lat) < 0.35:
                            cl["total_area"] += area
                            if area > cl["best_area"]:
                                cl["best_area"] = area
                                cl["lon"] = lon
                                cl["lat"] = lat
                            merged = True
                            break
                    if not merged:
                        clusters.append(
                            {
                                "name": nm,
                                "lon": lon,
                                "lat": lat,
                                "best_area": area,
                                "total_area": area,
                            }
                        )

            for shp in pt_shps:
                meta, _, geoms, fields = raw.read(f"/vsizip/{zpath}/{shp}", columns=["nam"])
                for geom, nam in zip(geoms, fields[0].tolist()):
                    if geom is None:
                        continue
                    nm = clean_name(nam)
                    if not nm:
                        continue
                    pt = from_wkb(geom)
                    point_places.append((nm, float(pt.x), float(pt.y)))

    places = []
    seen_coords: dict[str, list[tuple[float, float]]] = {}
    idx = 0
    for key, clusters in sorted(area_places.items()):
        for cl in clusters:
            idx += 1
            weight = max(10, int(round(cl["total_area"] * 1_000_000)))
            places.append(
                {
                    "kind": "place",
                    "state": "CA",
                    "county": "",
                    "code": str(idx),
                    "name": cl["name"],
                    "lon": round(cl["lon"], 6),
                    "lat": round(cl["lat"], 6),
                    "roads": weight,
                }
            )
            seen_coords.setdefault(key, []).append((cl["lon"], cl["lat"]))

    for nm, lon, lat in point_places:
        key = nm.lower()
        existing = seen_coords.get(key, [])
        if any(abs(el - lon) < 0.2 and abs(ea - lat) < 0.2 for el, ea in existing):
            continue
        idx += 1
        places.append(
            {
                "kind": "place",
                "state": "CA",
                "county": "",
                "code": str(idx),
                "name": nm,
                "lon": round(lon, 6),
                "lat": round(lat, 6),
                "roads": 5,
            }
        )
        seen_coords.setdefault(key, []).append((lon, lat))

    (out_dir / "places.json").write_text(json.dumps(places, ensure_ascii=False), encoding="utf-8")
    stats = {
        "libraries": len(zips),
        "roads": roads_total,
        "namedRoads": named_total,
        "byClass": by_class,
        "places": len(places),
    }
    (out_dir / "stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(stats))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: decode-vmap1.py <vmap1_shp_dir> <out_dir>")
    decode(Path(sys.argv[1]), Path(sys.argv[2]))
