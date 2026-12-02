"""Build the Atlas municipal boundary layer from a dated INEGI Marco release."""

import io
import itertools
import json
import os
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile

import shapefile
from products import BOUNDARY_PRODUCTS, verify_archive
from pyproj import Transformer


def build(year, cache, work):
    vintage = max(y for y in BOUNDARY_PRODUCTS if y <= year)
    upc = BOUNDARY_PRODUCTS[vintage]
    digest = verify_archive(cache / (upc + ".zip"), upc)
    with ZipFile(cache / (upc + ".zip")) as outer:
        (member,) = (
            n
            for n in outer.namelist()
            if n.lower().startswith("mgm") and n.lower().endswith(".zip")
        )
        with ZipFile(io.BytesIO(outer.read(member))) as archive:
            (table,) = (
                n[:-4] for n in archive.namelist() if n.lower().endswith(".shp")
            )
            crs = archive.read(table + ".prj").decode("ascii")
            transform = Transformer.from_crs(
                crs, 4326, always_xy=True, allow_ballpark=False
            )
            reader = shapefile.Reader(
                **{
                    ext: io.BytesIO(archive.read(table + "." + ext))
                    for ext in ("shp", "shx", "dbf")
                },
                encoding="latin1",
            )
            with (work / "boundaries.geojsonl").open("w") as out:
                for shape in reader.iterShapes():
                    cuts = list(shape.parts) + [len(shape.points)]
                    rings = []
                    for a, b in itertools.pairwise(cuts):
                        xs, ys = transform.transform(
                            *zip(*shape.points[a:b]), errcheck=True
                        )
                        rings.append(list(zip(xs, ys)))
                    print(
                        json.dumps(
                            {
                                "type": "Feature",
                                "properties": {},
                                "geometry": {
                                    "type": "MultiLineString",
                                    "coordinates": rings,
                                },
                            },
                            separators=(",", ":"),
                        ),
                        file=out,
                    )
            provenance = {
                "year": vintage,
                "sha256": digest,
                "upc": upc,
                "archive": member,
                "table": table,
                "features": len(reader),
                "crs": crs,
            }
            (work / "boundary-source.json").write_text(
                json.dumps(provenance, ensure_ascii=False)
            )
    subprocess.run(
        [
            "tippecanoe",
            "-q",
            "-Z5",
            "-z10",
            "--drop-rate=1",
            "-l",
            "boundaries",
            "-o",
            str(work / "boundaries.pmtiles"),
            str(work / "boundaries.geojsonl"),
        ],
        check=True,
        env={**os.environ, "TIPPECANOE_MAX_THREADS": "2"},
    )
    return vintage


if __name__ == "__main__":
    build(int(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]))
