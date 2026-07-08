#!/usr/bin/env python3
"""MacinTalk voice/engine resource census (Path A/B groundwork).

Enumerates every resource in a Classic-Mac resource fork and prints a table
+ a JSON sidecar. Run across several extracted voices and diff: resources
that are constant-size across voices = shared/fixed tables; resources that
vary by exactly the voice's gimmick = prosody/pitch params (see plan Phase 2).

Usage:
  census.py VOICEFILE [VOICEFILE ...]        # each file's data OR rsrc fork
Reads a raw resource fork (.rsrc) or, on macOS, FILE/..namedfork/rsrc.
"""
import sys, json, hashlib
import rsrcfork

def census(path):
    rows = []
    with rsrcfork.open(path) as rf:
        for typ, ress in rf.items():
            for rid, res in ress.items():
                data = res.data
                rows.append({
                    "type": typ.decode("mac_roman", "replace"),
                    "id": rid,
                    "name": (res.name.decode("mac_roman", "replace") if res.name else ""),
                    "size": len(data),
                    "sha8": hashlib.sha256(data).hexdigest()[:8],
                    "attrs": str(res.attributes),
                })
    rows.sort(key=lambda r: (r["type"], r["id"]))
    return rows

def main(argv):
    if len(argv) < 2:
        print(__doc__); return 2
    allrows = {}
    for path in argv[1:]:
        rows = census(path)
        allrows[path] = rows
        print(f"\n== {path} ==  ({len(rows)} resources)")
        print(f"{'type':5} {'id':>6} {'size':>8}  {'sha8':8}  name")
        for r in rows:
            print(f"{r['type']:5} {r['id']:>6} {r['size']:>8}  {r['sha8']:8}  {r['name']}")
    out = "census.json"
    json.dump(allrows, open(out, "w"), indent=2)
    print(f"\nwrote {out}")
    return 0

if __name__ == "__main__":
    sys.exit(main(sys.argv))
