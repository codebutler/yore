#!/bin/bash
# Build the QEMU (wasm) engines + guest images for the Machines qemu backend.
# Everything runs in Docker; by default the artifacts land directly in
# vendor/qemu/ — i.e. a run REFRESHES the committed engine/guest files (never
# hand-edit them; rebuild instead, per the vendoring rules).
#
#   vendor/qemu/build.sh [out-dir]
#
# Covers all three committed targets: x86_64 (the `pc` machine, VGA console)
# plus the aarch64/riscv64 `-M virt` targets (#640). The engine wasm loads
# lazily by URL on first boot of a profile, so committing three engines costs
# repo size only, not base load — that's why these are vendored, not disc-
# packaged (see .claude/rules/vendoring.md § "Vendor engines, don't disc-
# package for size").
#
# See SOURCE.md for provenance and the patch inventory.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST="${1:-$SCRIPT_DIR}"

# One configure/make covers all three softmmu targets (shared objects).
"$SCRIPT_DIR/build-engine.sh" "$DIST" x86_64 aarch64 riscv64

echo "=== x86 guest (busybox + Linux v6.1, VGA console) ==="
# Materialize the optional proxy CA into the guest build context (see
# guest/Dockerfile + build-engine.sh) — empty file when QEMU_BUILD_PROXY_CA is
# unset, making the Dockerfile's trust step a no-op.
cat "${QEMU_BUILD_PROXY_CA:-/dev/null}" > "$SCRIPT_DIR/guest/proxy-ca.crt"
docker build ${DOCKER_BUILD_FLAGS:-} --output=type=local,dest="$DIST" "$SCRIPT_DIR/guest"

# The aarch64/riscv64 `-M virt` guests share one arch-parameterized Dockerfile;
# rename its Image.gz/Image + rootfs.bin per-arch (all three arches share this
# flat dir, so bare names would collide — see qemu-catalog.ts's pack lists).
for arch in aarch64 riscv64; do
  echo "=== $arch guest (busybox + Linux v6.1, virtio-gpu console) ==="
  gdir="$(mktemp -d)"
  docker build ${DOCKER_BUILD_FLAGS:-} --build-arg "GUEST_ARCH=$arch" \
    --output="type=local,dest=$gdir" "$SCRIPT_DIR/guest-virt"
  cp "$gdir/rootfs.bin" "$DIST/rootfs-$arch.bin"
  if [ "$arch" = "aarch64" ]; then
    cp "$gdir/Image.gz" "$DIST/Image-aarch64.gz"
  else
    cp "$gdir/Image" "$DIST/Image-riscv64"
  fi
  rm -rf "$gdir"
done

ls -la "$DIST"
echo "done — vendored artifacts refreshed (commit them per vendor rules)"
