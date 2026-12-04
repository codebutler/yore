"""Extract street sheets once per source hash for target-year assemblies."""

import json
import shutil
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

from geometry import layer, lines
from products import verify_archive
from pyproj import Transformer


def write(roads, row):
    print(json.dumps(row, ensure_ascii=False, separators=(",", ":")), file=roads)


def preserve_metadata(archive, upc, dest):
    for name in archive.namelist():
        if name.lower().endswith((".aux", ".txt", ".xml")):
            (dest / (upc + "-" + Path(name).name)).write_bytes(archive.read(name))


def decode_sheet(row, cache, dest, digest, national):
    places = []
    road_parts = street_parts = 0
    with (dest / "roads.ndjson").open("w") as roads:
        sheet = row["clave_carta"]
        source = cache / (row["key"] + ".zip")

        (dest / (row["key"] + ".json")).write_text(
            json.dumps({"product": row, "sha256": digest}, ensure_ascii=False)
        )
        with ZipFile(source) as archive:
            preserve_metadata(archive, row["key"], dest)
            bbox = [180, 90, -180, -90]
            members = {n.lower(): n for n in archive.namelist()}
            for member in archive.namelist():
                fields = Path(member).stem.lower().split("_")
                if not member.lower().endswith(".shp") or len(fields) < 4:
                    continue
                theme = fields[1]
                if theme not in ("calle50", "carretera50", "camino50", "localidad50"):
                    continue
                geometry_type = "p" if theme == "localidad50" else "l"
                if fields[-2] != geometry_type:
                    continue
                crs = archive.read(members[member[:-4].lower() + ".prj"]).decode(
                    "ascii"
                )
                transform = Transformer.from_crs(
                    crs, 4326, always_xy=True, allow_ballpark=False
                )
                for feature in layer(archive, member).iterShapeRecords():
                    attr = {k.lower(): v for k, v in feature.record.as_dict().items()}
                    if theme == "localidad50":
                        lon, lat = transform.transform(
                            *feature.shape.points[0], errcheck=True
                        )
                        places.append(
                            {
                                "kind": "place",
                                "state": str(attr["cve_edo"]).zfill(2)
                                if national
                                else sheet,
                                "county": attr["cve_mun"],
                                "code": str(attr["cve_local"]).zfill(4)
                                if national
                                else str(attr["cve_local"]),
                                "name": attr["nombre"],
                                "lon": lon,
                                "lat": lat,
                            }
                        )
                        continue
                    number = str(attr.get("numero", "")).strip()
                    names = [number] if number.isdigit() else []
                    for points in lines(feature, transform):
                        road_parts += 1
                        street_parts += theme == "calle50"
                        xs, ys = zip(*points)
                        bbox = [
                            min(bbox[0], min(xs)),
                            min(bbox[1], min(ys)),
                            max(bbox[2], max(xs)),
                            max(bbox[3], max(ys)),
                        ]
                        write(
                            roads,
                            {
                                "points": points,
                                "district": sheet,
                                "names": names,
                                "draw": "P" if theme == "carretera50" else "L",
                            },
                        )
            if bbox[0] > bbox[2] and any(
                name.lower().endswith(".shp") and "50_" in name.lower()
                for name in archive.namelist()
            ):
                print(
                    f"{sheet} ({row['edicion']}): source sheet contains no road lines",
                    file=sys.stderr,
                )
            elif bbox[0] > bbox[2]:
                raise ValueError("Unrecognized sheet layout: " + sheet)
    (dest / "sheet.json").write_text(
        json.dumps(
            {
                "places": places,
                "bbox": bbox,
                "roads": road_parts,
                "streets": street_parts,
            }
        )
    )


def cached_sheet(row, cache):
    upc = row["key"]
    digest = verify_archive(cache / (upc + ".zip"), upc)
    parent = cache.parent / "decoded" / "v2"
    parent.mkdir(parents=True, exist_ok=True)
    dest = parent / (upc + "-" + digest)
    if not dest.is_dir():
        tmp = Path(tempfile.mkdtemp(dir=parent))
        try:
            decode_sheet(row, cache, tmp, digest, national=True)
            try:
                tmp.rename(dest)
            except OSError:
                if not dest.is_dir():
                    raise
        finally:
            if tmp.exists():
                shutil.rmtree(tmp)
    return dest, digest
