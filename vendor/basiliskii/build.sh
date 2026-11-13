#!/usr/bin/env bash
# Rebuild Basilisk II Wasm into vendor/basiliskii/{BasiliskII.mjs,BasiliskII.wasm}.
#
# Upstream: mihaip/macemu @ infinite-mac-kanjitalk755 (Wasm port of
# kanjitalk755/macemu). Recipe mirrors Infinite Mac's Docker flow:
#   cd BasiliskII/src/Unix && ./_embootstrap.sh && ./_emconfigure.sh && make
#
# Requires Docker. Rebuild, never hand-edit, the output. The committed binary
# was imported from mihaip/infinite-mac's emscripten/ tree (see SOURCE.md);
# this script regenerates from macemu source.
set -euo pipefail
PIN=b8f4eb889d507551b57090c48f41c8de1db73ed8
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

git clone https://github.com/mihaip/macemu.git "$WORK/macemu"
git -C "$WORK/macemu" checkout "$PIN"

# Machines patches: 0001 forwards all unicast destinations to JS/vnet; 0002
# reports an empty ExtFS fork's physical length as 0 (SOURCE.md).
PATCH_DIR="$HERE/patches"
if [[ -d "$PATCH_DIR" ]]; then
  for p in "$PATCH_DIR"/*.patch; do
    [[ -f "$p" ]] || continue
    echo "Applying $(basename "$p")" >&2
    git -C "$WORK/macemu" apply "$p"
  done
fi

# Infinite Mac builds inside a Docker image that has emsdk + deps. Prefer that
# when available; fall back to a host emscripten toolchain (emsdk 4.0.22 matches
# Infinite Mac's Dockerfile; also needs `_em_build_mpfr.sh` → /emlibs).
if command -v docker >/dev/null 2>&1; then
  # Clone Infinite Mac just for the Dockerfile (pinned loosely — only the
  # container toolchain matters; the engine source is macemu above).
  git clone --depth 1 https://github.com/mihaip/infinite-mac.git "$WORK/infinite-mac"
  docker build -t macemu_emsdk "$WORK/infinite-mac"
  docker run --rm -v "$WORK/macemu:/macemu" -w /macemu/BasiliskII/src/Unix \
    macemu_emsdk bash -lc './_embootstrap.sh && ./_emconfigure.sh && make -j$(nproc)'
else
  echo "docker not found; using host emscripten (emmake on PATH)" >&2
  cd "$WORK/macemu/BasiliskII/src/Unix"
  ./_embootstrap.sh
  ./_emconfigure.sh
  emmake make -j"$(nproc)"
fi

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
echo "Built: $HERE/BasiliskII.mjs + BasiliskII.wasm"
