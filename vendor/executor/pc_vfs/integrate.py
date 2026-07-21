#!/usr/bin/env python3
# Register the pc_vfs bridge (wind/pc_vfs_bridge.cpp, #660 Strategy B) into the
# executor source tree's CMake, idempotently. Called by build.sh AFTER the
# patches/*.patch are applied. Not itself a patch/*.patch because it ADDS a
# whole source file + two small CMake edits, and a string-edit survives upstream
# churn around the patch context better than a fixed-offset diff. Edits:
#   1. add wind/pc_vfs_bridge.cpp to the wind_sources list;
#   2. export _pc_vfs_ring and add the libc directory --wrap flags on the
#      final executable link (the strong file-op overrides need no flag).
import sys

cmake = sys.argv[1]
s = open(cmake).read()

SRC_ANCHOR = "    wind/pcbridge.h wind/pcbridge.cpp)"
SRC_NEW = "    wind/pcbridge.h wind/pcbridge.cpp\n    wind/pc_vfs_bridge.cpp)"
if "wind/pc_vfs_bridge.cpp" not in s:
    if SRC_ANCHOR not in s:
        sys.exit("pc_vfs integrate: wind_sources anchor not found in " + cmake)
    s = s.replace(SRC_ANCHOR, SRC_NEW, 1)

EXPORTS_OLD = "-sEXPORTED_FUNCTIONS=_main,_pc_rootless_table,_pc_rootless_ring,_malloc,_free"
EXPORTS_NEW = ("-sEXPORTED_FUNCTIONS=_main,_pc_rootless_table,_pc_rootless_ring,"
               "_pc_vfs_ring,_pc_vfs_mount,_pc_vfs_unmount,_malloc,_free")
if "_pc_vfs_ring" not in s:
    if EXPORTS_OLD not in s:
        sys.exit("pc_vfs integrate: EXPORTED_FUNCTIONS anchor not found in " + cmake)
    s = s.replace(EXPORTS_OLD, EXPORTS_NEW, 1)

WRAP_ANCHOR = "            -lidbfs.js"
WRAP_BLOCK = (
    "            # pc_vfs bridge (#660 Strategy B, wind/pc_vfs_bridge.cpp): the\n"
    "            # libc file-op overrides are STRONG symbols (no flag needed —\n"
    "            # --wrap does NOT intercept them under PROXY_TO_PTHREAD). The\n"
    "            # directory functions ARE pure musl C wrappers, so --wrap works\n"
    "            # for them and __real_* forwards a real dir as a genuine musl DIR.\n"
    "            -Wl,--wrap=opendir -Wl,--wrap=fdopendir -Wl,--wrap=readdir\n"
    "            -Wl,--wrap=readdir_r -Wl,--wrap=closedir -Wl,--wrap=rewinddir\n"
    "            -lidbfs.js"
)
if "--wrap=fdopendir" not in s:
    if WRAP_ANCHOR not in s:
        sys.exit("pc_vfs integrate: -lidbfs.js anchor not found in " + cmake)
    s = s.replace(WRAP_ANCHOR, WRAP_BLOCK, 1)

open(cmake, "w").write(s)
print("pc_vfs integrate: registered wind/pc_vfs_bridge.cpp + exports + dir --wrap flags")
