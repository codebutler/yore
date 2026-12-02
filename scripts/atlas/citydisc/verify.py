"""Check the CityDisc Nederland SR2 search blocks and optionally compare NWB roads."""

import argparse
from collections import Counter, defaultdict
from math import hypot
from pathlib import Path
from struct import Struct, unpack_from


HEADER = Struct("<50sIHI")
ENTRY = Struct("<II4H")


def require(condition, context):
    if not condition:
        raise ValueError(context)


def read_blocks(directory):
    raw = (directory / "INFDB.BLK").read_bytes()
    engine = (directory / "CITYNL.EXE").read_bytes()
    alphabet = engine[0xD6240:0xD6340]
    count, = unpack_from("<H", raw)
    require(count == 355 and alphabet[:5] == b"\0\n\xff\r ", "wrong edition")
    headers = list(HEADER.iter_unpack(raw[2:2 + count * HEADER.size]))
    blocks = {}
    for i, (label, start, entries, words) in enumerate(headers):
        name = label.split(b"\0")[0].decode("cp1252")
        end = headers[i + 1][1] if i + 1 < count else len(raw)
        table = start + words * 4
        require(start >= 2 + count * HEADER.size and table + entries * ENTRY.size == end,
                f"{name}: string and entry counts disagree with block extent")
        cursor = start
        result = []
        for offset, kind, x, y, u, v in ENTRY.iter_unpack(raw[table:end]):
            require(offset == cursor - start, f"{name}: incorrect string offset")
            stop = raw.index(0, cursor, table)
            text = raw[cursor:stop].translate(alphabet)
            require(b"\xff" not in text, f"{name}: unmapped character")
            if i >= 7:
                require(kind == (601 if text.endswith(b"*") else 600), f"{name}: street type")
            result.append((text.decode("latin1"), kind, (x, y, u, v)))
            cursor = stop + 1
        require(1 <= table - cursor <= 4 and raw[cursor:table] == b"\xcd" * (table - cursor),
                f"{name}: unexpected string pool padding")
        require(name not in blocks, f"duplicate block {name}")
        blocks[name] = result
    towns = [text for text, _, _ in blocks["300steden"]]
    require(towns == list(blocks)[7:], "town lookup differs from street directories")
    return blocks, towns


def compare(roads, path):
    import shapefile  # pyshp, only needed for the NWB comparison

    index = {(town, street): xy for town, street, xy in roads}
    require(len(index) == len(roads), "duplicate unstarred street in town")
    reference = (path / "Definitie.txt").read_text(encoding="latin1").splitlines()
    require(any(line.split(":")[-1].strip() == "01-01-1997" for line in reference
                if line.strip().startswith("Peildatum")), "expected NWB reference date 01-01-1997")
    require('"RD_New"' in (path / "Wegvakken.prj").read_text(), "expected NWB RD New coordinates")
    boxes = {}
    with shapefile.Reader(shp=str(path / "Wegvakken.shp"), dbf=str(path / "Wegvakken.dbf"),
                          encoding="latin1") as source:
        records = source.iterRecords(fields=["STT_NAAM", "WPSNAAM"])
        for record, shape in zip(records, source.iterShapes(), strict=True):
            key = record.WPSNAAM.lower(), record.STT_NAAM.lower()
            if key not in index:
                continue
            x, y, u, v = shape.bbox
            if key in boxes:
                a, b, c, d = boxes[key]
                x, y, u, v = min(a, x), min(b, y), max(c, u), max(d, v)
            boxes[key] = x, y, u, v
    errors = defaultdict(list)
    for key, (a, b, c, d) in boxes.items():
        if max(c - a, d - b) >= 400:
            continue
        x, y, u, v = index[key]
        east = 10000 + 16 * (x + u) / 2
        north = 620000 - 16 * (y + v) / 2
        errors[key[0]].append(hypot(east - (a + c) / 2, north - (b + d) / 2))
    require(len(errors) >= 2, "insufficient NWB town matches for holdout")
    held = sorted(errors)[1::2]
    residuals = sorted(error for town in held for error in errors[town])
    n = len(residuals)
    print(f"NWB: {len(boxes)} exact pairs in {len({town for town, _ in boxes})} towns")
    print(f"Held-out towns: {len(held)}, compact streets: {n}, "
          f"midpoint distance median {residuals[n//2]:.1f} m, p90 {residuals[9*n//10]:.1f} m")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="extracted ISO root (uppercase filenames)")
    parser.add_argument("--nwb", type=Path, help="1997 Wegvakken directory, EPSG:28992")
    args = parser.parse_args()
    blocks, towns = read_blocks(args.directory)
    kinds = Counter()
    roads = []
    for town in towns:
        for street, kind, xy in blocks[town]:
            kinds[kind] += 1
            if kind == 600:
                roads.append((town, street, xy))
    print(f"{len(blocks)} blocks, {sum(map(len, blocks.values()))} records, "
          f"{len(towns)} towns, {kinds[600]} mapped names, {kinds[601]} starred")
    require((len(roads), kinds[601]) == (113756, 17637), "unexpected SR2 street totals")
    if args.nwb:
        compare(roads, args.nwb)
