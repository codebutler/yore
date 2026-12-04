"""Inspect a native junction in TPUSA6's node labels and outgoing DAT adjacency.

python3 -B scripts/atlas/mappoint/trip-node.py /path/to/data 788/126 663/135
"""
import argparse
import json
import struct
from pathlib import Path

from trip_attributes import Cursor, dictionary_words, edge_attributes


def node_labels(directory, blocks):
    data = (directory / "USARoute.VLF").read_bytes()
    words = dictionary_words((directory / "USARoute.DCT").read_bytes())
    table, _, start, stop, count = struct.unpack_from("<5I", data, 512)
    sizes = list(struct.iter_unpack("<II", data[table:start]))
    assert count == len(blocks) == len(sizes)
    cursor = Cursor(data, start)
    for block, ((size, _), (nodes, *_)) in enumerate(zip(sizes, blocks), 1):
        end = cursor.pos + size
        # Node labels follow node order; edge attributes follow reverse DAT order.
        for node in range(1, nodes + 1):
            n = cursor.byte()
            names = []
            suffix = b""
            if n != 255:
                names = [words[cursor.coordinate()] for _ in range(n)]
                at = cursor.pos
                cursor.pos += 5 if data[at:at + 2] == b"\xff\xff" else 3
                suffix = data[at:cursor.pos]
            yield f"{block}/{node}", names, suffix.hex()
        assert cursor.pos == end, f"VLF node block {block}"
    assert cursor.pos == stop


def inspect(directory, selected):
    index = (directory / "USARoute.NDX").read_bytes()
    blocks = list(struct.iter_unpack("<7I", index[520:]))
    labels = {node: dict(labels=names, suffix=suffix, outgoing=[])
              for node, names, suffix in node_labels(directory, blocks) if node in selected}
    if selected != labels.keys():
        raise ValueError(f"unknown node(s): {selected - labels.keys()}")
    dat = (directory / "USARoute.DAT").read_bytes()
    at = struct.unpack_from("<I", dat, 512)[0]
    for block, rows in enumerate(edge_attributes(directory, blocks), 1):
        for attrs in rows:
            remote, other, local, length, road, factor, flags = struct.unpack_from("<HBBHBBB", dat, at)
            at += 9
            a, b = f"{block}/{local}", f"{remote}/{other}"
            ends = [(a, b)]
            if block == remote and not flags & 128:
                ends.append((b, a))
            for source, target in ends:
                if source in labels:
                    labels[source]["outgoing"].append(dict(to=target, names=attrs[0] if attrs else None,
                                                          roadClass=road, length=length,
                                                          factor=factor, flags=flags))
    assert at == len(dat)
    return labels


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("nodes", nargs="+")
    args = parser.parse_args()
    print(json.dumps(inspect(args.directory, set(args.nodes)), indent=2))
