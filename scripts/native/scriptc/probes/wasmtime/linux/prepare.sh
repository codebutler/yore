#!/usr/bin/env bash
# Builds the Linux guest runtime as a scriptc executable on the Wasmtime
# WebAssembly API (see ../README.md, "Experiment C").
#
#   prepare.sh <nix-wasm checkout> <work dir> [scriptc main.js]
#
# Exports nix-wasm's runtime/ at the pinned commit into <work dir>, applies
# runtime.patch, builds yore-native, and compiles demo/node/yore-baseline.mjs
# to <work dir>/linux-native. Run it with LINUX_WASM_ARTIFACTS pointing at a
# directory holding vmlinux.wasm, initramfs.cpio.gz, base.squashfs and
# manifest.json from the published linux channel.
set -euo pipefail

NIX_WASM_COMMIT=93a222a
nix_wasm=${1:?nix-wasm checkout}
work=${2:?work dir}
scriptc=${3:-scriptc}
here=$(cd "$(dirname "$0")" && pwd)
probe=$(cd "$here/.." && pwd)
target=${CARGO_TARGET_DIR:-$work/yore-native-target}

mkdir -p "$work"
rm -rf "$work/runtime"
git -C "$nix_wasm" archive "$NIX_WASM_COMMIT" runtime | tar -x -C "$work"

sed -e "s#@WASM_API@#$probe/wasm-api.mjs#g" \
  -e "s#@YORE_NATIVE_LIB@#$target/release/libyore_native.a#g" \
  -e "s#@BUSYBOX@#${BUSYBOX:-$work/bin_busybox}#g" \
  "$here/runtime.patch" | (cd "$work" && patch -p1 --quiet)
# The patch adds softmmu-pass.ts, the TypeScript port of softmmu-pass.js
# (scriptc compiles a .js file as untyped); the JavaScript original goes.
rm -f "$work/runtime/softmmu-pass.js"

(cd "$probe/yore-native" && CARGO_TARGET_DIR="$target" cargo build --release)

run_scriptc() {
  if [ "$scriptc" = scriptc ]; then scriptc "$@"; else node "$scriptc" "$@"; fi
}
(cd "$work/runtime" && run_scriptc build demo/node/yore-baseline.mjs --ffi ffi-api.json -o "$work/linux-native")
echo "built $work/linux-native"
