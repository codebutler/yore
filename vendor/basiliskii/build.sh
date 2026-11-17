#!/usr/bin/env bash
# Rebuild Basilisk II Wasm into vendor/basiliskii/{BasiliskII.mjs,BasiliskII.wasm}.
#
# Upstream: mihaip/macemu @ infinite-mac-kanjitalk755 (Wasm port of
# kanjitalk755/macemu). Recipe mirrors Infinite Mac's Docker flow:
#   cd BasiliskII/src/Unix && ./_embootstrap.sh && ./_emconfigure.sh && make
#
# Requires Docker. The toolchain image is ./Dockerfile (Ubuntu 24.04 +
# emsdk 4.0.22 + the gmp/mpfr the engine links, i.e. Infinite Mac's
# Dockerfile minus Rust), tagged pc-macemu-emsdk:4.0.22 and built once.
# Rebuild, never hand-edit, the output.
#
#   bash vendor/basiliskii/build.sh            # build into vendor/basiliskii
#   MACEMU_SRC=/path/to/macemu bash build.sh   # use a local clone at the pin
set -euo pipefail
PIN=b8f4eb889d507551b57090c48f41c8de1db73ed8
IMAGE=pc-macemu-emsdk:4.0.22
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [[ -n "${MACEMU_SRC:-}" ]]; then
  git clone --quiet "$MACEMU_SRC" "$WORK/macemu"
else
  git clone --quiet https://github.com/mihaip/macemu.git "$WORK/macemu"
fi
git -C "$WORK/macemu" -c advice.detachedHead=false checkout --quiet "$PIN"

# Machines patches (SOURCE.md): 0001 forwards all unicast destinations to
# JS/vnet; 0002 reports an empty ExtFS fork's physical length as 0; 0003 lets
# the host supply the machine's Ethernet address.
for p in "$HERE"/patches/*.patch; do
  [[ -f "$p" ]] || continue
  echo "Applying $(basename "$p")" >&2
  git -C "$WORK/macemu" apply "$p"
done

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  ctx="$WORK/docker"
  mkdir -p "$ctx"
  cp "$HERE/Dockerfile" "$ctx/Dockerfile"
  cp "$WORK/macemu/BasiliskII/src/Unix/_em_build_mpfr.sh" "$ctx/_em_build_mpfr.sh"
  docker build -t "$IMAGE" "$ctx"
fi

docker run --rm -v "$WORK/macemu:/macemu" -w /macemu/BasiliskII/src/Unix "$IMAGE" \
  bash -c 'source /emsdk/emsdk_env.sh >/dev/null && ./_embootstrap.sh && ./_emconfigure.sh && make -j"$(nproc)"'

# The link step names the glue `BasiliskII` (no extension) beside
# BasiliskII.wasm; older trees emitted BasiliskII.js.
unix="$WORK/macemu/BasiliskII/src/Unix"
out_js=$(find "$unix" -maxdepth 1 -type f \( -name 'BasiliskII' -o -name 'BasiliskII.js' \) | head -1)
out_wasm=$(find "$unix" -maxdepth 1 -type f -name 'BasiliskII.wasm' | head -1)
if [[ -z "$out_js" || -z "$out_wasm" ]]; then
  echo "build produced no BasiliskII.{js,wasm}" >&2
  exit 1
fi
cp "$out_js" "$HERE/BasiliskII.mjs"
cp "$out_wasm" "$HERE/BasiliskII.wasm"
shasum -a 256 "$HERE/BasiliskII.mjs" "$HERE/BasiliskII.wasm"
echo "Built: $HERE/BasiliskII.mjs + BasiliskII.wasm"
