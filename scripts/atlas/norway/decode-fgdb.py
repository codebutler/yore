"""Decode a Kartverket N50 Kartdata Historiske Data File Geodatabase (.gdb).

Extracts BilVeg (motor-vehicle road centrelines) and settlement place names
(Navn with NAVNTYPE in {100, 101, 102, 104}) from EPSG:25833 (EUREF89 UTM 33N)
into WGS84 roads.ndjson and places.json for build-norway-n50-edition.ts.

Run via:
  uv run --with pyogrio --with pyproj python3 scripts/atlas/norway/decode-fgdb.py <n50.gdb> <out_dir>
"""

import json
import math
import struct
import sys
from pathlib import Path

import pyogrio.raw as raw
from pyproj import Transformer

SETTLEMENT_NAVNTYPE = (100, 101, 102, 104)


def draw_class(veg_type: str | None, veg_klasse: str | None) -> str:
    if veg_klasse in ("MA", "MB") or veg_type == "E":
        return "P"
    if veg_type == "R":
        return "S"
    if veg_type == "F":
        return "A"
    if veg_type == "K":
        return "L"
    return "O"


def route_names(veg_type: str | None, veg_nummer: int | None) -> list[str]:
    if veg_nummer is None or veg_nummer <= 0:
        return []
    n = str(int(veg_nummer))
    if veg_type == "E":
        return [f"E{n}"]
    if veg_type == "R":
        return [f"Rv {n}"]
    if veg_type == "F":
        return [f"Fv {n}"]
    return []


def iter_wkb_lines(wkb: bytes):
    """Yield coordinate sequences [(x, y), ...] from WKB LineString/MultiLineString."""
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


def decode(gdb_path: Path, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    transformer = Transformer.from_crs(25833, 4326, always_xy=True)

    meta, _, geoms, fields = raw.read(
        str(gdb_path),
        layer="BilVeg",
        columns=["VEGTYPE", "VEGKLASSE", "VEGNUMMER", "OPPDATERT"],
    )
    cols = dict(zip(meta["fields"], fields))
    veg_types = cols["VEGTYPE"].tolist()
    veg_klasses = cols["VEGKLASSE"].tolist()
    veg_nummers = cols["VEGNUMMER"].tolist()
    oppdaterts = [str(d)[:10] for d in cols["OPPDATERT"].tolist() if d is not None]
    max_updated = max(oppdaterts) if oppdaterts else None

    road_count = 0
    named_count = 0
    roads_path = out_dir / "roads.ndjson"
    with roads_path.open("w", encoding="utf-8") as out:
        batch_meta: list[tuple[str, list[str], int, int]] = []
        batch_xs: list[float] = []
        batch_ys: list[float] = []

        def flush_batch() -> None:
            if not batch_meta:
                return
            lons, lats = transformer.transform(batch_xs, batch_ys, errcheck=True)
            for draw, names, start, end in batch_meta:
                pts = [[round(lons[k], 6), round(lats[k], 6)] for k in range(start, end)]
                row = {"points": pts, "names": names, "district": "NO", "draw": draw}
                out.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
            batch_meta.clear()
            batch_xs.clear()
            batch_ys.clear()

        for geom, vt, vk, vn in zip(geoms, veg_types, veg_klasses, veg_nummers):
            if geom is None:
                continue
            vt_s = str(vt).strip() if vt is not None else None
            vk_s = str(vk).strip() if vk is not None else None
            vn_i = int(vn) if vn is not None else None
            draw = draw_class(vt_s, vk_s)
            names = route_names(vt_s, vn_i)
            for xs, ys in iter_wkb_lines(geom):
                if len(xs) < 2:
                    continue
                start = len(batch_xs)
                batch_xs.extend(xs)
                batch_ys.extend(ys)
                batch_meta.append((draw, names, start, len(batch_xs)))
                road_count += 1
                if names:
                    named_count += 1
                if len(batch_xs) >= 100_000:
                    flush_batch()
        flush_batch()

    nmeta, _, _, nfields = raw.read(
        str(gdb_path),
        layer="Navn",
        read_geometry=False,
        columns=["NAVNTYPE", "SNAVN", "STRENG", "TEXTSTRING", "SSR_ID", "KOMM", "OBJEKT_X", "OBJEKT_Y"],
        where="NAVNTYPE IN (100, 101, 102, 104)",
    )
    ncols = dict(zip(nmeta["fields"], nfields))
    seen: set[str] = set()
    places = []
    pxs: list[float] = []
    pys: list[float] = []
    pmeta: list[tuple[str, str]] = []
    for i in range(len(ncols["NAVNTYPE"])):
        x = ncols["OBJEKT_X"][i]
        y = ncols["OBJEKT_Y"][i]
        if x is None or y is None or not math.isfinite(float(x)) or not math.isfinite(float(y)):
            continue
        snavn = str(ncols["SNAVN"][i] or "").strip()
        streng = str(ncols["STRENG"][i] or ncols["TEXTSTRING"][i] or "").strip()
        name = snavn or streng
        if not name:
            continue
        ssr = ncols["SSR_ID"][i]
        komm = str(ncols["KOMM"][i] or "").strip()
        key = f"ssr:{int(ssr)}" if ssr is not None and int(ssr) > 0 else f"{komm}:{name}"
        if key in seen:
            continue
        seen.add(key)
        pxs.append(float(x))
        pys.append(float(y))
        pmeta.append((name, komm))

    plons, plats = transformer.transform(pxs, pys, errcheck=True)
    for idx, ((name, komm), lon, lat) in enumerate(zip(pmeta, plons, plats), start=1):
        places.append(
            {
                "kind": "place",
                "state": "NO",
                "county": komm,
                "code": str(idx),
                "name": name,
                "lon": round(float(lon), 6),
                "lat": round(float(lat), 6),
            }
        )

    ameta, _, _, afields = raw.read(
        str(gdb_path),
        layer="AdminFlate",
        read_geometry=False,
        columns=["OBJTYPE", "KOMM"],
    )
    acols = dict(zip(ameta["fields"], afields))
    municipalities = len(
        {
            str(k).strip()
            for obj, k in zip(acols["OBJTYPE"].tolist(), acols["KOMM"].tolist())
            if obj == "Kommune" and k is not None and str(k).strip()
        }
    )

    (out_dir / "places.json").write_text(json.dumps(places, ensure_ascii=False), encoding="utf-8")
    stats = {
        "roads": road_count,
        "namedRoads": named_count,
        "places": len(places),
        "municipalities": municipalities,
        "maxUpdated": max_updated,
    }
    (out_dir / "stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(stats))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: decode-fgdb.py <n50.gdb> <out_dir>")
    decode(Path(sys.argv[1]), Path(sys.argv[2]))
