"""List INEGI vector products, then fetch the eligible sheet editions into a reusable cache."""

import argparse
import hashlib
import json
import re
import shutil
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from functools import partial
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import quote
from urllib.request import Request, urlopen
from zipfile import BadZipFile, ZipFile

BOUNDARY_PRODUCTS = {
    1995: "702825292836",
    2000: "702825292843",
    2005: "702825292850",
    2007: "702825292867",
}

HOST = "https://www.inegi.org.mx"
API = HOST + "/app/api/productos/interna_v2/componente/mapas/lista/resultados/"


def list_products(query, edition):
    seen = {}
    page = 0
    while True:
        params = {"busc": query, "tipoB": 1, "pag": page, "tam": 100}
        if edition:
            params["edic"] = edition
        req = Request(
            API,
            data=json.dumps(params).encode(),
            headers={"Content-Type": "application/json"},
        )
        with urlopen(req, timeout=90) as response:
            result = json.load(response)
        if not result.get("success"):
            raise ValueError(result.get("message", "INEGI search failed"))
        rows = result["list"]["mapas"]
        before = len(seen)
        for row in rows:
            seen[row["key"]] = row
        if len(rows) < params["tam"]:
            return list(seen.values())
        if len(seen) == before:
            raise ValueError("INEGI pagination repeated a full page")
        page += 1


def select(rows, year, sheets):
    latest = {}
    for row in sorted(rows, key=lambda r: r["key"]):
        key = row["clave_carta"].upper()
        if sheets and key not in sheets:
            continue
        if (
            row["serie"] != "II"
            or row["escala"] != "1:50 000"
            or "datos vectoriales de información topográfica"
            not in row["titulo"].lower()
            or not any(f["extension"] == "SHP" for f in row["formatos"])
        ):
            continue
        edition = int(row["edicion"])
        if edition <= year and (
            key not in latest or edition > int(latest[key]["edicion"])
        ):
            latest[key] = row
    return [latest[key] for key in sorted(latest)]


def compare_frames(rows, year):
    vector = select(rows, year, [])
    printed = [
        r
        for r in rows
        if r["serie"] == "II"
        and r["escala"] == "1:50 000"
        and 0 < int(r["edicion"] or 9999) <= year
        and r["titulo"].lower().startswith("carta topográfica")
        and not any(f["extension"] == "SHP" for f in r["formatos"])
    ]

    def frames(products):
        return {
            key.strip().upper() for r in products for key in r["clave_carta"].split(",")
        }

    printed_frames, vector_frames = frames(printed), frames(vector)
    return {
        "year": year,
        "selectedVectorKeys": len(vector),
        "vectorFrames": len(vector_frames),
        "printProducts": len(printed),
        "printFrames": len(printed_frames),
        "framesWithoutEligibleVectors": sorted(printed_frames - vector_frames),
    }


def verify_archive(path, upc):
    pins = dict(
        line.split()[::-1]
        for line in Path(__file__)
        .with_name("guadalajara.sha256")
        .read_text()
        .splitlines()
    )
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    receipt = path.parent / (upc + ".sha256")
    expected = pins.get(upc + ".zip")
    if receipt.exists():
        recorded = receipt.read_text().strip()
        if not re.fullmatch(r"[a-f0-9]{64}", recorded) or (
            expected and recorded != expected
        ):
            raise ValueError("Invalid source checksum receipt: " + upc)
        expected = recorded
    if expected and digest != expected:
        raise ValueError("Source hash differs from the qualified archive: " + upc)
    return digest


def record_hash(path, upc):
    digest = verify_archive(path, upc)
    receipt = path.parent / (upc + ".sha256")
    if not receipt.exists():
        with NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as temp:
            temp.write(digest + "\n")
        Path(temp.name).replace(receipt)


def fetch(row, cache):
    upc = row["key"]
    if not re.fullmatch(r"[0-9]{12}", upc):
        raise ValueError("Invalid UPC")
    path = cache / (upc + ".zip")
    fmt = next(f for f in row["formatos"] if f["extension"] == "SHP")
    url = fmt["url"]["valor"].replace("\\", "/")
    if not url.startswith("/contenidos/productos/"):
        raise ValueError("Unexpected INEGI product path: " + url)
    cache.mkdir(parents=True, exist_ok=True)
    if path.exists():
        try:
            with ZipFile(path) as archive:
                if archive.testzip() is None:
                    record_hash(path, upc)
                    return path
        except BadZipFile:
            pass
    with NamedTemporaryFile(dir=cache, delete=False) as temp:
        pending = Path(temp.name)
    try:
        with (
            closing(urlopen(HOST + quote(url, safe="/%"), timeout=120)) as response,
            pending.open("wb") as out,
        ):
            shutil.copyfileobj(response, out)
        with ZipFile(pending) as archive:
            if archive.testzip():
                raise ValueError("Corrupt INEGI product " + upc)
        record_hash(pending, upc)
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)
    return path


def national_supplements(year, catalog, root, urban_labels=False):
    vintage = max(v for v in BOUNDARY_PRODUCTS if v <= year)
    boundary = next(
        r
        for r in list_products("Marco Geoestadístico", vintage)
        if r["key"] == BOUNDARY_PRODUCTS[vintage]
    )
    yield boundary
    if year >= 2004:
        states = [
            r
            for r in catalog
            if r["edicion"] == 2004
            and r["escala"] == "1:250 000"
            and "datos vectoriales de información topográfica" in r["titulo"].lower()
            and any(f["extension"] == "SHP" for f in r["formatos"])
        ]
        if len(states) != 32:
            raise ValueError("Expected 32 state topographic products")
        yield from states
    if urban_labels and year >= 2005:
        urban = root / "urban-2005.json"
        if not urban.exists():
            rows = list_products("Cartografía Geoestadística Urbana 2005", 2005)
            if not rows:
                raise ValueError("Empty urban inventory")
            with NamedTemporaryFile(dir=root, mode="w", delete=False) as temp:
                json.dump(rows, temp, ensure_ascii=False)
            Path(temp.name).replace(urban)
        yield from (
            r
            for r in json.loads(urban.read_text())
            if r["edicion"] == 2005
            and any(f["extension"] == "SHP" for f in r["formatos"])
        )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest="action", required=True)
    listing = sub.add_parser("list")
    listing.add_argument(
        "--query", default="Conjunto de datos vectoriales de información topográfica"
    )
    listing.add_argument("--edition", type=int)
    listing.add_argument("output", type=Path)
    compare = sub.add_parser(
        "compare-frames",
        help="Compare the serie II print and eligible vector frame IDs",
    )
    compare.add_argument("catalog", type=Path)
    compare.add_argument("year", type=int)
    build = sub.add_parser("select")
    build.add_argument("catalog", type=Path)
    build.add_argument("year", type=int, choices=range(1995, 2008))
    build.add_argument("--sheet", action="append")
    build.add_argument(
        "--urban-labels",
        action="store_true",
        help="Fetch the optional census text for local study",
    )
    build.add_argument("--fetch", type=Path, metavar="CACHE")
    build.add_argument("--jobs", type=int, choices=range(1, 9), default=3)
    args = cli.parse_args()
    if args.action == "list":
        rows = list_products(args.query, args.edition)
        args.output.write_text(json.dumps(rows, ensure_ascii=False))
    elif args.action == "compare-frames":
        print(
            json.dumps(
                compare_frames(json.loads(args.catalog.read_text()), args.year),
                indent=2,
            )
        )
    else:
        if args.urban_labels and (args.sheet or args.year < 2005):
            cli.error("--urban-labels requires a national selection from 2005 onward")
        catalog = json.loads(args.catalog.read_text())
        rows = select(catalog, args.year, args.sheet)
        if args.fetch:
            args.fetch.mkdir(parents=True, exist_ok=True)
            inputs = list(rows)
            if not args.sheet:
                inputs.extend(
                    national_supplements(
                        args.year, catalog, args.fetch.parent, args.urban_labels
                    )
                )
            elif args.year >= 2004 and any("Jalisco" in r["entidad"] for r in rows):
                inputs.append(next(r for r in catalog if r["key"] == "702825756918"))
            with ThreadPoolExecutor(max_workers=args.jobs) as pool:
                for _ in pool.map(partial(fetch, cache=args.fetch), inputs):
                    pass
        print(json.dumps(rows, ensure_ascii=False))
