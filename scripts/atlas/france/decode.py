"""Decode the pinned IGN archives with pyproj and pyshp (build host only)."""
import os
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import shapefile
from pyproj import CRS, Transformer


def open_layer(archive, layer, work, digest, missing_crs=None):
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError(f"Unexpected archive for {layer}: {archive}")
    subprocess.run(["7z", "e", "-y", "-ssc-", f"-o{work}", str(archive),
                    "-r", f"{layer}.*"], check=True, stdout=subprocess.DEVNULL)
    files = {p.suffix.lower(): p for p in work.iterdir() if p.stem.upper() == layer}
    crs = CRS.from_wkt(files[".prj"].read_text()) if ".prj" in files else CRS.from_epsg(missing_crs)
    transform = Transformer.from_crs(crs, 4326, always_xy=True)
    encoding = files[".cpg"].read_text().strip() if ".cpg" in files else "latin1"
    reader = shapefile.Reader(shp=str(files[".shp"]), dbf=str(files[".dbf"]),
                              shx=str(files[".shx"]), encoding=encoding)
    return reader, transform


def parts(shape, transform):
    starts = [*shape.parts, len(shape.points)]
    for a, b in zip(starts, starts[1:]):
        x, y = zip(*shape.points[a:b])
        lon, lat = transform.transform(x, y, errcheck=True)
        yield [[round(p, 6), round(q, 6)] for p, q in zip(lon, lat)]


def decode(year, route, communes, work):
    manifest = json.loads(Path(__file__).with_name("sources.json").read_text())[year]
    roads, projection = open_layer(route, "TRONCON_ROUTE", work, manifest["ROUTE500"]["sha256"])
    classes = {"Type autoroutier": ("P", "A1"), "Liaison principale": ("S", "A2"),
               "Liaison régionale": ("A", "A3"), "Liaison locale": ("L", "A4"),
               "Bretelle": ("A", "A3")}
    with (work / "roads.ndjson").open("w") as output:
        for feature in roads.iterShapeRecords():
            attr = feature.record
            if attr.ETAT == "En construction":
                continue
            draw, routing = classes[attr.VOCATION]
            names = [n for n in (attr.NUM_ROUTE, attr.RES_EUROPE) if n]
            for points in parts(feature.shape, projection):
                row = dict(points=points, names=names, draw=draw, routingClass=routing, district="FR")
                output.write(json.dumps(row, separators=(",", ":")) + "\n")
    geo, projection = open_layer(communes, "COMMUNE", work, manifest["GEOFLA"]["sha256"], {"2001": 27572, "2003": 2154}.get(year))
    # The DBF chief-lieu columns are hectometres. IGN reprojected some
    # shapes while leaving these attributes in their original Lambert II.
    seat_crs = 2154 if year in ("2003", "2006") else 27572
    seats = Transformer.from_crs(seat_crs, 4326, always_xy=True)
    places = []
    with (work / "boundaries.jsonl").open("w") as output:
        for feature in geo.iterShapeRecords():
            attr = feature.record
            rings = list(parts(feature.shape, projection))
            x, y = attr.X_CHF_LIEU, attr.Y_CHF_LIEU
            if not x or not y:
                # Ronchères in the 2000 DBF has no chief-lieu coordinates.
                x, y = attr.X_CENTROID, attr.Y_CENTROID
            if x and y:
                lon, lat = seats.transform(100 * x, 100 * y, errcheck=True)
            else:
                west, south, east, north = feature.shape.bbox
                lon, lat = projection.transform((west+east)/2, (south+north)/2, errcheck=True)
            if not (-6 < lon < 10 and 41 < lat < 52):
                raise ValueError(f"Unexpected commune coordinates: {attr.NOM_COMM} {lon} {lat}")
            code = attr.CODE_DEPT + attr.CODE_COMM
            boundary = dict(type="Feature", properties={"insee": code, "name": attr.NOM_COMM},
                           geometry={"type": "MultiLineString", "coordinates": rings})
            output.write(json.dumps(boundary, separators=(",", ":")) + "\n")
            places.append(dict(kind="place", county=attr.CODE_DEPT, state="FR", code=code,
                               name=attr.NOM_COMM, lon=lon, lat=lat))
    subprocess.run(["tippecanoe", "-q", "-Z7", "-z10", "--drop-rate=1", "-l", "boundaries",
                    "-o", str(work / "boundaries.pmtiles"), str(work / "boundaries.jsonl")],
                   check=True, env={**os.environ, "TIPPECANOE_MAX_THREADS": "2"})
    (work / "places.json").write_text(json.dumps(places))


if __name__ == "__main__":
    decode(sys.argv[1], *map(Path, sys.argv[2:]))
