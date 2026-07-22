#!/usr/bin/env python3
# Register the pc MacTCP bridge into the executor source tree's CMake +
# main.cpp, idempotently. Called by build.sh AFTER the patches/*.patch are
# applied. Not itself a patch/*.patch because it ADDS a whole source file +
# small CMake/main edits, and a string-edit survives upstream churn around the
# patch context better than a fixed-offset diff.
#
# One bridge is integrated here:
#   • wind/mactcp_bridge.cpp — the MacTCP `.IPP` networking veneer (#711).
#
# (The pc_vfs file bridge that used to be integrated alongside it — #660
# Strategy B's libc-symbol overrides + dir --wrap flags — is RETIRED: the /mac
# and /ext volumes are now VFSFS emscripten mounts made by the worker host
# (js/apps/executor/executor-worker.ts), which catch every FS path — stdio
# streams included — at the FS layer instead of the symbol layer. See
# docs/vfs-sync-api-plan.md § Executor.)
#
# Argument: the executor `src` directory (build.sh passes "$SRC/src"). Edits:
#   1. add the bridge source to the wind_sources list;
#   2. export _pc_mactcp_ring on the final executable link;
#   3. call pc_mactcp_init() from main.cpp right after InitResources() (System
#      file is the current res file there, so the 'dnrp' AddResource lands where
#      GetIndResource finds it, and RegisterDriver runs before any app launches).
import os
import sys

src_dir = sys.argv[1]
# Back-compat: build.sh used to pass the CMakeLists.txt path directly.
if os.path.isfile(src_dir) and src_dir.endswith("CMakeLists.txt"):
    cmake = src_dir
    src_dir = os.path.dirname(cmake)
else:
    cmake = os.path.join(src_dir, "CMakeLists.txt")
main_cpp = os.path.join(src_dir, "main.cpp")


# ── 1 + 2. CMakeLists.txt: sources + exports ─────────────────────────────────
s = open(cmake).read()

SRC_ANCHOR = "    wind/pcbridge.h wind/pcbridge.cpp)"
SRC_NEW = ("    wind/pcbridge.h wind/pcbridge.cpp\n"
           "    wind/mactcp_bridge.cpp)")
if "wind/mactcp_bridge.cpp" not in s:
    if SRC_ANCHOR not in s:
        sys.exit("integrate: wind_sources anchor not found in " + cmake)
    s = s.replace(SRC_ANCHOR, SRC_NEW, 1)

EXPORTS_OLD = "-sEXPORTED_FUNCTIONS=_main,_pc_rootless_table,_pc_rootless_ring,_malloc,_free"
EXPORTS_NEW = ("-sEXPORTED_FUNCTIONS=_main,_pc_rootless_table,_pc_rootless_ring,"
               "_pc_mactcp_ring,_malloc,_free")
if "_pc_mactcp_ring" not in s:
    if EXPORTS_OLD not in s:
        sys.exit("integrate: EXPORTED_FUNCTIONS anchor not found in " + cmake)
    s = s.replace(EXPORTS_OLD, EXPORTS_NEW, 1)

open(cmake, "w").write(s)


# ── 3. main.cpp: call pc_mactcp_init() after InitResources() ─────────────────
m = open(main_cpp).read()

DECL_ANCHOR = "using namespace Executor;"
DECL_NEW = ("using namespace Executor;\n\n"
            "// pc MacTCP `.IPP` networking veneer (#711, wind/mactcp_bridge.cpp):\n"
            "// register the driver + the 'dnrp' DNR resource once at boot.\n"
            'extern "C" void pc_mactcp_init(void);')
if "pc_mactcp_init" not in m:
    if DECL_ANCHOR not in m:
        sys.exit("integrate: 'using namespace Executor;' anchor not found in " + main_cpp)
    m = m.replace(DECL_ANCHOR, DECL_NEW, 1)

    CALL_ANCHOR = "            InitResources();"
    CALL_NEW = ("            InitResources();\n\n"
                "            // #711: install the MacTCP `.IPP` driver + 'dnrp' DNR resource.\n"
                "            // Here (right after InitResources) the System file is the current\n"
                "            // resource file, so GetIndResource('dnrp',1) finds our resource,\n"
                "            // and RegisterDriver runs before InitAppFiles launches any app.\n"
                "            pc_mactcp_init();")
    if CALL_ANCHOR not in m:
        sys.exit("integrate: 'InitResources();' anchor not found in " + main_cpp)
    m = m.replace(CALL_ANCHOR, CALL_NEW, 1)
    open(main_cpp, "w").write(m)

print("integrate: registered mactcp bridge (source, export, pc_mactcp_init)")
