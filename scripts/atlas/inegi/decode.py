"""Decode INEGI street sheets. Usage: decode.py YEAR CATALOG CACHE WORK [SHEET ...]."""

import io
import json
import sys
from pathlib import Path
from zipfile import ZipFile

import shapefile
from pyproj import Transformer
from products import select, verify_archive


def layer(archive, member):
    stem = member[:-4]
    files = {
        ext: io.BytesIO(archive.read(stem + "." + ext)) for ext in ("shp", "shx", "dbf")
    }
    return shapefile.Reader(**files, encoding="latin1")


def lines(feature, transform):
    starts = list(feature.shape.parts) + [len(feature.shape.points)]
    for start, end in zip(starts, starts[1:]):
        if end - start >= 2:
            xs, ys = transform.transform(
                *zip(*feature.shape.points[start:end]), errcheck=True
            )
            yield list(zip(xs, ys))


def write(row):
    print(json.dumps(row, ensure_ascii=False, separators=(",", ":")), file=roads)


year_arg, catalog, cache_arg, work_arg, *sheets = sys.argv[1:]
year = int(year_arg)
if not 1995 <= year <= 2007:
    raise ValueError("Target year must be 1995–2007")
cache, work = Path(cache_arg), Path(work_arg)
rows = select(json.loads(Path(catalog).read_text()), year, sheets)
if not rows or (sheets and set(sheets) != {row["clave_carta"] for row in rows}):
    raise ValueError("No eligible edition for one or more requested sheets")
places = []
footprints = []
(work / "sources").mkdir()


def preserve_metadata(archive, upc):
    for name in archive.namelist():
        if name.lower().endswith((".aux", ".txt", ".xml")):
            (work / "sources" / (upc + "-" + Path(name).name)).write_bytes(
                archive.read(name)
            )


for row in rows:
    with (work / (row["key"] + ".ndjson")).open("w") as roads:
        sheet = row["clave_carta"]
        source = cache / (row["key"] + ".zip")
        digest = verify_archive(source, row["key"])
        (work / "sources" / (row["key"] + ".json")).write_text(
            json.dumps(dict(product=row, sha256=digest), ensure_ascii=False)
        )
        with ZipFile(source) as archive:
            preserve_metadata(archive, row["key"])
            bbox = [180, 90, -180, -90]
            for member in archive.namelist():
                fields = Path(member).stem.lower().split("_")
                if not member.lower().endswith(".shp") or len(fields) < 4:
                    continue
                theme = fields[1]
                if theme not in ("calle50", "carretera50", "camino50", "localidad50"):
                    continue
                crs = archive.read(member[:-4] + ".prj").decode("ascii")
                transform = Transformer.from_crs(
                    crs, 4326, always_xy=True, allow_ballpark=False
                )
                for feature in layer(archive, member).iterShapeRecords():
                    attr = feature.record.as_dict()
                    if theme == "localidad50":
                        lon, lat = transform.transform(
                            *feature.shape.points[0], errcheck=True
                        )
                        places.append(
                            dict(
                                kind="place",
                                state=sheet,
                                county=attr["cve_mun"],
                                code=str(attr["cve_local"]),
                                name=attr["nombre"],
                                lon=lon,
                                lat=lat,
                            )
                        )
                        continue
                    number = str(attr.get("numero", "")).strip()
                    names = [number] if number.isdigit() else []
                    for points in lines(feature, transform):
                        xs, ys = zip(*points)
                        bbox = [
                            min(bbox[0], min(xs)),
                            min(bbox[1], min(ys)),
                            max(bbox[2], max(xs)),
                            max(bbox[3], max(ys)),
                        ]
                        write(
                            dict(
                                points=points,
                                district=sheet,
                                names=names,
                                draw="P" if theme == "carretera50" else "L",
                            )
                        )
            if bbox[0] > bbox[2]:
                raise ValueError("No street geometry in " + sheet)
            footprints.append(bbox)
sources = [f"{r['clave_carta']} ({r['edicion']})" for r in rows]
# The 2004 state release stores names on its own generalized lines.
# Keep complete parts inside selected coverage; never snap names to the 50k streets.
if year >= 2004 and any("Jalisco" in r["entidad"] for r in rows):
    sources.append("Jalisco 1:250,000 (October 2003 fieldwork; May 2004 revision)")
    verify_archive(cache / "702825756918.zip", "702825756918")
    with (
        (work / "702825756918.ndjson").open("w") as roads,
        ZipFile(cache / "702825756918.zip") as outer,
    ):
        preserve_metadata(outer, "702825756918")
        with ZipFile(
            io.BytesIO(
                outer.read("conjunto_de_datos/cdv_topograficos_1_250000_jal.zip")
            )
        ) as inner:
            transform = Transformer.from_crs(
                6362, 4326, always_xy=True, allow_ballpark=False
            )
            for feature in layer(inner, "14_calle_l_lcc.shp").iterShapeRecords():
                name = feature.record["NOMBRE"].strip()
                if name.upper() in ("", "N/A", "NINGUNO", "SIN NOMBRE"):
                    continue
                for points in lines(feature, transform):
                    if all(
                        any(w <= x <= e and s <= y <= n for w, s, e, n in footprints)
                        for x, y in points
                    ):
                        write(
                            dict(
                                points=points,
                                district="Jalisco",
                                names=[name],
                                draw="A",
                            )
                        )
(work / "places.json").write_text(json.dumps(places, ensure_ascii=False))
(work / "sheets.txt").write_text(", ".join(sources))
