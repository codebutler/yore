#!/usr/bin/env bash
# Rebuild vendor/v86/{libv86.js,v86.wasm} from upstream v86 source + pc's device
# patches. This is a SELF-BUILT artifact set (like vendor/doom, vendor/wren,
# vendor/tcpip): the committed libv86.js is NOT the pristine `latest` release —
# it is rebuilt here so the virtio-console exposes configurable NAMED ports
# (org.qemu.guest_agent.0, #642) and virtio-9p supports a configurable mount tag
# + multiple devices (#643). See V86-PATCH.md for the full story and why the
# prebuilt bundle can't reach these (the port name / mount tag are hardcoded in
# v86's own JS).
#
# "The fork" = the pinned upstream commit below + patches/pc-virtio-devices.patch
# (same in-repo pattern as vendor/tcpip: pinned upstream + our source patch,
# no separate GitHub fork repo). v86's virtio devices are JavaScript compiled
# into libv86.js by Closure — the Rust/wasm CPU core is unchanged by our patch,
# but we rebuild BOTH artifacts from the one pinned commit so the JS<->wasm ABI
# always matches.
#
# Toolchain (NOT all in the default dev container — install first, like
# emscripten for doom/wren):
#   - rustc + cargo (rustup)            # the wasm32-unknown-unknown target is
#                                       #   added automatically below
#   - clang (>=15, for --target=wasm32) # softfloat.o / zstddeclib.o
#   - java (>=11)                       # Closure Compiler
#   - wget, python3, git
# then run this script from anywhere:
#   bash vendor/v86/build.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"          # vendor/v86
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Pin to the exact upstream commit the vendored artifacts are built from.
UPSTREAM_REPO="https://github.com/copy/v86"
UPSTREAM_REF="2f1346b0e7d88d4cbbbcc05fe15b4e369c3de23f"   # master @ 2026-07-05
CLOSURE_URL="https://repo1.maven.org/maven2/com/google/javascript/closure-compiler/v20210601/closure-compiler-v20210601.jar"

echo "[v86] cloning upstream @ ${UPSTREAM_REF:0:12}"
git clone -q "$UPSTREAM_REPO" "$WORK/v86"
git -C "$WORK/v86" checkout -q "$UPSTREAM_REF"

echo "[v86] applying pc device patches"
git -C "$WORK/v86" apply "$HERE/patches/pc-virtio-devices.patch"
git -C "$WORK/v86" apply "$HERE/patches/pc-ne2k-multicast.patch"
git -C "$WORK/v86" apply "$HERE/patches/pc-vmware-backdoor-cpl3.patch"

echo "[v86] ensuring wasm32-unknown-unknown rust target"
rustup target add wasm32-unknown-unknown >/dev/null 2>&1 || true

echo "[v86] fetching Closure Compiler"
mkdir -p "$WORK/v86/closure-compiler"
wget -nv -O "$WORK/v86/closure-compiler/compiler.jar" "$CLOSURE_URL"

echo "[v86] building v86.wasm (cargo rustc --target wasm32-unknown-unknown) + libv86.js (Closure)"
# WASM_OPT=false: wasm-opt is optional and not in the default container; the
# Makefile guards it with a leading '-' so its absence is already ignored.
make -C "$WORK/v86" WASM_OPT=false build/v86.wasm build/libv86.js

cp "$WORK/v86/build/libv86.js" "$HERE/libv86.js"
cp "$WORK/v86/build/v86.wasm"  "$HERE/v86.wasm"

# BIOS blobs are unpatched upstream binaries — refresh them from the same commit.
mkdir -p "$HERE/bios"
cp "$WORK/v86/bios/seabios.bin" "$HERE/bios/seabios.bin"
cp "$WORK/v86/bios/vgabios.bin" "$HERE/bios/vgabios.bin"

echo "[v86] wrote:"
for f in libv86.js v86.wasm bios/seabios.bin bios/vgabios.bin; do
    echo "  vendor/v86/$f ($(stat -c%s "$HERE/$f") bytes, sha256 $(sha256sum "$HERE/$f" | cut -c1-16))"
done
echo "[v86] now verify a guest still boots headless in the Machines app."

# Generate the importable factory after the normal build/fetch.
bun "${HERE}/../../scripts/vendor-engine-modules.mjs" v86
