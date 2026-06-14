#!/usr/bin/env bash
# Build sigtest.wasm — a guest program that exercises the linux-wasm NOMMU
# signal-delivery path the Nix port (#139) depends on: synchronous,
# syscall-driven delivery (raise -> handler -> resume) AND async, timer-driven
# delivery interrupting a blocking syscall (alarm + pause -> SIGALRM -> -EINTR,
# which is exactly how Nix's interrupt mechanism works). Driven by
# exec-sigtest.mjs; the committed sigtest.wasm runs as-is.
#
# THE SIGNAL ABI REQUIREMENT (why this recipe differs from cbhello/build.sh):
# the JS host bridge delivers a signal by calling, on the USER module,
#   user_executable_instance.exports.__set_tls_base(...)
#   user_executable_instance.exports.__libc_handle_signal()
# (see vendor/linux-wasm/runtime/kernel-worker.js, wasm_user_mode_tail). Both
# are musl symbols with HIDDEN visibility, so `-Wl,--export-all` does NOT export
# them — the FIRST signal of any kind then traps with
#   "TypeError: ...__set_tls_base is not a function"
# and the process dies (SIGILL). EVERY guest binary that may receive a signal
# (so: Nix and all its deps) must add the two --export-if-defined flags below.
#
#   Reproduce:  LW_INSTALL=/path/to/linux-wasm/install \
#               REAL_LLVM=$LW_INSTALL/llvm/bin \
#               scripts/linux-demo/sigtest/build.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VARIANT="${LW_VARIANT:-wasm32_nommu}"
LW_INSTALL="${LW_INSTALL:-/root/lw-build/ws/install}"
export REAL_LLVM="${REAL_LLVM:-$LW_INSTALL/llvm/bin}"
MUSL="${MUSL:-$LW_INSTALL/musl-$VARIANT}"

die() { printf '\033[1;31m[sigtest]\033[0m %s\n' "$*" >&2; exit 1; }
[ -x "$REAL_LLVM/clang" ] || die "clang not found at \$REAL_LLVM ($REAL_LLVM) — set LW_INSTALL/REAL_LLVM (see vendor/linux-wasm/SOURCE.md)"
[ -f "$MUSL/lib/crt1.o" ] || die "musl sysroot not found at \$MUSL ($MUSL)"

"$REAL_LLVM/clang" \
  --target=wasm32-unknown-unknown -fPIC \
  --sysroot="$MUSL" \
  -D__linux__ -D_GNU_SOURCE \
  -Xclang -target-feature -Xclang +atomics \
  -Xclang -target-feature -Xclang +bulk-memory \
  -O2 \
  "$HERE/sigtest.c" -o "$HERE/sigtest.wasm" \
  -Wl,-shared -Wl,-Bsymbolic \
  -Wl,-no-gc-sections -Wl,--no-merge-data-segments -Wl,--no-entry \
  -Wl,--export-all -Wl,--import-memory -Wl,--shared-memory \
  -Wl,--max-memory=4294967296 -Wl,--import-undefined -Wl,--import-table \
  -Wl,--export-if-defined=__set_tls_base \
  -Wl,--export-if-defined=__libc_handle_signal

printf '\033[1;36m[sigtest]\033[0m built %s (%s bytes)\n' "$HERE/sigtest.wasm" "$(wc -c < "$HERE/sigtest.wasm")"
