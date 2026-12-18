#!/usr/bin/env python3
"""List the symbols an iOS executable imports that its SDK's libraries do not export.

usage: check-ios-imports.py <executable> <iphoneos|iphonesimulator>
"""
import re, subprocess, sys
exe, sdk = sys.argv[1:3]
root = subprocess.check_output(["xcrun", "--sdk", sdk, "--show-sdk-path"], text=True).strip()
libs = subprocess.check_output(["otool", "-L", exe], text=True).split("\n")[1:]
dylibs = [l.strip().split(" (")[0] for l in libs if l.strip()]
binds = subprocess.check_output(["dyld_info", "-imports", exe], text=True)
imports = set(re.findall(r"^\s+0x[0-9A-Fa-f]+\s+(\S+)\s+\(from", binds, re.M))
exported = set()
for d in dylibs:
    tbd = root + re.sub(r"\.dylib$", ".tbd", d) if d.endswith(".dylib") else root + d + ".tbd"
    try:
        text = open(tbd).read()
    except OSError:
        print(f"no stub for {d} ({tbd})"); continue
    # Pull re-exported libraries' stubs in too: their symbols are in the same text file.
    exported |= set(re.findall(r"'?(_[A-Za-z0-9_$.]+)'?", text))
missing = sorted(s for s in imports if s.startswith("_") and s not in exported)
print(f"{exe}: {len(imports)} imports from {len(dylibs)} libraries; {len(missing)} not exported by the {sdk} SDK")
for s in missing:
    print("  ", s)
