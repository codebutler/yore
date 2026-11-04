#!/usr/bin/env python3
"""scriptc-environment edits to the typed runtime copy (run from runtime/)."""
import sys
def edit(path, pairs):
    s = open(path).read()
    for a, b in pairs:
        if s.count(a) != 1:
            sys.exit(f"{path}: expected one match for {a[:70]!r}, found {s.count(a)}")
        s = s.replace(a, b)
    open(path, "w").write(s)
edit("kernel-worker.ts", [("declare const self: WorkerScope;", """import { self as workerSelf } from "./worker-self.mjs";
// scriptc variant: `self` is a node:worker_threads port.
const self: WorkerScope = workerSelf;""")])
# scriptc's Response has no blob(); build the Blob from the bytes.
edit("nix-cache.ts", [("          return r.blob();", "          return r.arrayBuffer().then((bytes) => new Blob([bytes]));")])
print("env edits applied")
