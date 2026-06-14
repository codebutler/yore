#!/usr/bin/env bash
# build.sh — cross-compile pdpmake (a small POSIX make) to the wasm32-linux-musl
# guest ABI, producing vendor/linux-wasm/make.wasm — a guest tool the Linux app
# serves over 9P (like nix.wasm) so in-guest builds (and Nix builders) have a
# real `make` (#139 Layer 3 "Step B"). BusyBox 1.36.1 has no make applet.
#
# Why pdpmake works in-guest with NO patching: it runs each recipe via
# system(cmd), and musl's system() spawns through posix_spawn ->
# __clone(CLONE_VM | CLONE_VFORK | SIGCHLD) — the ONLY spawn mode the wasm/NOMMU
# kernel supports (a copy-fork child gets a fresh memory base + function table).
# Recipes that use $(...) work too (the busybox hush command-sub fix, #139).
#
#   Reproduce:  LW_INSTALL=/path/to/linux-wasm/install \
#               scripts/linux-demo/maketool/build.sh
#
# Verified in-guest (scripts/linux-demo/exec-make.mjs): `make` runs a Makefile
# whose recipe spawns the shell and uses command substitution.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
VARIANT="${LW_VARIANT:-wasm32_nommu}"
LW_INSTALL="${LW_INSTALL:-/root/lw-build/ws/install}"
export REAL_LLVM="${REAL_LLVM:-$LW_INSTALL/llvm/bin}"
MUSL="${MUSL:-$LW_INSTALL/musl-$VARIANT}"
KHDR="${KHDR:-$LW_INSTALL/busybox-kernel-headers-$VARIANT}"
OUT="${OUT:-$REPO/vendor/linux-wasm/make.wasm}"

# pdpmake, pinned. POSIX make (rmyorston) — no external deps, pure C.
PDPMAKE_URL="https://github.com/rmyorston/pdpmake.git"
PDPMAKE_REF="699cde9d388a48f4f83b03d4c99a255de98301b7"
SRC="${SRC:-$HERE/.pdpmake}"

die() { printf '\033[1;31m[maketool]\033[0m %s\n' "$*" >&2; exit 1; }
[ -x "$REAL_LLVM/clang" ] || die "clang not found at \$REAL_LLVM ($REAL_LLVM) — set LW_INSTALL/REAL_LLVM"
[ -f "$MUSL/lib/crt1.o" ] || die "musl sysroot not found at \$MUSL ($MUSL)"

if [ ! -d "$SRC/.git" ]; then
  git clone "$PDPMAKE_URL" "$SRC"
fi
git -C "$SRC" fetch --depth 1 origin "$PDPMAKE_REF" 2>/dev/null || true
git -C "$SRC" checkout -q "$PDPMAKE_REF"

# Same guest-executable ABI flags as scripts/linux-demo/cbhello/build.sh, plus
# the explicit signal-handler exports (pdpmake uses sigaction for SIGINT/SIGQUIT
# and waitpid; the host bridge calls __libc_handle_signal on delivery).
"$REAL_LLVM/clang" \
  --target=wasm32-unknown-unknown -fPIC \
  --sysroot="$MUSL" -isystem "$KHDR" \
  -D__linux__ -D__unix__ -D__unix -DDEFAULT_SHELL='"/bin/sh"' \
  -Xclang -target-feature -Xclang +atomics \
  -Xclang -target-feature -Xclang +bulk-memory \
  -O2 "$SRC"/*.c -o "$OUT" \
  -Wl,-shared -Wl,-no-gc-sections -Wl,--no-merge-data-segments -Wl,--no-entry \
  -Wl,--export-all -Wl,--import-memory -Wl,--shared-memory \
  -Wl,--max-memory=4294967296 -Wl,--import-undefined -Wl,--import-table \
  -Wl,--export-if-defined=__set_tls_base -Wl,--export-if-defined=__libc_handle_signal

printf '\033[1;36m[maketool]\033[0m built %s (%s bytes)\n' "$OUT" "$(wc -c < "$OUT")"
