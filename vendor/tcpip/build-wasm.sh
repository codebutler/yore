#!/usr/bin/env bash
# Rebuild vendor/tcpip.wasm from Eric's downstream tcpip.js fork.
# The fork contains the reviewed lwIP/shim changes; pc applies no local patch
# stack. The exact commit is shared with build-js.sh and SOURCE.md.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="$HERE/../tcpip.wasm"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

TCPIP_REPO="${TCPIP_REPO:-https://github.com/codebutler/tcpip.js.git}"
TCPIP_REF="698cc429cd59da127066da2a511247289072b1b4"

echo "[tcpip] cloning downstream fork @ $TCPIP_REF"
git clone -q "$TCPIP_REPO" "$WORK/tcpip.js"
git -C "$WORK/tcpip.js" checkout -q "$TCPIP_REF"
PKG="$WORK/tcpip.js/packages/tcpip"

if [[ "$(uname -s)" == "Darwin" ]]; then
  command -v brew >/dev/null || {
    echo "[tcpip] Homebrew is required for the macOS WASI toolchain" >&2
    exit 1
  }
  LLVM_PREFIX="$(brew --prefix llvm)"
  LLD_PREFIX="$(brew --prefix lld)"
  WASI_PREFIX="$(brew --prefix wasi-libc)"
  SYSROOT="$WASI_PREFIX/share/wasi-sysroot"
  WASI_TARGET=wasm32-wasi
  if [[ -d "$SYSROOT/include/wasm32-wasip1" ]]; then
    WASI_TARGET=wasm32-wasip1
  fi
  echo "[tcpip] building with Homebrew llvm/lld/wasi-libc"
  make -C "$PKG" \
    CC="$LLVM_PREFIX/bin/clang" \
    AR="$LLVM_PREFIX/bin/llvm-ar" \
    TARGET="$WASI_TARGET" \
    CFLAGS="-Oz -Wall -std=c11 --sysroot=$SYSROOT" \
    LDFLAGS="-Wl,--gc-sections,--strip-all,--export=malloc,--export=free,--allow-undefined -mexec-model=reactor --sysroot=$SYSROOT -fuse-ld=$LLD_PREFIX/bin/wasm-ld -nostdlib" \
    LDLIBS="$SYSROOT/lib/$WASI_TARGET/crt1-reactor.o $SYSROOT/lib/$WASI_TARGET/libc.a"
else
  echo "[tcpip] building with system clang/llvm-ar/wasi-libc"
  make -C "$PKG" \
    CC="${CC:-clang}" \
    AR="${AR:-llvm-ar}" \
    CFLAGS="${CFLAGS:--Oz -Wall -std=c11 --sysroot=/usr}"
fi

cp "$PKG/tcpip.wasm" "$OUT"
if command -v shasum >/dev/null; then
  HASH="$(shasum -a 256 "$OUT" | cut -c1-16)"
else
  HASH="$(sha256sum "$OUT" | cut -c1-16)"
fi
echo "[tcpip] wrote $OUT ($(wc -c < "$OUT") bytes, sha256 $HASH)"
