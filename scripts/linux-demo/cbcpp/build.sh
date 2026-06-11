#!/usr/bin/env bash
# Build cbcpp.wasm — Gate 0.1 of the Nix port (#139): a C++ program for the
# linux-wasm ABI, linked against the wasm32-linux-musl libc++ stack built by
# `vendor/linux-wasm/build.sh cxx` (libunwind + libc++abi + libc++, static).
# Same link recipe as ../cbhello/build.sh, plus:
#   -fwasm-exceptions   wasm EH — the only unwinding model on wasm; libc++abi's
#                       __gxx_wasm_personality_v0 + libunwind's _Unwind_* shims
#   -nostdlib++ + explicit -lc++ -lc++abi -lunwind from the cxx sysroot
#   -Wl,-Bsymbolic      C++ PIC objects address vtables/typeinfo through the
#                       GOT; without this, wasm-ld -shared leaves ~1000
#                       interposable GOT.mem/GOT.func IMPORTS that the kernel
#                       host bridge doesn't provide (instantiate fails →
#                       SIGILL). -Bsymbolic binds them locally so the GOT is
#                       internalized — the import surface stays the fixed
#                       env.{memory,table,stack,syscalls} set cbhello has.
#
#   Reproduce:  LW_INSTALL=/path/to/lw-build/ws/install \
#               scripts/linux-demo/cbcpp/build.sh
#
# The committed cbcpp.wasm runs as-is (exec-cpp.mjs uses it) — you only need
# the toolchain to REBUILD.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VARIANT="${LW_VARIANT:-wasm32_nommu}"
LW_INSTALL="${LW_INSTALL:-/root/lw-build/ws/install}"
export REAL_LLVM="${REAL_LLVM:-$LW_INSTALL/llvm/bin}"
MUSL="${MUSL:-$LW_INSTALL/musl-$VARIANT}"
KHDR="${KHDR:-$LW_INSTALL/busybox-kernel-headers-$VARIANT}"
CXXRT="${CXXRT:-$LW_INSTALL/cxx-$VARIANT}"

die() { printf '\033[1;31m[cbcpp]\033[0m %s\n' "$*" >&2; exit 1; }
[ -x "$REAL_LLVM/clang++" ]  || die "clang++ not found at \$REAL_LLVM ($REAL_LLVM)"
[ -f "$MUSL/lib/crt1.o" ]    || die "musl sysroot not found at \$MUSL ($MUSL)"
[ -d "$KHDR/linux" ]         || die "kernel headers not found at \$KHDR ($KHDR)"
[ -f "$CXXRT/lib/libc++.a" ] || die "libc++ not found at \$CXXRT ($CXXRT) — run vendor/linux-wasm/build.sh cxx"

"$REAL_LLVM/clang++" \
  --target=wasm32-unknown-unknown -fPIC \
  --sysroot="$MUSL" -isystem "$KHDR" \
  -D__linux__ -D__unix__ -D__unix \
  -Xclang -target-feature -Xclang +atomics \
  -Xclang -target-feature -Xclang +bulk-memory \
  -fwasm-exceptions -D__USING_WASM_EXCEPTIONS__ \
  -nostdinc++ -isystem "$CXXRT/include/c++/v1" \
  -O2 \
  "$HERE/cbcpp.cpp" -o "$HERE/cbcpp.wasm" \
  -nostdlib++ -L"$CXXRT/lib" -lc++ -lc++abi -lunwind \
  -Wl,-shared -Wl,-Bsymbolic \
  -Wl,-no-gc-sections -Wl,--no-merge-data-segments -Wl,--no-entry \
  -Wl,--export-all -Wl,--import-memory -Wl,--shared-memory \
  -Wl,--max-memory=4294967296 -Wl,--import-undefined -Wl,--import-table

printf '\033[1;36m[cbcpp]\033[0m built %s (%s bytes)\n' "$HERE/cbcpp.wasm" "$(wc -c < "$HERE/cbcpp.wasm")"
