#!/bin/bash
# Build the QEMU (wasm) engine + guest image for the Machines qemu backend
# (#428-C). Everything runs in Docker; by default the artifacts land directly
# in vendor/qemu/ — i.e. a run REFRESHES the committed engine/guest files
# (never hand-edit them; rebuild instead, per the vendoring rules).
#
#   vendor/qemu/build.sh [out-dir]
#
# See SOURCE.md for provenance and the patch inventory.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST="${1:-$SCRIPT_DIR}"
WORK="${QEMU_WASM_WORK:-$(mktemp -d)}"
QEMU_REPO="https://github.com/ktock/qemu-wasm.git"
# Pinned fork commit (QEMU 8.2.0 + the wasm TCG backend). Bump deliberately.
QEMU_COMMIT="0ef7b4e2814b231705d8371dd7997f5b72e70baf"
IMAGE="qemu-wasm-buildenv"
CONTAINER="build-qemu-wasm-pc"

mkdir -p "$DIST"

echo "=== 1/5 toolchain image (emsdk + glib/pixman/pcre2 cross-built) ==="
docker build -t "$IMAGE" -f "$SCRIPT_DIR/buildenv.Dockerfile" "$SCRIPT_DIR"

echo "=== 2/5 qemu-wasm source @ $QEMU_COMMIT + pc patches ==="
if [ ! -d "$WORK/qemu-wasm/.git" ]; then
  git clone "$QEMU_REPO" "$WORK/qemu-wasm"
fi
git -C "$WORK/qemu-wasm" checkout "$QEMU_COMMIT"
git -C "$WORK/qemu-wasm" apply --check "$SCRIPT_DIR/wasm-display.patch" 2>/dev/null &&
  git -C "$WORK/qemu-wasm" apply "$SCRIPT_DIR/wasm-display.patch" ||
  echo "(patch already applied)"

# meson wrap subprojects can't git-init inside the read-only bind mount, so
# fetch them on the host at the wrap-pinned revisions (+ packagefiles overlay).
fetch_subproject() {
  local name="$1"
  local dir="$WORK/qemu-wasm/subprojects/$name"
  [ -d "$dir" ] && return 0
  local wrap="$WORK/qemu-wasm/subprojects/$name.wrap"
  local url rev
  url=$(grep -oP 'url = \K.*' "$wrap")
  rev=$(grep -oP 'revision = \K.*' "$wrap")
  git clone "$url" "$dir"
  git -C "$dir" checkout "$rev"
  if [ -d "$WORK/qemu-wasm/subprojects/packagefiles/$name" ]; then
    cp -r "$WORK/qemu-wasm/subprojects/packagefiles/$name/." "$dir/"
  fi
}
fetch_subproject dtc
fetch_subproject keycodemapdb
fetch_subproject berkeley-softfloat-3
fetch_subproject berkeley-testfloat-3

echo "=== 3/5 configure + make (x86_64-softmmu) ==="
docker rm -f "$CONTAINER" 2>/dev/null || true
docker run --rm -d --name "$CONTAINER" -v "$WORK/qemu-wasm:/qemu:ro" "$IMAGE"
trap 'docker rm -f "$CONTAINER" >/dev/null 2>&1 || true' EXIT

# ktock's documented flags (README) minus xterm-pty (we drive a graphical
# console through the -display wasm patch, not a stdio pty) plus:
#   ccall in EXPORTED_RUNTIME_METHODS (the backend resolves QKeyCode names)
#   -g0 (no DWARF; the artifact is committed to the repo)
EXTRA_CFLAGS="-O3 -g0 -Wno-error=unused-command-line-argument -matomics -mbulk-memory -DNDEBUG -DG_DISABLE_ASSERT -D_GNU_SOURCE -sASYNCIFY=1 -pthread -sPROXY_TO_PTHREAD=1 -sFORCE_FILESYSTEM -sALLOW_TABLE_GROWTH -sTOTAL_MEMORY=2300MB -sWASM_BIGINT -sMALLOC=mimalloc -sEXPORT_ES6=1 -sASYNCIFY_IMPORTS=ffi_call_js"
# --enable-spice-protocol turns on the stock qemu-vdagent chardev (ui/vdagent.c
# — the guest clipboard transport); spice-protocol is header-only, baked into
# $TARGET by buildenv.Dockerfile. pc's clipboard peer is in the ui/wasm.c patch.
docker exec "$CONTAINER" bash -c "emconfigure /qemu/configure --static --target-list=x86_64-softmmu --cpu=wasm32 --cross-prefix= \
  --without-default-features --enable-system --with-coroutine=fiber --enable-virtfs --enable-spice-protocol \
  --extra-cflags='$EXTRA_CFLAGS' --extra-cxxflags='$EXTRA_CFLAGS' \
  --extra-ldflags='-sEXPORTED_RUNTIME_METHODS=getTempRet0,setTempRet0,addFunction,removeFunction,ccall,TTY,FS'"
docker exec "$CONTAINER" bash -c "emmake make -j\$(nproc) qemu-system-x86_64"

docker cp "$CONTAINER:/build/qemu-system-x86_64" "$DIST/qemu-system-x86_64.js"
docker cp "$CONTAINER:/build/qemu-system-x86_64.wasm" "$DIST/qemu-system-x86_64.wasm"
docker cp "$CONTAINER:/build/qemu-system-x86_64.worker.js" "$DIST/qemu-system-x86_64.worker.js"
node "$SCRIPT_DIR/patch-es6-glue.mjs" "$DIST/qemu-system-x86_64.js"

echo "=== 4/5 BIOS roms ==="
for f in bios-256k.bin vgabios-stdvga.bin kvmvapic.bin linuxboot_dma.bin; do
  cp "$WORK/qemu-wasm/pc-bios/$f" "$DIST/"
done

echo "=== 5/5 guest image (busybox + Linux v6.1, VGA console) ==="
docker build --output=type=local,dest="$DIST" "$SCRIPT_DIR/guest"

ls -la "$DIST"
echo "done — vendored artifacts refreshed (commit them per vendor rules)"
