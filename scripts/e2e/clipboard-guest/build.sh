#!/bin/bash
# Build the clipboard-verification guest rootfs (#641, item 4). Outputs
# rootfs-clip.bin next to the committed vendor/qemu/bzImage, which the rootfs
# reuses. Docker only; ~5-15 min (apt + GTK closure). Not a committed artifact
# — scripts/e2e/qemu-clipboard.mjs builds it on demand and serves it locally.
#
#   scripts/e2e/clipboard-guest/build.sh [out-dir]   (default: vendor/qemu/)
#
# In a TLS-intercepting sandbox, pass --network=host and the proxy via
# DOCKER_BUILD_FLAGS / the CA is picked up from /root/.ccr/ca-bundle.crt.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${1:-$DIR/../../../vendor/qemu}"

# The proxy CA is baked in for apt-over-https; an empty file is fine off-sandbox.
if [ -f /root/.ccr/ca-bundle.crt ]; then
  cp /root/.ccr/ca-bundle.crt "$DIR/ca-bundle.crt"
else
  : > "$DIR/ca-bundle.crt"
fi

docker build ${DOCKER_BUILD_FLAGS:-} --output="type=local,dest=$OUT" "$DIR"
rm -f "$DIR/ca-bundle.crt"
echo "built $OUT/rootfs-clip.bin"
ls -l "$OUT/rootfs-clip.bin"
