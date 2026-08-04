#!/usr/bin/env bash
# Rebuild vendor/tcpip.wasm from upstream source with the pc#433 bridge-teardown
# fix. This is a SELF-BUILT wasm artifact (like vendor/doom, vendor/wren): the
# committed vendor/tcpip.wasm is NOT the pristine one shipped in the npm package
# — it is rebuilt here so `stack.interfaces.remove(bridge)` no longer corrupts
# lwIP's MEMP_SYS_TIMEOUT pool. See WASM-PATCH.md for the full story.
#
# `bun patch` canNOT deliver this fix: the leak is C code compiled into
# tcpip.wasm, and bun's patch format does not carry binary files (verified —
# a binary patch reinstalls as the pristine wasm). So the wasm is a committed,
# source-rebuilt artifact and the main `vendor/build.sh` no longer copies the
# pristine wasm out of node_modules (see vendor/tcpip/build.json — the `copy`
# of tcpip.wasm was removed).
#
# Toolchain (NOT in the default dev container — install first, like emscripten
# for doom/wren):
#   sudo apt-get install -y clang lld llvm wasi-libc libclang-rt-18-dev-wasm32
# then run this script from anywhere:
#   bash vendor/tcpip/build-wasm.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"          # vendor/tcpip
OUT="$HERE/../tcpip.wasm"                                      # vendor/tcpip.wasm
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Pin to the exact upstream sources the vendored tcpip@0.4.0 wasm was built from.
UPSTREAM_REPO="https://github.com/chipmk/tcpip.js"
UPSTREAM_REF="cc24c1a"                 # monorepo rev whose packages/tcpip shim
                                       # matches tcpip@0.4.0's ABI (validated by
                                       # js/vnet/tap-pool.test.js against the
                                       # vendored tcpip.mjs@0.4.0).
LWIP_TAG="STABLE-2_2_0_RELEASE"        # same tag the upstream Makefile clones.

echo "[tcpip] cloning upstream shim @ $UPSTREAM_REF"
git clone -q "$UPSTREAM_REPO" "$WORK/tcpip.js"
git -C "$WORK/tcpip.js" checkout -q "$UPSTREAM_REF"
PKG="$WORK/tcpip.js/packages/tcpip"

echo "[tcpip] cloning lwIP $LWIP_TAG"
git clone -q --depth 1 --branch "$LWIP_TAG" https://github.com/lwip-tcpip/lwip "$PKG/lwip"

echo "[tcpip] applying pc#433 bridge-teardown patches"
git -C "$PKG/lwip" apply "$HERE/wasm-patches/0001-lwip-STABLE-2_2_0-bridge-teardown.patch"
git -C "$WORK/tcpip.js" apply "$HERE/wasm-patches/0002-shim-remove_bridge_interface-deinit.patch"
echo "[tcpip] applying pc#714 TUN-forward headroom patch"
git -C "$WORK/tcpip.js" apply "$HERE/wasm-patches/0003-shim-tun-forward-headroom.patch"
echo "[tcpip] applying pc#714 UDP-forward (LWIP_IP_ACCEPT_UDP_PORT) patch"
git -C "$WORK/tcpip.js" apply "$HERE/wasm-patches/0004-lwip-accept-udp-port-dhcp-only.patch"
echo "[tcpip] applying pc#714 forward-checksum (no-offload) patch"
git -C "$PKG/lwip" apply "$HERE/wasm-patches/0005-lwip-forward-checksum-no-offload.patch"
echo "[tcpip] applying IPv6 dual-stack patch"
git -C "$WORK/tcpip.js" apply "$HERE/wasm-patches/0006-lwip-enable-ipv6.patch"
echo "[tcpip] applying IPv6 Router Advertisement sender patch"
git -C "$WORK/tcpip.js" apply "$HERE/wasm-patches/0007-shim-send-router-advertisements.patch"
echo "[tcpip] applying keyed LAN prefix (pc_set_lan6_prefix) patch"
git -C "$WORK/tcpip.js" apply "$HERE/wasm-patches/0008-parameterize-lan6-prefix.patch"
touch "$PKG/lwip/.stamp"   # tell the Makefile lwIP is already cloned+patched

echo "[tcpip] building tcpip.wasm (clang --target=wasm32-wasi)"
# Ubuntu's wasi-libc lives under /usr (headers in /usr/include/wasm32-wasi,
# libs in /usr/lib/wasm32-wasi); clang needs an explicit --sysroot to find them.
make -C "$PKG" CC=clang AR=llvm-ar \
  CFLAGS="-Oz -Wall -std=c11 --target=wasm32-wasi --sysroot=/usr" \
  build >/dev/null

cp "$PKG/tcpip.wasm" "$OUT"
echo "[tcpip] wrote $OUT ($(stat -c%s "$OUT") bytes, sha256 $(sha256sum "$OUT" | cut -c1-16))"
echo "[tcpip] now verify: (cd .. && bun test js/vnet/tap-pool.test.js)"
