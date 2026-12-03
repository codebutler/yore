"""Read the CRI @UTF tables in Navi's CPK map archives."""
import struct


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def table(data):
    check(data[:4] == b"@UTF", "CPK @UTF signature")
    length, row_base, strings, blobs, _, columns, stride, rows = struct.unpack_from(">5IHHI", data, 4)
    row_base, strings, blobs = row_base + 8, strings + 8, blobs + 8
    check(length + 8 == len(data) and 32 <= row_base <= strings <= blobs <= len(data), "UTF bounds")
    check(row_base + stride * rows <= strings, "UTF row table")

    def string(offset):
        start = strings + offset
        check(strings <= start < blobs, "UTF string offset")
        return data[start:data.index(b"\0", start, blobs)].decode("utf-8")

    def value(at, kind):
        formats = ["B", "b", "H", "h", "I", "i", "Q", "q", "f", "d", "I", "II"]
        fmt = ">" + formats[kind]
        values = struct.unpack_from(fmt, data, at)
        if kind == 10:
            result = string(values[0])
        elif kind == 11:
            start, size = values
            check(blobs + start + size <= len(data), "UTF blob size")
            result = data[blobs + start:blobs + start + size]
        else:
            result = values[0]
        return result, at + struct.calcsize(fmt)

    schema = []
    at = 32
    for _ in range(columns):
        flag, name = struct.unpack_from(">BI", data, at)
        at += 5
        mode, kind = flag >> 4, flag & 15
        check(mode in (1, 3, 5) and kind <= 11, "UTF column type")
        constant = 0
        if mode == 3:
            constant, at = value(at, kind)
        schema.append((string(name), kind, mode, constant))
    check(at == row_base, "UTF column table length")
    for i in range(rows):
        at = row_base + i * stride
        row = {}
        for name, kind, mode, constant in schema:
            if mode == 5:
                row[name], at = value(at, kind)
            else:
                row[name] = constant
        check(at == row_base + (i + 1) * stride, "UTF row width")
        yield row


def members(file, start, length, *, require_dense_ids=False):
    def packet(offset, signature):
        check(0 <= offset <= length - 16, "CPK packet offset")
        file.seek(start + offset)
        tag, _, size = struct.unpack("<4sIQ", file.read(16))
        check(tag == signature and size <= length - offset - 16, "CPK packet header")
        return list(table(file.read(size)))

    header, = packet(0, b"CPK ")
    content, align = header["ContentOffset"], header["Align"]
    check(align > 0, "CPK alignment")
    entries = []
    if header["TocOffset"]:
        check(not require_dense_ids, "expected an ID-indexed archive")
        base = min(content, header["TocOffset"])
        for row in packet(header["TocOffset"], b"TOC "):
            entries.append((base + row["FileOffset"], row["FileSize"], row["ExtractSize"]))
    else:
        index, = packet(header["ItocOffset"], b"ITOC")
        sizes = {}
        for suffix in ["L", "H"]:
            blob = index.get("Data" + suffix)
            records = list(table(blob)) if blob else []
            check(len(records) == index["Files" + suffix], "CPK ITOC count")
            for row in records:
                key = row["ID"]
                check(key not in sizes, "duplicate CPK file ID")
                sizes[key] = row["FileSize"], row["ExtractSize"]
        if require_dense_ids:
            check(sorted(sizes) == list(range(len(sizes))), "non-contiguous CPK member IDs")
        offset = content
        for key in sorted(sizes):
            packed, expanded = sizes[key]
            entries.append((offset, packed, expanded))
            offset += (packed + align - 1) // align * align
    check(len(entries) == header["Files"], "CPK member count")
    end = content
    for offset, packed, expanded in sorted(entries):
        check(end <= offset and offset + packed <= length and expanded >= packed, "CPK member extent")
        end = offset + packed
    return entries
