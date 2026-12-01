"""Measure native weak components by length field, using US VLF regions.

python3 scripts/atlas/mappoint/trip-connectivity.py /path/to/extracted/data
Counts only US-region road records, excluding empty reverse references.
"""
import argparse
import collections
import json
import struct
from pathlib import Path
from trip_attributes import US_REGIONS, edge_attributes


class Components:
    def __init__(self):
        self.parents = {}
        self.weights = {}
        self.edges = 0

    def root(self, node):
        parent = self.parents
        parent.setdefault(node, node)
        while node != parent[node]:
            parent[node] = node = parent[parent[node]]
        return node

    def add(self, a, b, length):
        a, b = self.root(a), self.root(b)
        if a != b:
            self.parents[b] = a
            length += self.weights.pop(b, 0)
        self.weights[a] = self.weights.get(a, 0) + length
        self.edges += 1

    def report(self):
        return dict(roads=self.edges, nodes=len(self.parents), components=len(self.weights),
                    largest_length_share=round(max(self.weights.values()) / sum(self.weights.values()), 6))


def measure(directory):
    index = (directory / "USARoute.NDX").read_bytes()
    blocks = list(struct.iter_unpack("<7I", index[520:]))
    data = (directory / "USARoute.DAT").read_bytes()
    at = struct.unpack_from("<I", data, 512)[0]
    total = Components()
    states = collections.defaultdict(Components)
    for block, rows in enumerate(edge_attributes(directory, blocks), 1):
        for attrs in rows:
            remote, a, b, length, road, _, _ = struct.unpack_from("<HBBHBBB", data, at)
            at += 9
            if not attrs or not road:
                continue
            state = US_REGIONS.get(attrs[1])
            if state:
                start, finish = block * 256 + b, remote * 256 + a
                states[state].add(start, finish, length)
                total.add(start, finish, length)
    assert at == len(data)
    return {"national": total.report(), "by_state": {s: states[s].report() for s in sorted(states)}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    print(json.dumps(measure(parser.parse_args().directory), indent=2))
