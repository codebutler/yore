"""Build the Atlas municipal boundary layer from a dated INEGI Marco release."""

import hashlib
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

# Centimetre-rounded vertices independently present in the municipal and
# georeferenced urban AGEB layers of the 2005 Marco product.
MARCO_2005_CONTROLS = {
    "Tijuana": (1078441.45, 2335416.80),
    "Monterrey": (2666632.85, 1512949.77),
    "Guadalajara": (2366055.30, 952612.25),
    "Mexico City": (2801013.79, 828601.22),
    "Oaxaca": (3063394.27, 574443.99),
    "Mérida": (3753941.04, 1039039.40),
}


def confirm_controls(reader):
    remaining = set(MARCO_2005_CONTROLS.values())
    for shape in reader.iterShapes():
        w, s, e, n = shape.bbox
        if any(
            w - 0.01 <= x <= e + 0.01 and s - 0.01 <= y <= n + 0.01
            for x, y in remaining
        ):
            remaining.difference_update(
                (round(x, 2), round(y, 2)) for x, y in shape.points
            )
            if not remaining:
                return
    raise ValueError("Missing shared 2005 Marco control vertices: " + str(remaining))


def municipal_crs(outer, archive, table, vintage, reader):
    projection = table + ".prj"
    if projection in archive.namelist():
        return archive.read(projection).decode("ascii"), {}
    if vintage != 2005:
        raise ValueError("Missing municipal projection for " + str(vintage))
    sibling = "mgau2005v_1_0.zip"
    projection = "agebs_urb_2005.prj"
    with ZipFile(io.BytesIO(outer.read(sibling))) as urban:
        prj = urban.read(projection)
        digest = hashlib.sha256(prj).hexdigest()
        if digest != "cd38ed115760656dc87d66b2bdd958ad4a5eacbd13ef6490058abc8e6eaefa7f":
            raise ValueError("The 2005 Marco sibling PRJ has changed")
        with shapefile.Reader(
            shp=io.BytesIO(urban.read("agebs_urb_2005.shp"))
        ) as features:
            confirm_controls(features)
    confirm_controls(reader)
    return prj.decode("ascii"), {
        "crsSource": {
            "siblingArchive": sibling,
            "projectionFile": projection,
            "sha256": digest,
            "basis": "The municipal SHP lacks a PRJ. Both layers share these projected vertices to 0.01 m.",
            "controlVerticesMetres": MARCO_2005_CONTROLS,
        }
    }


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
            reader = shapefile.Reader(
                **{
                    ext: io.BytesIO(archive.read(table + "." + ext))
                    for ext in ("shp", "shx", "dbf")
                },
                encoding="latin1",
            )
            crs, evidence = municipal_crs(outer, archive, table, vintage, reader)
            transform = Transformer.from_crs(
                crs, 4326, always_xy=True, allow_ballpark=False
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
                **evidence,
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
