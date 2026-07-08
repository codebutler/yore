#!/usr/bin/env python3
"""Extract every resource of a classic-Mac resource fork to res/ and emit a
manifest the C harness loads. Usage: dump_resources.py <file.rsrc> <prefix>"""
import sys, os
from resfork import parse
path, prefix = sys.argv[1], sys.argv[2]
os.makedirs("res", exist_ok=True)
lines = []
for t, items in parse(path).items():
    for rid, (name, body) in items.items():
        tt = t.replace(" ", "_").replace("/", "_")
        fn = f"res/{prefix}{tt}_{rid}.bin"
        open(fn, "wb").write(body)
        lines.append(f"{t}\t{rid}\t{fn}")
open("res/manifest_mt3.txt", "w").write("\n".join(lines) + "\n")
print(f"{len(lines)} resources -> res/, manifest_mt3.txt")
