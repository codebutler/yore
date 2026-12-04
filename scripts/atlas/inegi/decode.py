"""Decode INEGI street sheets. Usage: decode.py YEAR CATALOG CACHE WORK [SHEET ...]."""

import io
import json
import shutil
import sys
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zipfile import ZipFile

from boundaries import build as build_boundaries
from geometry import layer, lines
from products import BOUNDARY_PRODUCTS, select, verify_archive
from pyproj import Transformer
from sheets import cached_sheet, decode_sheet, preserve_metadata, write
from supplements import prepare_states, prepare_text

year_arg, catalog, cache_arg, work_arg, *options = sys.argv[1:]
urban_labels = "--urban-labels" in options
sheets = [arg for arg in options if arg != "--urban-labels"]
year = int(year_arg)
if not 1995 <= year <= 2007:
    raise ValueError("Target year must be 1995–2007")
cache, work = Path(cache_arg), Path(work_arg)
catalog_rows = json.loads(Path(catalog).read_text())
rows = select(catalog_rows, year, sheets)
if not rows or (sheets and set(sheets) != {row["clave_carta"] for row in rows}):
    raise ValueError("No eligible edition for one or more requested sheets")
places = []
footprints = []
(work / "sources").mkdir()


def stage_sheet(row):
    upc = row["key"]
    if sheets:
        digest = verify_archive(cache / (upc + ".zip"), upc)
        dest = work / upc
        dest.mkdir()
        decode_sheet(row, cache, dest, digest, national=False)
    else:
        dest, digest = cached_sheet(row, cache)

    for item in dest.iterdir():
        if item.name not in ("sheet.json", "roads.ndjson"):
            shutil.copyfile(item, work / "sources" / item.name)
    return row, dest, digest, json.loads((dest / "sheet.json").read_text())


road_files = []
manifest = []
# Process independent archives concurrently, retaining the ordered catalog
# sequence for the street IDs, indexes and per-sheet provenance.
with ThreadPoolExecutor(max_workers=4) as pool:
    for row, dest, digest, details in pool.map(stage_sheet, rows):
        places.extend(details["places"])
        bbox = details["bbox"]
        if bbox[0] <= bbox[2]:
            footprints.append(bbox)
            road_files.append(str(dest / "roads.ndjson"))
        manifest.append(
            {
                "sheet": row["clave_carta"],
                "edition": row["edicion"],
                "upc": row["key"],
                "sha256": digest,
                "streetParts": details["streets"],
                "roadParts": details["roads"],
                "roadBounds": bbox if bbox[0] <= bbox[2] else None,
            }
        )
if not sheets:
    (work / "sources" / "sheets.json").write_text(
        json.dumps(manifest, ensure_ascii=False)
    )
    summary = {
        "selected": len(manifest),
        "withRoads": len(footprints),
        "withStreets": sum(m["streetParts"] > 0 for m in manifest),
        "byEdition": dict(sorted(Counter(m["edition"] for m in manifest).items())),
    }
    (work / "coverage.json").write_text(json.dumps(summary))

sources = (
    [f"{r['clave_carta']} ({r['edicion']})" for r in rows]
    if sheets
    else [
        (
            f"{len(rows)} selected sheets, {len(footprints)} with roads, "
            f"{sum(m['streetParts'] > 0 for m in manifest)} with street lines. "
            "Sheet IDs, editions and road extents in /sources/sheets.json"
        )
    ]
)
# The 2004 state release stores names on its own generalized lines.
# Keep complete parts inside selected coverage; never snap names to the 50k streets.
if sheets and year >= 2004 and any("Jalisco" in r["entidad"] for r in rows):
    sources.append("Jalisco 1:250,000 (October 2003 fieldwork; May 2004 revision)")
    verify_archive(cache / "702825756918.zip", "702825756918")
    with (
        (work / "702825756918.ndjson").open("w") as roads,
        ZipFile(cache / "702825756918.zip") as outer,
    ):
        preserve_metadata(outer, "702825756918", work / "sources")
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
                            roads,
                            {
                                "points": points,
                                "district": "Jalisco",
                                "names": [name],
                                "draw": "A",
                            },
                        )
if (work / "702825756918.ndjson").exists():
    road_files.append(str(work / "702825756918.ndjson"))
if not sheets and year >= 2004:
    state_dir, state_products = prepare_states(catalog_rows, cache)
    state_sources = work / "sources" / "states"
    state_sources.mkdir()
    for upc in state_products:
        road_files.append(str(state_dir / (upc + "-roads.ndjson")))
        places.extend(json.loads((state_dir / (upc + "-places.json")).read_text()))
        receipt = state_dir / "sources" / (upc + ".json")
        digest = verify_archive(cache / (upc + ".zip"), upc)
        if json.loads(receipt.read_text())["sha256"] != digest:
            raise ValueError("State source differs from its prepared layer: " + upc)
        shutil.copyfile(receipt, state_sources / receipt.name)
        # San Luis Potosí reverses the publisher's data and metadata folder names.
        with ZipFile(cache / (upc + ".zip")) as archive:
            preserve_metadata(archive, upc, state_sources)
    shutil.copyfile(state_dir / "rail.pmtiles", work / "rail.pmtiles")
    sources.append("32 state 1:250,000 transport and settlement releases (2004)")
if urban_labels and not sheets and year >= 2005:
    urban_catalog = json.loads((cache.parent / "urban-2005.json").read_text())
    urban_dir = prepare_text(urban_catalog, cache)
    shutil.copytree(urban_dir / "sources", work / "sources" / "urban")
    shutil.copyfile(urban_dir / "annotations.pmtiles", work / "annotations.pmtiles")
    sources.append("Cartografía Geoestadística Urbana 2005: approximate placed text")
if sheets:
    # Preserve the pilot's original UPC order and deterministic street IDs.
    road_files.sort()
(work / "road-files.json").write_text(json.dumps(road_files))
if not sheets:
    vintage = max(y for y in BOUNDARY_PRODUCTS if y <= year)
    boundary_dir = cache.parent / "boundaries" / str(vintage)
    pmtiles = boundary_dir / "boundaries.pmtiles"
    if not pmtiles.exists():
        boundary_dir.parent.mkdir(parents=True, exist_ok=True)
        temp = Path(tempfile.mkdtemp(dir=boundary_dir.parent))
        try:
            with tempfile.TemporaryDirectory() as scratch:
                from_dir = Path(scratch)
                build_boundaries(vintage, cache, from_dir)
                for name in ("boundaries.pmtiles", "boundary-source.json"):
                    shutil.copyfile(from_dir / name, temp / name)
            try:
                temp.rename(boundary_dir)
            except OSError:
                if not pmtiles.is_file():
                    raise
        finally:
            if temp.exists():
                shutil.rmtree(temp)
    with pmtiles.open("rb") as source:
        if source.read(8) != b"PMTiles\x03":
            raise ValueError("Boundary PMTiles build is incomplete: " + str(pmtiles))
    shutil.copyfile(pmtiles, work / "boundaries.pmtiles")
    boundary = json.loads((boundary_dir / "boundary-source.json").read_text())
    upc = BOUNDARY_PRODUCTS[vintage]
    boundary_digest = verify_archive(cache / (upc + ".zip"), upc)
    if boundary.get("sha256", boundary_digest) != boundary_digest:
        raise ValueError("Marco source differs from its prepared boundary layer")
    boundary["sha256"] = boundary_digest
    (work / "sources" / "boundary-source.json").write_text(
        json.dumps(boundary, ensure_ascii=False)
    )
    sources.append(f"Marco Geoestadístico municipal {vintage}")
    credits = [
        "Fuente: INEGI, Conjunto de datos vectoriales de información topográfica, Serie II 1:50 000.",
        f"Marco Geoestadístico municipal {vintage} (UPC {upc}).",
        "The target year selects sheet editions available through that year. Individual observation and revision dates are in the accompanying original metadata.",
        "Atlas selected and reprojected the source geometries to WGS84, classified road lines and converted municipal boundaries into display tiles.",
    ]
    if year >= 2004:
        credits.append(
            "INEGI 2004 state topographic releases (1:250 000) supply named avenues, highways, rail and places on their original generalized geometry."
        )
    if urban_labels and year >= 2005:
        credits.append(
            "Cartografía Geoestadística Urbana 2005 supplies approximate cartographic text for local study. "
            "Its Leeme.txt and Usuario.lee retain the INEGI ©2006 restriction on reproduction for profit. "
            "The covered and label-bearing locality counts are in /sources/urban/coverage.json."
        )
    if year >= 2005 and not urban_labels:
        credits.append(
            "The urban census text layer is omitted. Street names come from the 2004 state transport releases."
        )
    if "crsSource" in boundary:
        credits.append(
            "The 2005 municipal polygons lack a PRJ. Atlas applied the ITRF92 Lambert definition from the same Marco release’s urban AGEB layer after matching vertices in six regions. See /sources/boundary-source.json."
        )
    if vintage == 2007:
        with ZipFile(cache / (upc + ".zip")) as outer:
            with ZipFile(io.BytesIO(outer.read(boundary["archive"]))) as municipal:
                for ext in (".xml", ".prj"):
                    name = boundary["table"] + ext
                    (work / "sources" / name).write_bytes(municipal.read(name))
        credits.append(
            "The 2007 Marco municipal edition includes an ArcGIS processing history. "
            "It records a projection definition on 12 October 2010 and a municipal key calculation on 20 December 2010. "
            "The original Municipios_2007.xml and Municipios_2007.prj are in /sources."
        )
    credits.extend(
        [
            "No house-number ranges or verified routing graph.",
            "INEGI Términos de Libre Uso: https://www.inegi.org.mx/inegi/terminos.html",
        ]
    )
    (work / "sources" / "README.txt").write_text(
        "\n".join(credits) + "\n", encoding="utf8"
    )
if not sheets:
    # Prefer the finer-scale point for a locality filed at both scales. Zero
    # or missing codes do not identify a locality across different sheets.
    unique = {}
    for place in places:
        key = tuple(place[k] for k in ("state", "county", "code"))
        if not str(place["code"]).isdigit() or not int(place["code"]):
            key += (place["name"], place["lon"], place["lat"])
        unique.setdefault(key, place)
    places = list(unique.values())
(work / "places.json").write_text(json.dumps(places, ensure_ascii=False))
(work / "sheets.txt").write_text(", ".join(sources))
