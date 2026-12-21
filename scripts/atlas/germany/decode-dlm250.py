"""Decode BKG DLM250 (Digitales Landschaftsmodell 1:250 000) shapefiles.

Extracts operational road centrelines (ver02_l.shp, OBA=3101, ZUS in {0, 1100})
and inhabited municipalities (geb06_f.shp, EWZ > 0, tagged with Bundesland from
geb02_f.shp) from ETRS89 UTM32N (EPSG:25832) into WGS84 roads.ndjson and
places.json for build-germany-dlm250-edition.ts.

Run via:
  uv run --with pyogrio --with pyproj --with shapely python3 \
    scripts/atlas/germany/decode-dlm250.py <dlm250_ebenen_dir> <out_dir>
"""

import json
import re
import struct
import sys
from pathlib import Path

import pyogrio.raw as raw
from pyproj import Transformer
from shapely import from_wkb

ROAD_CLASSES: dict[int, tuple[str, str]] = {
    1301: ("P", "A1"),  # Bundesautobahn
    1303: ("S", "A2"),  # Bundesstraße
    1305: ("A", "A3"),  # Landesstraße / Staatsstraße
    1306: ("L", "A4"),  # Kreisstraße
}


def parse_route_names(kn: str | None, gn: str | None) -> list[str]:
    """Split ATKIS KN/GN route codes, putting German numbers ahead of E-routes."""
    national: list[str] = []
    euro: list[str] = []
    other: list[str] = []
    seen: set[str] = set()
    if kn:
        for raw_part in re.split(r"[:;]", kn):
            part = raw_part.strip()
            if not part or part == "NNNN" or part in seen:
                continue
            seen.add(part)
            if re.match(r"^E\d+", part):
                euro.append(part)
            else:
                national.append(part)
    if gn:
        name = gn.strip()
        if name and name != "NNNN" and name not in seen:
            seen.add(name)
            other.append(name)
    return national + euro + other


def iter_wkb_lines(wkb: bytes):
    """Yield (xs, ys) sequences from WKB LineString/MultiLineString."""
    if not wkb or len(wkb) < 5:
        return
    view = memoryview(wkb)

    def read_linestring(off: int):
        bo = "<" if view[off] == 1 else ">"
        gtype = struct.unpack_from(bo + "I", view, off + 1)[0]
        off += 5
        base = gtype % 1000
        if base != 2:
            raise ValueError(f"Expected WKB LineString, got {gtype}")
        has_z = (gtype & 0x80000000) != 0 or gtype in (1002, 3002)
        has_m = (gtype & 0x40000000) != 0 or gtype in (2002, 3002)
        stride = 16 + (8 if has_z else 0) + (8 if has_m else 0)
        npts = struct.unpack_from(bo + "I", view, off)[0]
        off += 4
        xs = []
        ys = []
        for _ in range(npts):
            x, y = struct.unpack_from(bo + "dd", view, off)
            xs.append(x)
            ys.append(y)
            off += stride
        return xs, ys, off

    bo = "<" if view[0] == 1 else ">"
    gtype = struct.unpack_from(bo + "I", view, 1)[0]
    base = gtype % 1000
    if base == 2:
        xs, ys, _ = read_linestring(0)
        yield xs, ys
    elif base == 5:
        nparts = struct.unpack_from(bo + "I", view, 5)[0]
        off = 9
        for _ in range(nparts):
            xs, ys, off = read_linestring(off)
            yield xs, ys
    else:
        raise ValueError(f"Unsupported WKB geometry type {gtype}")


def decode(ebenen_dir: Path, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    transformer = Transformer.from_crs(25832, 4326, always_xy=True)

    meta, _, geoms, fields = raw.read(
        str(ebenen_dir / "ver02_l.shp"),
        columns=["OBA", "WDM", "ZUS", "KN", "GN"],
    )
    cols = dict(zip(meta["fields"], fields))
    obas = cols["OBA"].tolist()
    wdms = cols["WDM"].tolist()
    zuss = cols["ZUS"].tolist()
    kns = cols["KN"].tolist()
    gns = cols["GN"].tolist()

    road_count = 0
    named_count = 0
    by_class = {"P": 0, "S": 0, "A": 0, "L": 0}
    roads_path = out_dir / "roads.ndjson"

    with roads_path.open("w", encoding="utf-8") as out:
        batch_meta: list[tuple[str, str, list[str], int, int]] = []
        batch_xs: list[float] = []
        batch_ys: list[float] = []

        def flush_batch() -> None:
            if not batch_meta:
                return
            lons, lats = transformer.transform(batch_xs, batch_ys, errcheck=True)
            for draw, routing_cls, names, start, end in batch_meta:
                pts = [[round(lons[k], 6), round(lats[k], 6)] for k in range(start, end)]
                row = {
                    "points": pts,
                    "names": names,
                    "district": "DE",
                    "draw": draw,
                    "routingClass": routing_cls,
                }
                out.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
            batch_meta.clear()
            batch_xs.clear()
            batch_ys.clear()

        for geom, oba, wdm, zus, kn, gn in zip(geoms, obas, wdms, zuss, kns, gns):
            if geom is None or oba != 3101 or zus not in (0, 1100):
                continue
            draw, routing_cls = ROAD_CLASSES.get(int(wdm or 0), ("L", "A4"))
            names = parse_route_names(
                str(kn) if kn is not None else None,
                str(gn) if gn is not None else None,
            )
            for xs, ys in iter_wkb_lines(geom):
                if len(xs) < 2:
                    continue
                start = len(batch_xs)
                batch_xs.extend(xs)
                batch_ys.extend(ys)
                batch_meta.append((draw, routing_cls, names, start, len(batch_xs)))
                road_count += 1
                by_class[draw] += 1
                if names:
                    named_count += 1
                if len(batch_xs) >= 100_000:
                    flush_batch()
        flush_batch()

    # Load Bundesländer names from geb02_f.shp (keyed by 2-digit AGS prefix)
    m2, _, _, f2 = raw.read(
        str(ebenen_dir / "geb02_f.shp"),
        read_geometry=False,
        columns=["KN", "GN"],
    )
    c2 = dict(zip(m2["fields"], f2))
    states_by_prefix = {
        str(kn)[:2]: str(gn).strip()
        for kn, gn in zip(c2["KN"].tolist(), c2["GN"].tolist())
        if kn is not None and gn is not None
    }

    # Load inhabited municipalities from geb06_f.shp
    m6, _, g6, f6 = raw.read(
        str(ebenen_dir / "geb06_f.shp"),
        columns=["KN", "GN", "EWZ"],
    )
    c6 = dict(zip(m6["fields"], f6))
    pxs: list[float] = []
    pys: list[float] = []
    pmeta: list[tuple[str, str, str, int]] = []
    for geom, kn, gn, ewz in zip(g6, c6["KN"].tolist(), c6["GN"].tolist(), c6["EWZ"].tolist()):
        if geom is None or gn is None or kn is None:
            continue
        pop = int(ewz or 0)
        if pop <= 0:
            continue
        name = str(gn).strip()
        if not name or name == "NNNN":
            continue
        kn_s = str(kn).strip()
        pt = from_wkb(geom).representative_point()
        pxs.append(pt.x)
        pys.append(pt.y)
        pmeta.append((kn_s, states_by_prefix.get(kn_s[:2], ""), name, pop))

    plons, plats = transformer.transform(pxs, pys, errcheck=True)
    places = [
        {
            "kind": "place",
            "state": "DE",
            "county": land,
            "code": kn_s,
            "name": name,
            "lon": round(float(lon), 6),
            "lat": round(float(lat), 6),
            "roads": pop,
        }
        for (kn_s, land, name, pop), lon, lat in zip(pmeta, plons, plats)
    ]

    (out_dir / "places.json").write_text(json.dumps(places, ensure_ascii=False), encoding="utf-8")
    stats = {
        "roads": road_count,
        "namedRoads": named_count,
        "byClass": by_class,
        "places": len(places),
        "states": len(states_by_prefix),
    }
    (out_dir / "stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(stats))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: decode-dlm250.py <dlm250_ebenen_dir> <out_dir>")
    decode(Path(sys.argv[1]), Path(sys.argv[2]))
