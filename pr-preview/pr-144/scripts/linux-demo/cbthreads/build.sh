#!/usr/bin/env bash
# Build cbthreads.wasm — the pthreads + file-locking smoke test for the
# linux-wasm guest (docs/linux.md §3, the N2 feasibility gates). Same ABI
# recipe as ../cbhello/build.sh; see cbthreads.c for what it asserts. Built
# against the musl sysroot WITH the clone-varargs fix
# (vendor/linux-wasm/patches/musl-0001-clone-varargs-tls-ctid.patch) — without
# it pthreads are broken (thread TP=0, joins never wake).
#
# Toolchain: the SAME cross clang/wasm-ld + musl sysroot + kernel headers that
# build the kernel and BusyBox via linux-wasm.sh (see vendor/linux-wasm/
# SOURCE.md). It is NOT installed in the default cloud container — point the env
# vars below at a linux-wasm build tree, e.g.:
#
#   Reproduce:  LW_INSTALL=/path/to/linux-wasm/install \
#               REAL_LLVM=$LW_INSTALL/llvm/bin \
#               scripts/linux-demo/cbthreads/build.sh
#
# The committed cbthreads.wasm runs as-is (threads.mjs uses it) — you only need
# the toolchain to REBUILD.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VARIANT="${LW_VARIANT:-wasm32_nommu}"
LW_INSTALL="${LW_INSTALL:-/root/lw-build/ws/install}"
export REAL_LLVM="${REAL_LLVM:-$LW_INSTALL/llvm/bin}"
MUSL="${MUSL:-$LW_INSTALL/musl-$VARIANT}"
KHDR="${KHDR:-$LW_INSTALL/busybox-kernel-headers-$VARIANT}"

die() { printf '\033[1;31m[cbthreads]\033[0m %s\n' "$*" >&2; exit 1; }
[ -x "$REAL_LLVM/clang" ] || die "clang not found at \$REAL_LLVM ($REAL_LLVM) — set LW_INSTALL/REAL_LLVM (see vendor/linux-wasm/SOURCE.md)"
[ -f "$MUSL/lib/crt1.o" ] || die "musl sysroot not found at \$MUSL ($MUSL)"
[ -d "$KHDR/linux" ]      || die "kernel headers not found at \$KHDR ($KHDR)"

# These flags mirror exactly what linux-wasm's tools/fake-llvm/ clang wrapper
# emits for a user program (the wrapper rewrites --target=wasm-linux-musl ->
# wasm32-unknown-unknown and injects the rest); we spell them out so this file
# documents the ABI on its own:
#   --target=wasm32-unknown-unknown -fPIC        position-independent (NOMMU)
#   +atomics +bulk-memory                        required for --shared-memory
#   -Wl,-shared                                  emit the dylink.0 section that
#                                                binfmt_wasm requires, while the
#                                                clang driver still links the
#                                                normal crt1.o (-> _start), not
#                                                crt1-reactor.o
#   --no-entry --export-all                      no wasm start fn; export _start
#   --import-memory --shared-memory              import the kernel's SAB memory
#   --import-table --import-undefined            import the indirect fn table +
#                                                the __wasm_syscall_* trap thunks
#   --max-memory=4294967296                      4 GiB (wasm32 max)
"$REAL_LLVM/clang" \
  --target=wasm32-unknown-unknown -fPIC \
  --sysroot="$MUSL" -isystem "$KHDR" \
  -D__linux__ -D__unix__ -D__unix \
  -Xclang -target-feature -Xclang +atomics \
  -Xclang -target-feature -Xclang +bulk-memory \
  -O2 \
  "$HERE/cbthreads.c" -o "$HERE/cbthreads.wasm" \
  -Wl,-shared \
  -Wl,-no-gc-sections -Wl,--no-merge-data-segments -Wl,--no-entry \
  -Wl,--export-all -Wl,--import-memory -Wl,--shared-memory \
  -Wl,--max-memory=4294967296 -Wl,--import-undefined -Wl,--import-table

printf '\033[1;36m[cbthreads]\033[0m built %s (%s bytes)\n' "$HERE/cbthreads.wasm" "$(wc -c < "$HERE/cbthreads.wasm")"
