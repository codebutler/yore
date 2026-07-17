#!/bin/bash
# Build the QEMU (wasm) engine + guest image for the Machines qemu backend
# (#428-C). Everything runs in Docker; by default the artifacts land directly
# in vendor/qemu/ — i.e. a run REFRESHES the committed engine/guest files
# (never hand-edit them; rebuild instead, per the vendoring rules).
#
#   vendor/qemu/build.sh [out-dir]
#
# This covers the COMMITTED x86_64 target only. The aarch64/riscv64 engines
# (#640) are disc-packaged, not committed — scripts/build-qemu-arch-disc.mjs
# builds those via the same build-engine.sh.
#
# See SOURCE.md for provenance and the patch inventory.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST="${1:-$SCRIPT_DIR}"

"$SCRIPT_DIR/build-engine.sh" "$DIST" x86_64

echo "=== guest image (busybox + Linux v6.1, VGA console) ==="
docker build ${DOCKER_BUILD_FLAGS:-} --output=type=local,dest="$DIST" "$SCRIPT_DIR/guest"

ls -la "$DIST"
echo "done — vendored artifacts refreshed (commit them per vendor rules)"
