"""Write the 2005 census cartography's printed text as georeferenced point annotations."""

import io
import json
import re
import subprocess
from pathlib import PureWindowsPath
from zipfile import ZipFile

import shapefile
from geometry import layer
from pyproj import Transformer


# CatalogoL is the publisher's crosswalk from nine-digit locality key to UTM zone.
def zones(pdf):
    text = subprocess.run(
        ["pdftotext", "-layout", "-", "-"],
        input=pdf,
        stdout=subprocess.PIPE,
        check=True,
    ).stdout.decode("utf8")
    result = {}
    for code, zone in re.findall(
        r"\b(\d{9})\s+[^\n]+?\s+(\d{2})\s*$", text, re.MULTILINE
    ):
        if code in result and result[code] != int(zone):
            raise ValueError("Ambiguous census UTM zone for " + code)
        result[code] = int(zone)
    return result


def covered_localities(archive):
    return {
        match[1]
        for member in archive.infolist()
        if member.file_size > 100
        and (
            match := re.fullmatch(
                r"(\d{9})[ailmst](?:_utm_itrf92)?\.shp",
                PureWindowsPath(member.filename).name,
                re.IGNORECASE,
            )
        )
    }


def label_name(value):
    name = value.strip()
    return "" if name.upper() in ("S/N", "SIN NOMBRE") else name


def text_field(table):
    # Some T tables, including locality 204400001, have only a feature ID.
    return next(
        (field[0] for field in table.fields if field[0].upper() == "TEXTSTRING"), None
    )


def text_layers(archive, seen):
    """Yield each placed-text layer once, checking the paired SHP/DBF for repeats."""
    members = {m.filename.casefold(): m for m in archive.infolist()}
    for member in archive.infolist():
        name = PureWindowsPath(member.filename).name
        match = re.fullmatch(r"(\d{9})t(?:_utm_itrf92)?\.dbf", name, re.IGNORECASE)
        if not match:
            continue
        code = match[1]
        shape = members[member.filename[:-4].casefold() + ".shp"]
        signature = (member.CRC, member.file_size, shape.CRC, shape.file_size)
        if code in seen:
            if seen[code] != signature:
                raise ValueError("Conflicting copies of urban text layer " + code)
            continue
        seen[code] = signature
        yield code, shape.filename, member.filename


def extract(archive, zonemap, output, municipality, seen):
    counts = {
        code: 0 for code in covered_localities(archive) if code.startswith(municipality)
    }
    for code, member, _ in text_layers(archive, seen):
        if code not in counts:
            continue
        # EPSG:4483 is Mexico ITRF92 / UTM 10N. INEGI uses zones 11N through 16N.
        zone = zonemap[code]
        if not 11 <= zone <= 16:
            raise ValueError(f"Unexpected UTM zone {zone} for {code}")
        transform = Transformer.from_crs(
            4473 + zone, 4326, always_xy=True, allow_ballpark=False
        )
        table = layer(archive, member)
        field = text_field(table)
        if field is None:
            continue
        count = 0
        for feature in table.iterShapeRecords():
            name = label_name(feature.record[field])
            if not name:
                continue
            lon, lat = transform.transform(*feature.shape.points[0], errcheck=True)
            if not -119 <= lon <= -86 or not 14 <= lat <= 33:
                raise ValueError(f"Outside Mexico: {code}, {lon}, {lat}")
            row = {
                "type": "Feature",
                "properties": {"name": name},
                "geometry": {"type": "Point", "coordinates": [lon, lat]},
            }
            print(
                json.dumps(row, separators=(",", ":"), ensure_ascii=False), file=output
            )
            count += 1
        counts[code] = count
    return counts


def coverage_report(products, cache, workers=3):
    from concurrent.futures import ThreadPoolExecutor

    paths = [
        cache / (r["key"] + ".zip")
        for r in products
        if r["edicion"] == 2005 and any(f["extension"] == "SHP" for f in r["formatos"])
    ]
    localities = {}
    repeated = set()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for path, counts in zip(paths, pool.map(coverage, paths)):
            for code in counts.keys() & localities.keys():
                if counts[code] != localities[code]:
                    raise ValueError(
                        "Conflicting census text counts for "
                        + code
                        + " in "
                        + str(path)
                    )
                repeated.add(code)
            localities.update(counts)
    return {
        "products": len(paths),
        "coveredLocalities": len(localities),
        "labelBearingLocalities": sum(n > 0 for n in localities.values()),
        "nonemptyLabels": sum(localities.values()),
        "repeatedLocalities": sorted(repeated),
        "labelsByLocality": localities,
    }


def locality_archives(outer):
    members = [n for n in outer.namelist() if n.lower().endswith(".zip")]
    if members:
        for member in members:
            with ZipFile(io.BytesIO(outer.read(member))) as archive:
                yield from locality_archives(archive)
    else:
        yield outer


def coverage(path):
    """Count localities with mapped features and those with usable placed text."""
    counts = {}
    seen = {}
    with ZipFile(path) as outer:
        for archive in locality_archives(outer):
            localities = covered_localities(archive)
            if not localities:
                raise ValueError("No locality shapefiles in " + str(path))
            for code in localities:
                counts.setdefault(code, 0)
            for code, _, member in text_layers(archive, seen):
                if code not in localities:
                    raise ValueError("Text table without mapped locality: " + code)
                with shapefile.Reader(
                    dbf=io.BytesIO(archive.read(member)), encoding="latin1"
                ) as table:
                    field = text_field(table)
                    if field is not None:
                        counts[code] = sum(
                            bool(label_name(row[0]))
                            for row in table.iterRecords(fields=[field])
                        )
    return counts


def unpack(product, cache, out, docs, zone_cache):
    """Some municipal products wrap a separate ZIP for each urban locality."""
    import hashlib

    upc = product["key"]
    counts = {}
    seen = {}
    with ZipFile(cache / (upc + ".zip")) as outer:
        for archive in locality_archives(outer):
            dictionary = next(
                n
                for n in archive.namelist()
                if PureWindowsPath(n).name.lower() == "catalogol.pdf"
            )
            pdf = archive.read(dictionary)
            key = hashlib.sha256(pdf).hexdigest()
            if key not in zone_cache:
                zone_cache[key] = zones(pdf)
            for n in archive.namelist():
                if n.lower().endswith((".pdf", ".txt", ".lee")):
                    data = archive.read(n)
                    sha = hashlib.sha256(data).hexdigest()
                    dest = docs / (sha + "-" + PureWindowsPath(n).name)
                    if not dest.exists():
                        dest.write_bytes(data)
            # Paraíso also wraps a copy of six Nacajuca localities. Draw each
            # locality once from the product for its own municipality.
            group = extract(archive, zone_cache[key], out, product["clave_carta"], seen)
            for code, count in group.items():
                counts[code] = max(counts.get(code, 0), count)

    return counts


if __name__ == "__main__":
    import argparse
    from pathlib import Path

    parser = argparse.ArgumentParser(
        description="Count actual coverage and usable text in the urban SHP products"
    )
    parser.add_argument("catalog", type=Path)
    parser.add_argument("cache", type=Path)
    args = parser.parse_args()
    print(json.dumps(coverage_report(json.loads(args.catalog.read_text()), args.cache)))
