"""Decode pinned national RNF centreline editions; match CSD sides on oriented geometry."""

import hashlib
import json
import math
import struct
import sys
import zipfile
from collections import Counter
from pathlib import Path

from metadata import write_metadata

PINS = {
    "grnf000r01a_e": "ef07b6c8ec64356da0ffdce8d1d4735cbf29752d9af139d5880e9ce298f1c1ee",
    "grnf000r05a_e": "ea15391ec57e013c229c93a8b9c0625a12b028762a32b7630915c9fb28fab5b0",
    "grnf000r06a_e": "c112d701cb30dc05c31e4fdf536da70cd81238ff3e1378155233edebee7028ae",
    "grnf000r07a_e": "e32163b66fe1a3c35549d26d938d6fef509290e75a5caf4746f47165da1a22f0",
    "grgf000r06a_e": "54e65bbf79f454b05496f5e1c6deb7b42642c288640783394c04d19a8b91f01e",
}
year, roads, geography, output = sys.argv[1:]
work = Path(output)
sources = work / "sources"
sources.mkdir(parents=True)
write_metadata(sources, year)
places = {}
stats = Counter()


def arcs(path, stem):
    with open(path, "rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    if digest != PINS[stem]:
        raise ValueError(f"{path}: expected the pinned {stem} archive")
    with zipfile.ZipFile(path) as z:
        if "GCS_North_American_1983" not in z.read(stem + ".prj").decode():
            raise ValueError("Expected geographic NAD83")
        with z.open(stem + ".shp") as shp, z.open(stem + ".dbf") as db:
            header = db.read(32)
            count, length, width = struct.unpack_from("<IHH", header, 4)
            desc = db.read(length - 32)
            schema = struct.Struct(
                "1x" + "".join(f"{desc[i + 16]}s" for i in range(0, len(desc) - 1, 32))
            )
            names = [
                desc[i : i + 11].rstrip(b"\0").decode()
                for i in range(0, len(desc) - 1, 32)
            ]
            assert (
                schema.size == width and len(z.read(stem + ".shx")) == 100 + 8 * count
            )
            shp.read(100)
            for i in range(count):
                seq, words = struct.unpack(">ii", shp.read(8))
                line = shp.read(2 * words)
                parts, vertices, first = struct.unpack_from("<iii", line, 36)
                if (
                    seq != i + 1
                    or line[:4] != b"\x03\0\0\0"
                    or parts != 1
                    or first != 0
                    or len(line) != 48 + 16 * vertices
                ):
                    raise ValueError(f"{stem}: unexpected arc {seq}")
                row = db.read(width)
                if row[:1] != b" ":
                    raise ValueError("Deleted road")
                yield line[48:], dict(zip(names, schema.unpack(row)))
            assert not shp.read(1) and db.read() in (b"", b"\x1a")
        for member in z.namelist():
            if member.endswith(".pdf"):
                (sources / Path(member).name).write_bytes(z.read(member))


def arcs_e00(path, stem):
    """Stream uncompressed double-precision ArcInfo .e00 (2001 RNF) road arcs."""
    with open(path, "rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    if digest != PINS[stem]:
        raise ValueError(f"{path}: expected the pinned {stem} archive")
    e00_tmp = work / f"{stem}.e00"
    with zipfile.ZipFile(path) as z:
        e00_members = [m for m in z.namelist() if m.lower().endswith(".e00")]
        if len(e00_members) != 1:
            raise ValueError(f"{path}: expected one .e00 member, got {e00_members}")
        with z.open(e00_members[0]) as inp, open(e00_tmp, "wb") as out:
            while chunk := inp.read(16 * 1024 * 1024):
                out.write(chunk)
        for member in z.namelist():
            if member.endswith(".pdf"):
                (sources / Path(member).name).write_bytes(z.read(member))
    try:
        # Locate PRJ and AAT in the extracted .e00 file.
        sz = e00_tmp.stat().st_size
        with open(e00_tmp, "rb") as f:
            search_start = max(0, sz - 750_000_000)
            f.seek(search_start)
            tail = f.read()
            prj_idx = tail.find(b"\nPRJ ")
            if prj_idx == -1:
                raise ValueError(f"{stem}: missing PRJ section")
            prj_block = tail[prj_idx : prj_idx + 400].decode("latin1")
            if "GEOGRAPHIC" not in prj_block or "NAD83" not in prj_block:
                raise ValueError("Expected geographic NAD83")
            aat_idx = tail.find(b".AAT ")
            if aat_idx == -1:
                raise ValueError(f"{stem}: missing .AAT table")
            aat_line_start = tail.rfind(b"\n", 0, aat_idx) + 1
            aat_off = search_start + aat_line_start
        with open(e00_tmp, "rb") as f_arc, open(e00_tmp, "rb") as f_aat:
            hdr = f_arc.readline().decode("latin1")
            if not hdr.startswith("EXP  0"):
                raise ValueError(f"{stem}: expected uncompressed EXP  0 .e00")
            sec = f_arc.readline().decode("latin1")
            if not sec.startswith("ARC  3"):
                raise ValueError(f"{stem}: expected double-precision ARC  3 section")
            f_aat.seek(aat_off)
            aat_hdr = f_aat.readline().decode("latin1")
            nfields = int(aat_hdr[34:38])
            nrows = int(aat_hdr[46:57])
            cols = {}
            off = 0
            for _ in range(nfields):
                line = f_aat.readline().decode("latin1")
                cname = line[:16].strip()
                width = int(line[16:19])
                ftype = int(line[34:37])
                aw = 11 if ftype == 50 else 24 if ftype == 60 else width
                cols[cname] = (off, off + aw)
                off += aw
            nlines = (off + 79) // 80
            c_grp = cols["ARC_GROUP"]
            c_nm = cols["NAME"]
            c_tp = cols["TYPE"]
            c_dr = cols["DIRECTION"]
            c_afl = cols["ADDR_FM_LEFT"]
            c_atl = cols["ADDR_TO_LEFT"]
            c_afr = cols["ADDR_FM_RGHT"]
            c_atr = cols["ADDR_TO_RGHT"]
            c_rk1 = cols["RANK1"]
            c_rk2 = cols["RANK2"]
            c_rk3 = cols["RANK3"]
            c_cls = cols["CLASS"]
            for idx in range(nrows):
                aline = f_arc.readline()
                cov_id = int(aline[0:10])
                if cov_id != idx + 1:
                    raise ValueError(f"{stem}: ARC {cov_id} out of sequence at {idx + 1}")
                npts = int(aline[60:70])
                rec = "".join(
                    f_aat.readline().decode("latin1").rstrip("\r\n").ljust(80)
                    for _ in range(nlines)
                )
                grp = rec[c_grp[0] : c_grp[1]].strip()
                if grp not in ("AD", "NA"):
                    for _ in range(npts):
                        f_arc.readline()
                    continue
                coords = []
                for _ in range(npts):
                    pl = f_arc.readline()
                    coords.append(float(pl[0:21]))
                    coords.append(float(pl[21:42]))
                geom = struct.pack(f"<{len(coords)}d", *coords)
                clean = lambda span: (
                    b""
                    if (v := rec[span[0] : span[1]].strip()) in ("", "_")
                    else v.encode("cp1252", "replace")
                )
                row = {
                    "NAME": clean(c_nm),
                    "TYPE": clean(c_tp),
                    "DIRECTION": clean(c_dr),
                    "ADDR_FM_LE": clean(c_afl),
                    "ADDR_TO_LE": clean(c_atl),
                    "ADDR_FM_RG": clean(c_afr),
                    "ADDR_TO_RG": clean(c_atr),
                    "CLASS": clean(c_cls),
                    "RANK1": rec[c_rk1[0] : c_rk1[1]].strip().encode("ascii"),
                    "RANK2": rec[c_rk2[0] : c_rk2[1]].strip().encode("ascii"),
                    "RANK3": rec[c_rk3[0] : c_rk3[1]].strip().encode("ascii"),
                }
                yield geom, row
    finally:
        e00_tmp.unlink(missing_ok=True)


def key(line):
    # Same vertex sequence, in the same direction, at Atlas storage precision.
    xy = [round(x * 1e6) for (x,) in struct.iter_unpack("<d", line)]
    return hashlib.blake2b(struct.pack(f"<{len(xy)}i", *xy), digest_size=16).digest()


def rev_key(line):
    xy = [round(x * 1e6) for (x,) in struct.iter_unpack("<d", line)]
    rxy = [v for i in range(len(xy) - 2, -1, -2) for v in (xy[i], xy[i + 1])]
    return hashlib.blake2b(struct.pack(f"<{len(rxy)}i", *rxy), digest_size=16).digest()


def field(row, name):
    return row[name].strip().decode("cp1252")


attrs = {}
for geometry, row in arcs(geography, "grgf000r06a_e"):
    ids = []
    for side in ("LE", "RG"):
        code = field(row, "CSDUID_" + side)
        ids.append(int(code) if code else 0)
        if code:
            places[code] = field(row, "CSDNAME_" + side)
    shape = key(geometry)
    value = (*ids, field(row, "RANK"))
    attrs[shape] = value if attrs.get(shape, value) == value else None
    if year == "2001":
        rshape = rev_key(geometry)
        rvalue = (ids[1], ids[0], value[2])
        if rshape not in attrs:
            attrs[rshape] = rvalue

centres = {}
localities = {}
batch = []
batches = 0


def flush():
    global batches
    (work / f"roads-{batches}.json").write_text(
        json.dumps(batch, separators=(",", ":"))
    )
    batches += 1
    batch.clear()


stem = "grnf000r" + year[-2:] + "a_e"
road_iter = arcs_e00(roads, stem) if year == "2001" else arcs(roads, stem)
for geometry, row in road_iter:
    pts = list(struct.iter_unpack("<dd", geometry))
    matched = attrs.get(key(geometry))
    left, right, rank = matched or (0, 0, "")
    stats["arcs"] += 1
    stats["localityJoin"] += bool(matched)
    town = str(left or right or "")
    district = "CA" + town[:2]
    name = (
        " ".join(v for v in (field(row, k) for k in ("NAME", "TYPE", "DIRECTION")) if v)
        if row["NAME"].strip()
        else ""
    )
    ranges = []
    for suffix, side, code in [("LE", "L", left), ("RG", "R", right)]:
        ends = [field(row, f"ADDR_{end}_{suffix}") for end in ("FM", "TO")]
        if name and all(v.isdecimal() and int(v) > 0 for v in ends):
            ranges.append(
                dict(
                    side=side,
                    place=str(code) if code else "",
                    **{"from": int(ends[0]), "to": int(ends[1])},
                )
            )
            stats["ranges" + side] += 1
        if code:
            centre = centres.setdefault((district, str(code)), [0.0, 0.0, 0])
            centre[0] += pts[0][0]
            centre[1] += pts[0][1]
            centre[2] += 1
    roadclass = row.get("CLASS", b"").strip()
    rk1 = row.get("RANK1", b"") == b"1"
    rk2 = row.get("RANK2", b"") == b"1"
    rk3 = row.get("RANK3", b"") == b"1"
    draw = (
        "P"
        if (rk1 or rk2 or rank in ("1", "2") or roadclass == b"HI")
        else "S"
        if (rk3 or rank == "3")
        else "L"
    )
    record = dict(
        points=pts,
        names=[name] if name else [],
        ranges=ranges,
        district=district,
        draw=draw,
        routingClass={"P": "A1", "S": "A2", "L": "A4"}[draw],
    )
    if town:
        record["town"] = places[town]
    stats["named"] += bool(name)
    batch.append(record)
    if len(batch) == 5000:
        flush()
if batch:
    flush()
# Select a surveyed endpoint close to each subdivision's mean road endpoint.
for i in range(batches):
    for r in json.loads((work / f"roads-{i}.json").read_bytes()):
        lon, lat = r["points"][0]
        for side in r["ranges"]:
            code = side["place"]
            if not code:
                continue
            k = (r["district"], code)
            x, y, n = centres[k]
            dist = ((lon - x / n) * math.cos(math.radians(y / n))) ** 2 + (
                lat - y / n
            ) ** 2
            if k not in localities or dist < localities[k][0]:
                localities[k] = (
                    dist,
                    dict(
                        kind="place",
                        state=k[0],
                        county="",
                        code=code,
                        name=places[code],
                        lon=lon,
                        lat=lat,
                    ),
                )
(work / "places.json").write_text(json.dumps([v for _, v in localities.values()]))
(sources / "coverage.json").write_text(json.dumps(stats, indent=2))
(work / "count").write_text(str(batches))
print(year, stats, flush=True)
