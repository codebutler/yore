#!/usr/bin/env python3
# Register the pc bridges into the executor source tree's CMake + main.cpp,
# idempotently. Called by build.sh AFTER the patches/*.patch are applied. Not
# itself a patch/*.patch because it ADDS whole source files + small CMake/main
# edits, and a string-edit survives upstream churn around the patch context
# better than a fixed-offset diff.
#
# Two bridges are integrated here:
#   • wind/pc_vfs_bridge.cpp — the /mac live sync-VFS volume (#660 Strategy B).
#   • wind/mactcp_bridge.cpp — the MacTCP `.IPP` networking veneer (#711).
#
# Argument: the executor `src` directory (build.sh passes "$SRC/src"). Edits:
#   1. add both bridge sources to the wind_sources list;
#   2. export _pc_vfs_ring/_pc_mactcp_ring (+ the mount fns) and add the libc
#      directory --wrap flags on the final executable link;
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

# ── 1 + 2. CMakeLists.txt: sources + exports + dir --wrap flags ──────────────
s = open(cmake).read()

SRC_ANCHOR = "    wind/pcbridge.h wind/pcbridge.cpp)"
SRC_NEW = ("    wind/pcbridge.h wind/pcbridge.cpp\n"
           "    wind/pc_vfs_bridge.cpp\n"
           "    wind/mactcp_bridge.cpp)")
if "wind/mactcp_bridge.cpp" not in s:
    # The pc_vfs edit may already have run in an earlier integrate; handle both
    # the pristine anchor and the pc_vfs-only intermediate form.
    if SRC_ANCHOR in s:
        s = s.replace(SRC_ANCHOR, SRC_NEW, 1)
    elif "    wind/pcbridge.h wind/pcbridge.cpp\n    wind/pc_vfs_bridge.cpp)" in s:
        s = s.replace("    wind/pc_vfs_bridge.cpp)",
                      "    wind/pc_vfs_bridge.cpp\n    wind/mactcp_bridge.cpp)", 1)
    else:
        sys.exit("integrate: wind_sources anchor not found in " + cmake)

EXPORTS_OLD = "-sEXPORTED_FUNCTIONS=_main,_pc_rootless_table,_pc_rootless_ring,_malloc,_free"
EXPORTS_NEW = ("-sEXPORTED_FUNCTIONS=_main,_pc_rootless_table,_pc_rootless_ring,"
               "_pc_vfs_ring,_pc_vfs_mount,_pc_vfs_unmount,_pc_mactcp_ring,_malloc,_free")
if "_pc_mactcp_ring" not in s:
    # Either the pristine exports line or the pc_vfs-only one.
    pcvfs_exports = ("-sEXPORTED_FUNCTIONS=_main,_pc_rootless_table,_pc_rootless_ring,"
                     "_pc_vfs_ring,_pc_vfs_mount,_pc_vfs_unmount,_malloc,_free")
    if EXPORTS_OLD in s:
        s = s.replace(EXPORTS_OLD, EXPORTS_NEW, 1)
    elif pcvfs_exports in s:
        s = s.replace(pcvfs_exports, EXPORTS_NEW, 1)
    else:
        sys.exit("integrate: EXPORTED_FUNCTIONS anchor not found in " + cmake)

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
        sys.exit("integrate: -lidbfs.js anchor not found in " + cmake)
    s = s.replace(WRAP_ANCHOR, WRAP_BLOCK, 1)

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

print("integrate: registered pc_vfs + mactcp bridges (sources, exports, --wrap, pc_mactcp_init)")
