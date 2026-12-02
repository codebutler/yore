"""Extract the 2004 state survey's named streets, roads, settlements and rail lines."""

import io
import json
from contextlib import ExitStack
from zipfile import ZipFile

from geometry import layer, lines
from products import verify_archive
from pyproj import Transformer


def extract(row, cache, work):
    upc = row["key"]
    digest = verify_archive(cache / (upc + ".zip"), upc)
    counts = {"streets": 0, "highways": 0, "rail": 0, "places": 0}
    if row["datum"] != "ITRF92":
        raise ValueError("Unexpected state datum: " + upc)
    transform = Transformer.from_crs(6362, 4326, always_xy=True, allow_ballpark=False)
    places = []
    with ExitStack() as stack:
        archive = stack.enter_context(ZipFile(cache / (upc + ".zip")))
        nested = [name for name in archive.namelist() if name.lower().endswith(".zip")]
        if nested:
            (member,) = nested
            archive = stack.enter_context(ZipFile(io.BytesIO(archive.read(member))))
        road_path = work / (upc + "-roads.ndjson")
        roads = stack.enter_context(road_path.open("w"))
        rail = stack.enter_context((work / (upc + "-rail.geojsonl")).open("w"))
        for name in archive.namelist():
            stem = name.lower().rsplit("/", 1)[-1]
            if not stem.endswith("_lcc.shp"):
                continue
            if not any(
                k in stem
                for k in (
                    "_calle_l_",
                    "_carretera_l_",
                    "_localidad_p_",
                    "_via_ferrea_l_",
                )
            ):
                continue
            for feature in layer(archive, name).iterShapeRecords():
                attr = {
                    key.upper(): value
                    for key, value in feature.record.as_dict().items()
                }
                if "_localidad_p_" in stem:
                    lon, lat = transform.transform(
                        *feature.shape.points[0], errcheck=True
                    )
                    places.append(
                        {
                            "kind": "place",
                            "state": str(attr["CVE_EDO"]).zfill(2),
                            "county": str(attr["CVE_MUN"]).zfill(3),
                            "code": str(attr["CVE_LOC"]).zfill(4),
                            "name": attr["NOMBRE"],
                            "lon": lon,
                            "lat": lat,
                        }
                    )
                    counts["places"] += 1
                    continue
                for pts in lines(feature, transform):
                    if "_via_ferrea_l_" in stem:
                        obj = {
                            "type": "Feature",
                            "properties": {},
                            "geometry": {"type": "LineString", "coordinates": pts},
                        }
                        print(json.dumps(obj, separators=(",", ":")), file=rail)
                        counts["rail"] += 1
                        continue
                    street = "_calle_l_" in stem
                    label = str(attr.get("NOMBRE" if street else "NUMERO", "")).strip()
                    names = (
                        []
                        if label.upper() in ("", "N/A", "NINGUNO", "SIN NOMBRE", "S/N")
                        else [label]
                    )
                    data = {
                        "points": pts,
                        "names": names,
                        "district": str(attr["CVE_EDO"]).zfill(2),
                        "town": row["titulo"].split(". ")[-1],
                        "draw": "A" if street else "P",
                    }
                    print(
                        json.dumps(data, ensure_ascii=False, separators=(",", ":")),
                        file=roads,
                    )
                    counts["streets" if street else "highways"] += 1
        if not counts["highways"]:
            raise ValueError("Missing highway layer in " + upc)
    (work / "sources" / (upc + ".json")).write_text(
        json.dumps(
            {"product": row, "sha256": digest, "counts": counts}, ensure_ascii=False
        )
    )
    return road_path, places
