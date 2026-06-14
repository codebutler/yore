#!/usr/bin/env bash
# pack-sysroot.sh — assemble the minimal wasm32-linux-musl sysroot the in-guest
# C toolchain (clang.wasm + wasm-ld.wasm) needs to compile + link a program, and
# pack it as a cpio (newc) — the format busybox extracts reliably. Produces
# vendor/linux-wasm/cc-sysroot.cpio (#139 Layer 3 "Step C").
#
# Contents (~2.8 MB):
#   sys/musl/{include,lib}   — musl headers + libc.a + crt1.o/crti.o/crtn.o
#   sys/clang/include        — clang's C BUILTIN headers ONLY (stddef/stdarg/
#                              stdint/limits/float/…); the full resource dir is
#                              7.9 MB of openmp/cuda/x86/arm intrinsics we drop.
#   sys/clang/lib/wasm32-unknown-unknown/libclang_rt.builtins.a
#
#   Reproduce:  LW_INSTALL=/path/to/linux-wasm/install \
#               scripts/linux-demo/guest-cc/pack-sysroot.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
VARIANT="${LW_VARIANT:-wasm32_nommu}"
LW_INSTALL="${LW_INSTALL:-/root/lw-build/ws/install}"
MUSL="${MUSL:-$LW_INSTALL/musl-$VARIANT}"
CLANGRES="${CLANGRES:-$LW_INSTALL/llvm/lib/clang/18}"
OUT="${OUT:-$REPO/vendor/linux-wasm/cc-sysroot.cpio}"

die() { printf '\033[1;31m[pack-sysroot]\033[0m %s\n' "$*" >&2; exit 1; }
[ -f "$MUSL/lib/crt1.o" ] || die "musl sysroot not found at \$MUSL ($MUSL) — set LW_INSTALL"
[ -d "$CLANGRES/include" ] || die "clang resource dir not found at \$CLANGRES ($CLANGRES)"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/sys/musl" "$STAGE/sys/clang/include" "$STAGE/sys/clang/lib"

cp -r "$MUSL/include" "$MUSL/lib" "$STAGE/sys/musl/"
# clang C builtin headers only (no openmp/cuda/intrinsics, which are the 6.5 MB
# bulk). Run cp FROM the include dir so the __stddef_*/__stdarg_* globs expand
# against the filesystem — stddef.h #includes those sub-headers (__stddef_ptrdiff_t.h
# etc.), so missing them breaks real compiles even though trivial code links.
( cd "$CLANGRES/include" && cp \
    stddef.h __stddef_*.h stdarg.h __stdarg_*.h stdbool.h stdint.h \
    stdatomic.h stdalign.h stdnoreturn.h limits.h float.h iso646.h \
    tgmath.h inttypes.h "$STAGE/sys/clang/include/" )
# compiler-rt builtins (division/multi-word helpers) for wasm32.
cp -r "$CLANGRES/lib/wasm32-unknown-unknown" "$STAGE/sys/clang/lib/" 2>/dev/null \
  || die "libclang_rt.builtins for wasm32 not found under $CLANGRES/lib"

( cd "$STAGE" && find sys | cpio -o -H newc 2>/dev/null ) > "$OUT"
printf '\033[1;36m[pack-sysroot]\033[0m built %s (%s bytes)\n' "$OUT" "$(wc -c < "$OUT")"
