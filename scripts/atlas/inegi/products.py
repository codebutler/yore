"""List INEGI vector products, then fetch the eligible sheet editions into a reusable cache."""

import argparse
import hashlib
import json
import re
import shutil
from contextlib import closing
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import Request, urlopen
from zipfile import BadZipFile, ZipFile

HOST = "https://www.inegi.org.mx"
API = HOST + "/app/api/productos/interna_v2/componente/mapas/lista/resultados/"


def list_products(query, edition):
    seen = {}
    page = 0
    while True:
        params = dict(busc=query, tipoB=1, pag=page, tam=100)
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
    expected = pins.get(upc + ".zip")
    if expected and digest != expected:
        raise ValueError("Source hash differs from the qualified archive: " + upc)
    return digest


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
                    verify_archive(path, upc)
                    return path
        except BadZipFile:
            pass
    with NamedTemporaryFile(dir=cache, delete=False) as temp:
        pending = Path(temp.name)
    try:
        with (
            closing(urlopen(HOST + url, timeout=120)) as response,
            pending.open("wb") as out,
        ):
            shutil.copyfileobj(response, out)
        with ZipFile(pending) as archive:
            if archive.testzip():
                raise ValueError("Corrupt INEGI product " + upc)
        verify_archive(pending, upc)
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)
    return path


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest="action", required=True)
    listing = sub.add_parser("list")
    listing.add_argument(
        "--query", default="Conjunto de datos vectoriales de información topográfica"
    )
    listing.add_argument("--edition", type=int)
    listing.add_argument("output", type=Path)
    build = sub.add_parser("select")
    build.add_argument("catalog", type=Path)
    build.add_argument("year", type=int, choices=range(1995, 2008))
    build.add_argument("--sheet", action="append")
    build.add_argument("--fetch", type=Path, metavar="CACHE")
    args = cli.parse_args()
    if args.action == "list":
        rows = list_products(args.query, args.edition)
        args.output.write_text(json.dumps(rows, ensure_ascii=False))
    else:
        catalog = json.loads(args.catalog.read_text())
        rows = select(catalog, args.year, args.sheet)
        if args.fetch:
            inputs = list(rows)
            if args.year >= 2004 and any("Jalisco" in r["entidad"] for r in rows):
                inputs.append(next(r for r in catalog if r["key"] == "702825756918"))
            for row in inputs:
                fetch(row, args.fetch)
        print(json.dumps(rows, ensure_ascii=False))
