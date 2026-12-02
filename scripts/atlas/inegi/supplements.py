"""Prepare 2004 state transport and 2005 census annotation overlays for the national editions."""

import argparse
import gzip
import json
import os
import shutil
import subprocess
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory

from products import verify_archive
from state import extract as state_features
from urban import coverage, unpack


def tiles(source, path, layer, low, high):
    with TemporaryDirectory() as scratch:
        pending = Path(scratch) / (layer + ".pmtiles")
        subprocess.run(
            [
                "tippecanoe",
                "-f",
                "-q",
                "-Z" + str(low),
                "-z" + str(high),
                "--drop-rate=1",
                "--no-feature-limit",
                "--no-tile-size-limit",
                "-l",
                layer,
                "-o",
                str(pending),
                str(source),
            ],
            check=True,
            env={**os.environ, "TIPPECANOE_MAX_THREADS": "2"},
        )
        with NamedTemporaryFile(dir=path.parent, delete=False) as out:
            staging = Path(out.name)
            try:
                with pending.open("rb") as source_file:
                    shutil.copyfileobj(source_file, out)
                out.close()
                staging.replace(path)
            finally:
                staging.unlink(missing_ok=True)


def prepare_states(catalog, cache):
    work = cache.parent / "state-2004"
    (work / "sources").mkdir(parents=True, exist_ok=True)
    members = []
    for row in catalog:
        if row["escala"] != "1:250 000" or row["edicion"] != 2004:
            continue
        upc = row["key"]
        places = work / (upc + "-places.json")
        if not places.exists():
            _, records = state_features(row, cache, work)
            tmp = places.with_suffix(".part")
            tmp.write_text(json.dumps(records, ensure_ascii=False))
            tmp.replace(places)
        members.append(upc)
    if len(members) != 32:
        raise ValueError("Expected all 32 state releases")
    pm = work / "rail.pmtiles"
    if not pm.exists():
        joined = work / "rail.geojsonl"
        with joined.open("wb") as out:
            for upc in members:
                with (work / (upc + "-rail.geojsonl")).open("rb") as source:
                    shutil.copyfileobj(source, out)
        tiles(joined, pm, "rail", 5, 11)
    return work, members


def prepare_text(catalog, cache):
    work = cache.parent / "urban-2005"
    docs = work / "sources"
    docs.mkdir(parents=True, exist_ok=True)
    by_zone = {}
    records = []
    localities = {}
    for row in catalog:
        if row["edicion"] != 2005 or not any(
            f["extension"] == "SHP" for f in row["formatos"]
        ):
            continue
        upc = row["key"]
        receipt = work / (upc + ".json")
        text = work / (upc + ".geojsonl.gz")
        archive = cache / (upc + ".zip")
        digest = verify_archive(archive, upc)
        rec = json.loads(receipt.read_text()) if receipt.exists() else {}
        if rec and rec["sha256"] != digest:
            raise ValueError("Census source differs from its prepared text: " + upc)
        if not rec or not text.is_file():
            with NamedTemporaryFile(dir=work, delete=False) as pending:
                part = Path(pending.name)
            try:
                with gzip.open(part, "wt", encoding="utf8", compresslevel=1) as out:
                    counts = unpack(row, cache, out, docs, by_zone)
                part.replace(text)
            finally:
                part.unlink(missing_ok=True)
        elif rec.get("countsCoveredLocalities"):
            counts = rec["counts"]
        else:
            counts = coverage(archive)
        if not rec.get("countsCoveredLocalities"):
            rec = {
                "product": row,
                "sha256": digest,
                "counts": counts,
                "countsCoveredLocalities": True,
            }
            tmp = receipt.with_suffix(".tmp")
            tmp.write_text(json.dumps(rec, ensure_ascii=False))
            tmp.replace(receipt)
        if counts.keys() & localities.keys():
            raise ValueError("Locality repeated across census products: " + upc)
        localities.update(counts)
        records.append(rec)
    if not records:
        raise ValueError("Empty urban product inventory")
    (docs / "urban-products.json.gz").write_bytes(
        gzip.compress(json.dumps(records, ensure_ascii=False).encode(), mtime=0)
    )
    (docs / "coverage.json").write_text(
        json.dumps(
            {
                "products": len(records),
                "coveredLocalities": len(localities),
                "labelBearingLocalities": sum(n > 0 for n in localities.values()),
                "nonemptyLabels": sum(localities.values()),
            }
        )
    )
    pm = work / "annotations.pmtiles"
    if not pm.exists():
        joined = work / "annotations.geojsonl"
        with joined.open("wb") as out:
            for rec in records:
                with gzip.open(
                    work / (rec["product"]["key"] + ".geojsonl.gz"), "rb"
                ) as source:
                    shutil.copyfileobj(source, out)
        tiles(joined, pm, "annotations", 13, 14)
    return work


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("layer", choices=("states", "urban"))
    parser.add_argument("catalog", type=Path)
    parser.add_argument("cache", type=Path)
    args = parser.parse_args()
    prepare = prepare_states if args.layer == "states" else prepare_text
    prepare(json.loads(args.catalog.read_text()), args.cache)
