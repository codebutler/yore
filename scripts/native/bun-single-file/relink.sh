#!/usr/bin/env bash
# Relink a finished fork-Bun release build with extra static archives and an
# extra export list, producing a Bun whose `bun build --compile` executables
# carry those libraries. bun:ffi then reaches them with
# `dlopen(process.execPath, …)`: no dylib on disk.
#
#   relink.sh <bun build/release dir> <out dir> <exports file> -- <link inputs…>
#
# <exports file> lists the symbols bun:ffi binds (`_name` per line). Each one is
# also passed as `-u`, so its archive member is loaded; everything else is
# dead-stripped. Link inputs go AFTER Bun's own `-licucore`, so the libraries'
# ICU C calls bind to the system libicucore that JavaScriptCore uses, never a
# second static ICU (Skia's libicu.a defines the same unsuffixed u_* names).
#
# Two departures from Bun's own link, both needed by the linked libraries:
# - no `-Wl,-no_compact_unwind` (set NO_COMPACT_UNWIND=1 to restore it): without
#   __unwind_info, a C++ exception thrown and caught inside libyore-skia
#   terminates the process;
# - the strip keeps __eh_frame, __unwind_info and __gcc_except_tab.
#
# The build directory is only read. The command line mirrors
# `bun scripts/build.ts --profile=release -t commands bun-profile` at Bun
# 8de7b3a4 (tag idle-wait-v2); check it against that tool on another commit.
# LTO_CACHE (default <out>/lto-cache) makes a second relink reuse ThinLTO code.
set -euo pipefail
[[ $# -ge 4 && "$4" == "--" ]] || {
  echo "usage: relink.sh <build dir> <out dir> <exports file> -- <link inputs…>" >&2
  exit 2
}
BUILD="$(cd "$1" && pwd)"
OUT="$2"
EXPORTS="$3"
shift 4
LLVM="${LLVM:-/opt/homebrew/opt/llvm@23/bin}"
SDK="${SDK:-$HOME/.bun/build-cache/MacOSX26.5.sdk}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
LTO_CACHE="${LTO_CACHE:-$OUT/lto-cache}"
mkdir -p "$LTO_CACHE"
undefs=()
while read -r sym; do [[ -n "$sym" ]] && undefs+=("-Wl,-u,$sym"); done <"$EXPORTS"
operator_new=()
for s in __Znwm __ZnwmRKSt9nothrow_t __ZnwmSt11align_val_t __ZnwmSt11align_val_tRKSt9nothrow_t \
  __ZdlPv __ZdlPvm __ZdlPvRKSt9nothrow_t __ZdlPvSt11align_val_t __ZdlPvmSt11align_val_t \
  __ZdlPvSt11align_val_tRKSt9nothrow_t __Znam __ZnamRKSt9nothrow_t __ZnamSt11align_val_t \
  __ZnamSt11align_val_tRKSt9nothrow_t __ZdaPv __ZdaPvm __ZdaPvRKSt9nothrow_t \
  __ZdaPvSt11align_val_t __ZdaPvmSt11align_val_t __ZdaPvSt11align_val_tRKSt9nothrow_t; do
  operator_new+=("-Wl,-exported_symbol,$s")
done
cd "$BUILD"
start=$(date +%s)
"$LLVM/clang++" @bun-profile.rsp \
  -Wl,-mllvm,-whole-program-visibility -flto=thin -fwhole-program-vtables -fforce-emit-vtables \
  ${NO_COMPACT_UNWIND:+-Wl,-no_compact_unwind} -Wl,-stack_size,0x1200000 -fno-keep-static-consts \
  -Wl,-ld_new -mmacosx-version-min=26 -isysroot "$SDK" -dead_strip -dead_strip_dylibs \
  -Wl,-map,"$OUT/bun-profile.linker-map" -Wl,-object_path_lto,"$OUT/bun-profile.lto.o" \
  -Wl,-cache_path_lto,"$LTO_CACHE" -Wl,-order_file,"$BUILD/linker.order" \
  -exported_symbols_list "$BUILD/../../src/symbols.txt" -Wl,-exported_symbols_list,"$EXPORTS" \
  "${operator_new[@]}" -licucore -lresolv "${undefs[@]}" "$@" -o "$OUT/bun-profile"
echo "link seconds: $(($(date +%s) - start))"
"$LLVM/llvm-strip" --strip-all "$OUT/bun-profile" -o "$OUT/bun"
codesign --force --sign - "$OUT/bun"
ls -l "$OUT/bun-profile" "$OUT/bun"
