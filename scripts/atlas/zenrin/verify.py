"""Inspect a local Zenrin CD/UMD. Emit only structural metadata."""
import argparse
import csv
import ctypes
import functools
import gzip
import hashlib
import json
import os
import struct
from collections import Counter
from pathlib import Path

from cpk import members


def require(condition, message):
    if not condition:
        raise ValueError(message)


def both(data, offset, width):
    le = int.from_bytes(data[offset:offset + width], "little")
    be = int.from_bytes(data[offset + width:offset + 2 * width], "big")
    require(le == be, "ISO endian copies disagree")
    return le


def files(image):
    image.seek(16 * 2048)
    pvd = image.read(2048)
    require(pvd[:7] == b"\x01CD001\x01" and both(pvd, 128, 2) == 2048, "ISO PVD")
    volume_size = both(pvd, 80, 4) * 2048
    require(volume_size <= image.seek(0, os.SEEK_END), "truncated ISO volume")
    seen = set()

    def walk(directory, sector, size):
        require(sector * 2048 + size <= volume_size, "directory outside ISO volume")
        require(sector not in seen, "repeated directory")
        seen.add(sector)
        image.seek(sector * 2048)
        data = image.read(size)
        require(len(data) == size, "short directory")
        offset = 0
        while offset < size:
            length = data[offset]
            if not length:
                offset = (offset // 2048 + 1) * 2048
                continue
            record = data[offset:offset + length]
            require(len(record) == length and length >= 34 and 33 + record[32] <= length, "directory record")
            offset += length
            name = record[33:33 + record[32]]
            if name in (b"\x00", b"\x01"):
                continue
            path = directory + "/" + name.decode("ascii").removesuffix(";1")
            start, count = both(record, 2, 4), both(record, 10, 4)
            require(not record[25] & 128 and record[26:28] == bytes(2), "multi-extent or interleaved file")
            require(start * 2048 + count <= volume_size, "extent outside ISO volume")
            if record[25] & 2:
                yield from walk(path, start, count)
            else:
                yield path, start, count

    yield from walk("", both(pvd, 158, 4), both(pvd, 166, 4))


def sections(data, table, count, tagged):
    width = 12 if tagged else 8
    cursor = table + count * width
    require(cursor <= len(data), "section directory exceeds container")
    for row in range(table, cursor, width):
        offset, size = struct.unpack_from("<II", data, row + width - 8)
        if size == 0 and offset == 0xffffffff:
            continue
        require(offset == cursor and offset + size <= len(data), "non-contiguous section")
        yield data[offset:offset + size]
        cursor += size
    require(cursor == len(data), "unclaimed section bytes")


# Extents that fail the tile signature on the IA-verified East and West masters.
UNREADABLE = {
    "/Emz/Mapdat/TOWNMP/JPKGAA/AUDH.MAP": "66a29c6e7c3edb2df174f0a65c30231a9ef3eb82a99f27594257873416ce48ce",
    "/Emz/Mapdat/TOWNMP/KAGFPA/AUKO.MAP": "624e98da3fb19059d3c488537ae676c12a5d91627d1dd9c9228733f679acfc7f",
    "/Emz/Mapdat/TOWNMP/KAGFPA/AULN.MAP": "a9275e92553eb9def77f2d34928b5371c9ed5cb47da35ec0b8b2f518e5c755cb",
    "/Emz/Mapdat/TOWNMP/JNFFNC/AUMB.MAP": "49dd9ad981294d6682dc2913c707a0d02c854597a23446e9a735639ae08c1ec0",
    "/Emz/Mapdat/TOWNMP/JNFFNC/AUMC.MAP": "85ae3254c121cdf96a83fc70301e1508f1d84a44659b1ac0b4a1228fe9204644",
    "/Emz/Mapdat/TOWNMP/JNFFNC/AUMD.MAP": "478d309637295284245be59e91eb8154d73bdd0b18ab6ce7da8780413a097b2d",
    "/Emz/Mapdat/TOWNMP/JNFFNC/AUME.MAP": "4223979a474c0645bd35d7f248ae652f645d15705ec23d339cdee2230b528740",
}


def town_tile(data, counts):
    require(data[:4] == b"\xfa\x00\xff\xff", "TOWNMP signature")
    west, east, north, south = struct.unpack_from("<4I", data, 4)
    require(west < east and south < north, "unordered bounds")
    counts["tiles"] += 1
    for block in sections(data, 52, 16, False):
        counts["blocks"] += 1
        layers = struct.unpack_from("<H", block)[0]
        require(layers == 6, "unexpected layer count")
        for layer in sections(block, 2, layers, True):
            groups = struct.unpack_from("<I", layer)[0]
            for group in sections(layer, 4, groups, True):
                offset = 0
                while offset < len(group):
                    _, size = struct.unpack_from("<HH", group, offset)
                    offset += 4 + size
                    counts["records"] += 1
                require(offset == len(group), "record crosses group boundary")


def unpack_lzs(data):
    """4 KiB LZSS window, absolute 12-bit index, 4-bit length."""
    magic, size, packed, reserved = struct.unpack_from("<4sIII", data)
    require(magic == b"LZS\0" and packed + 16 == len(data) and reserved == 0, "LZS header")
    window = bytearray(4096)
    write = 4078
    offset = 16
    result = bytearray()
    while offset < len(data):
        flags = data[offset]
        offset += 1
        for bit in range(8):
            if offset == len(data):
                break
            if flags & (1 << bit):
                values = (data[offset],)
                offset += 1
            else:
                index, length = struct.unpack_from("<BB", data, offset)
                offset += 2
                index |= (length & 15) << 8
                # The window changes while reading an overlapping match.
                values = (window[(index + step) % 4096] for step in range(3 + (length >> 4)))
            for value in values:
                window[write] = value
                write = (write + 1) % 4096
                result.append(value)
            require(len(result) <= size, "LZS output overflow")
    require(len(result) == size, "LZS expanded length")
    return result


@functools.cache
def decoder(symbol):
    decode = getattr(ctypes.CDLL(os.environ["ZENRIN_LPZ"]), symbol)
    decode.argtypes = [ctypes.c_char_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t]
    decode.restype = ctypes.c_int
    return decode


def unpack_lpz(data):
    magic, size, packed, reserved = struct.unpack_from("<4sIII", data)
    require(magic == b"LPZ\0" and packed + 16 == len(data) and reserved == 0, "LPZ header")
    require(0 < size <= packed * 9, "LPZ expansion bound")
    output = ctypes.create_string_buffer(size)
    require(decoder("zenrin_lpz")(data[16:], packed, output, size) == 0, "LPZ bitstream length or padding")
    return output.raw


def unpack_layla(data, expanded):
    magic, size, packed = struct.unpack_from("<8sII", data)
    require(magic == b"CRILAYLA" and packed + 272 == len(data) and size + 256 == expanded,
            "CRILAYLA member header")
    output = ctypes.create_string_buffer(size)
    require(decoder("zenrin_layla")(data[16:16 + packed], packed, output, size) == 0, "CRILAYLA stream")
    return data[-256:] + output.raw


def stations(packed):
    data = unpack_lzs(packed) if packed[:4] == b"LZS\0" else unpack_lpz(packed)
    size, = struct.unpack_from("<I", data)
    require(size == len(data), "station dictionary size")
    tables = []
    cursor = 64
    for start, length, count in struct.iter_unpack("<III", data[4:64]):
        require(start == cursor and start + length <= size, "station dictionary directory")
        tables.append((data[start:start + length], count))
        cursor += length
    require(cursor == size, "station dictionary tail")
    (lines, line_count), (line_names, nlines), (points, npoints), (kana, nkana), (names, nnames) = tables
    require(line_count == nlines and len(lines) == 5 * nlines, "line records")
    require(npoints == nkana and len(points) == 19 * npoints, "station records")
    for pool, count in [(line_names, nlines), (kana, nkana), (names, nnames)]:
        require(pool.count(0) == count and pool.endswith(b"\0"), "name table count")
    for at in range(0, len(points), 19):
        name_offset, x, y = struct.unpack_from("<HII", points, at + 9)
        require(name_offset < len(names) and (not name_offset or names[name_offset - 1] == 0), "station name offset")
        name = names[name_offset:names.index(0, name_offset)].decode("cp932")
        lon, lat = x / 3600000, y / 3600000
        require(122 < lon < 155 and 20 < lat < 46, "station position outside Japan")
        yield name, lon, lat


def map_block(data, counts):
    # Chizu v1 display block, 16 subtiles, lengths in 16-bit words.
    require(len(data) >= 114, "short display block")
    payload, = struct.unpack_from("<H", data, 16)
    require(payload == 57 or (payload == 65535 and len(data) == 114), "display header")
    cursor = 114
    for _, words, _ in struct.iter_unpack("<HHH", data[18:114]):
        end = cursor + 2 * words
        require(end <= len(data), "subtile exceeds block")
        if words:
            require(end - cursor >= 4, "subtile header")
            features, = struct.unpack_from("<H", data, cursor)
            cursor += 4
            for _ in range(features):
                require(cursor + 4 <= end, "feature header exceeds subtile")
                length, = struct.unpack_from("<H", data, cursor + 2)
                cursor += 4 + 2 * (length & 1023)
            require(cursor == end, "feature lengths disagree with subtile")
            counts["display records"] += features
    require(cursor == len(data), "display block tail")


def word_checksum(data):
    words = memoryview(data)[:len(data) // 4 * 4]
    return sum(word for word, in struct.iter_unpack("<I", words)) & 0xffffffff


def installer_pair(system, installer):
    with system.open("rb") as source:
        _, start, size = next(row for row in files(source) if row[0].endswith("/header_checksum.inf"))
        source.seek(start * 2048)
        index = source.read(size)
    count, = struct.unpack_from("<I", index)
    require(len(index) == 4 + count * 16, "installer index length")
    expected = {name.decode("ascii"): checksum for name, checksum, _ in struct.iter_unpack("<8sII", index[4:])}
    require(len(expected) == count, "installer index duplicate")
    with installer.open("rb") as source:
        for name, start, size in list(files(source)):
            if "/USRDIR/mapdata_install/" not in name:
                continue
            source.seek(start * 2048)
            data = source.read(size)
            if data.startswith(b"LPZ\0"):
                data = unpack_lpz(data)
            blocks, = struct.unpack_from("<I", data)
            end = 4 + 16 * blocks
            require(end <= len(data) and expected.pop(Path(name).stem, None) == word_checksum(data[:end]),
                    f"installer index mismatch: {name}")
    require(not expected, "missing installer files")
    print(f"{count} installer directories match system-disc checksums")


def mesh(data, kind, counts, installed=False):
    if data.startswith(b"LPZ\0"):
        data = unpack_lpz(data)
        counts["LPZ files"] += 1
    width = 16 if installed else 8
    count, = struct.unpack_from("<I", data)
    cursor = 4 + width * count
    require(cursor <= len(data), "mesh directory length")
    keys = set()
    for row in range(4, cursor, width):
        key, size = struct.unpack_from("<II", data, row)
        require(key not in keys and size > 0 and cursor + size <= len(data), "mesh entry")
        keys.add(key)
        block = data[cursor:cursor + size]
        cursor += size
        if block.startswith(b"LPZ\0"):
            block = unpack_lpz(block)
            counts["LPZ blocks"] += 1
        if installed:
            checksum, = struct.unpack_from("<I", data, row + 8)
            require(word_checksum(block) == checksum,
                    "installer block checksum")
        if kind == "map":
            require(block[:4] in (b"\x63\x08\x0b\x00", b"\x63\x08\x0c\x00", b"\x63\x08\x0d\x00"), "display block signature")
            map_block(block, counts)
        counts[kind + " blocks"] += 1
    require(cursor == len(data), "mesh tail")
    counts[kind + " files"] += 1


def inspect(path, inventory):
    counts = Counter()
    size = path.stat().st_size
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
        catalogue = Path(__file__).resolve().parents[3] / "docs/superpowers/specs/atlas-cdrom-catalogue/zenrin"
        with (catalogue / "media.tsv").open() as manifest:
            known = {row["sha256"]: row for row in csv.DictReader(manifest, delimiter="\t")}
        require(digest in known, "image SHA-256 absent from the Zenrin media manifest")
        edition = known[digest]
        require(size == int(edition["bytes"]), "image byte length")
        rows = sorted(files(source))
        require(len(set(name for name, _, _ in rows)) == len(rows), "duplicate ISO file path")
        for name, start, length in rows:
            require(start * 2048 + length <= size, f"extent outside ISO: {name}")
            source.seek(start * 2048)
            try:
                if name.endswith(".MAP") and "/TOWNMP/" in name:
                    data = source.read(length)
                    if name in UNREADABLE:
                        require(hashlib.sha256(data).hexdigest() == UNREADABLE[name], "unexpected damaged extent")
                        counts["unreadable tiles"] += 1
                    else:
                        town_tile(data, counts)
                elif "/USRDIR/mapdata_install/" in name:
                    mesh(source.read(length), "map", counts, installed=True)
                elif "/share/MapData/" in name and name.endswith(".DAT"):
                    entries = members(source, start * 2048, length)
                    counts["CPK archives"] += 1
                    counts["CPK members"] += len(entries)
                    for offset, packed, expanded in entries:
                        if packed != expanded:
                            source.seek(start * 2048 + offset)
                            unpack_layla(source.read(packed), expanded)
                            counts["CPK compressed"] += 1
                elif ("/USRDIR/mapdata/" in name and name.endswith(".dat")) or name.endswith(".net"):
                    mesh(source.read(length), "map" if "/mapdata/" in name else "network", counts)
                elif name.endswith("/eki_kensaku.dap"):
                    counts["stations"] += sum(1 for _ in stations(source.read(length)))
            except (ValueError, struct.error) as error:
                raise ValueError(f"{name}: {error}") from error
        require(len(rows) == int(edition["files"]) and counts == json.loads(edition["checks"]),
                "qualified file or structural counts changed")
        listing = "path\tlba\tbytes\n" + "".join(f"{name}\t{start}\t{length}\n" for name, start, length in rows)
        with gzip.open(catalogue / edition["inventory"], "rt", encoding="utf-8") as reference:
            require(listing == reference.read(), "ISO inventory differs from catalogue")
        if inventory:
            inventory.write_text(listing, encoding="utf-8")
    print(path.name, digest, size, len(rows), dict(counts), sep="\t")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("--inventory", type=Path, help="write ISO path, sector, size TSV")
    parser.add_argument("--installer", type=Path, help="also cross-check the Chizu 3 install disc against the system disc")
    args = parser.parse_args()
    inspect(args.image, args.inventory)
    if args.installer:
        installer_pair(args.image, args.installer)
