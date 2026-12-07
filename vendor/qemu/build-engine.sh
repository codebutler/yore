#!/bin/bash
# Build one or more QEMU (wasm) system-emulator targets for the Machines qemu
# backend (#640). Invoked by build.sh with all three committed arches; kept as
# a separate entrypoint so a single arch can be rebuilt in isolation.
#
#   vendor/qemu/build-engine.sh <out-dir> <arch> [arch...]
#
# arch ∈ x86_64 | aarch64 | riscv64 (a single configure covers all requested
# targets — common objects are shared, so building two arches is far cheaper
# than two full builds). Per-arch firmware from the QEMU tree is copied
# alongside the engine (x86_64: SeaBIOS/VGA roms; riscv64: OpenSBI; aarch64:
# none — the virt machine direct-boots -kernel without firmware).
#
# See SOURCE.md for provenance and the patch inventory.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST="${1:?usage: build-engine.sh <out-dir> <arch> [arch...]}"
shift
ARCHES=("$@")
[ "${#ARCHES[@]}" -ge 1 ] || {
  echo "usage: build-engine.sh <out-dir> <arch> [arch...]" >&2
  exit 2
}
WORK="${QEMU_WASM_WORK:-$(mktemp -d)}"
QEMU_REPO="https://github.com/codebutler/qemu-wasm.git"
# Pinned fork commit (QEMU 8.2.0 + wasm TCG batched JIT, x86-64 lookup cache,
# and bounded wasmTable slot recycling, forked from ktock/qemu-wasm@0ef7b4e2).
QEMU_COMMIT="3719ea9069066b7a93faa8c3c8bd2d36cfb7acd0"
IMAGE="qemu-wasm-buildenv"
CONTAINER="build-qemu-wasm-pc-$(
  IFS=-
  echo "${ARCHES[*]}"
)"

TARGET_LIST="$(
  IFS=,
  printf '%s' "${ARCHES[*]/%/-softmmu}"
)"

mkdir -p "$DIST"

# Optional TLS-intercepting-proxy CA (see buildenv.Dockerfile): materialize it
# into the image build context for the Dockerfile's COPY — an empty file (var
# unset) makes the whole trust step a no-op.
cat "${QEMU_BUILD_PROXY_CA:-/dev/null}" > "$SCRIPT_DIR/proxy-ca.crt"

echo "=== 1/4 toolchain image (emsdk + glib/pixman/pcre2 cross-built) ==="
# DOCKER_BUILD_FLAGS: extra flags for every docker build (e.g. --network=host
# in sandboxes whose dockerd runs with --iptables=false).
docker build ${DOCKER_BUILD_FLAGS:-} -t "$IMAGE" -f "$SCRIPT_DIR/buildenv.Dockerfile" "$SCRIPT_DIR"

echo "=== 2/4 qemu-wasm source @ $QEMU_COMMIT + pc patches ==="
if [ ! -d "$WORK/qemu-wasm/.git" ]; then
  git clone "$QEMU_REPO" "$WORK/qemu-wasm"
fi
git -C "$WORK/qemu-wasm" checkout "$QEMU_COMMIT"
git -C "$WORK/qemu-wasm" apply --check "$SCRIPT_DIR/wasm-display.patch" 2>/dev/null &&
  git -C "$WORK/qemu-wasm" apply "$SCRIPT_DIR/wasm-display.patch" ||
  echo "(display patch already applied)"
# wasm audio backend (#727): audio/wasm.c (new -audiodev wasm) + the qapi enum
# entry that lets the CLI parser accept driver=wasm. Kept as its own patch so
# it can be regenerated without touching the hand-authored display patch.
git -C "$WORK/qemu-wasm" apply --check "$SCRIPT_DIR/wasm-audio.patch" 2>/dev/null &&
  git -C "$WORK/qemu-wasm" apply "$SCRIPT_DIR/wasm-audio.patch" ||
  echo "(audio patch already applied)"

# virtio-vsock-wasm.c registration (#644). The wasm-display.patch adds the
# SOURCE file (a clean new-file hunk), but its meson wiring is appended here
# rather than as a context hunk in hw/virtio/meson.build — we can't author a
# reliably-applying context hunk for that file from outside a checkout, and a
# single bad hunk would make `git apply` reject the WHOLE patch (silently
# dropping the display backend too). `specific_ss` is the top-level source set
# every hw/*/meson.build receives; CONFIG_VIRTIO_PCI gates the pci proxy's
# symbols (and implies CONFIG_VIRTIO). Idempotent.
VIRTIO_MESON="$WORK/qemu-wasm/hw/virtio/meson.build"
if ! grep -q 'virtio-vsock-wasm.c' "$VIRTIO_MESON"; then
  cat >>"$VIRTIO_MESON" <<'MESON'

# virtio-vsock over the wasm ring seam (pc #644) — wasm target only.
if cpu == 'wasm32'
  specific_ss.add(when: 'CONFIG_VIRTIO_PCI', if_true: files('virtio-vsock-wasm.c'))
endif
MESON
fi

# wasm audio backend registration (#727). Same rationale as the vsock meson
# append above — the wasm-display.patch adds audio/wasm.c as a clean new-file
# hunk, but its meson wiring goes here rather than as a fragile context hunk in
# audio/meson.build. `system_ss` is the list noaudio/wavaudio join
# unconditionally; the cpu guard keeps it wasm-only. Idempotent.
AUDIO_MESON="$WORK/qemu-wasm/audio/meson.build"
if ! grep -q "'wasm.c'" "$AUDIO_MESON"; then
  cat >>"$AUDIO_MESON" <<'MESON'

# Emscripten ring audio backend (pc #727) — wasm target only.
if cpu == 'wasm32'
  system_ss.add(files('wasm.c'))
endif
MESON
fi

# meson wrap subprojects can't git-init inside the read-only bind mount, so
# fetch them on the host at the wrap-pinned revisions (+ packagefiles overlay).
fetch_subproject() {
  local name="$1"
  local dir="$WORK/qemu-wasm/subprojects/$name"
  [ -d "$dir" ] && return 0
  local wrap="$WORK/qemu-wasm/subprojects/$name.wrap"
  local url rev
  url=$(sed -n 's/^url = //p' "$wrap")
  rev=$(sed -n 's/^revision = //p' "$wrap")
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

echo "=== 3/4 configure + make ($TARGET_LIST) ==="
docker rm -f "$CONTAINER" 2>/dev/null || true
docker run --rm -d --name "$CONTAINER" -v "$WORK/qemu-wasm:/qemu:ro" "$IMAGE"
trap 'docker rm -f "$CONTAINER" >/dev/null 2>&1 || true' EXIT

# ktock's documented flags (README) minus xterm-pty (we drive a graphical
# console through the -display wasm patch, not a stdio pty) plus:
#   ccall in EXPORTED_RUNTIME_METHODS (the backend resolves QKeyCode names)
#   -g0 (no DWARF; the artifact ships to users)
EXTRA_CFLAGS="-O3 -g0 -Wno-error=unused-command-line-argument -matomics -mbulk-memory -DNDEBUG -DG_DISABLE_ASSERT -D_GNU_SOURCE -sASYNCIFY=1 -pthread -sPROXY_TO_PTHREAD=1 -sFORCE_FILESYSTEM -sALLOW_TABLE_GROWTH -sTOTAL_MEMORY=2300MB -sWASM_BIGINT -sMALLOC=mimalloc -sEXPORT_ES6=1 -sASYNCIFY_IMPORTS=ffi_call_js"
# --enable-spice-protocol turns on the stock qemu-vdagent chardev (ui/vdagent.c
# — the guest clipboard transport); spice-protocol is header-only, baked into
# $TARGET by buildenv.Dockerfile. pc's clipboard peer is in the ui/wasm.c patch.
docker exec "$CONTAINER" bash -c "emconfigure /qemu/configure --static --target-list=$TARGET_LIST --cpu=wasm32 --cross-prefix= \
  --without-default-features --enable-system --with-coroutine=fiber --enable-virtfs --enable-spice-protocol \
  --extra-cflags='$EXTRA_CFLAGS' --extra-cxxflags='$EXTRA_CFLAGS' \
  --extra-ldflags='-sEXPORTED_RUNTIME_METHODS=getTempRet0,setTempRet0,addFunction,removeFunction,ccall,TTY,FS'"
for arch in "${ARCHES[@]}"; do
  docker exec "$CONTAINER" bash -c "emmake make -j\$(nproc) qemu-system-$arch"
done

echo "=== 4/4 artifacts + firmware ==="
for arch in "${ARCHES[@]}"; do
  docker cp "$CONTAINER:/build/qemu-system-$arch" "$DIST/qemu-system-$arch.js"
  docker cp "$CONTAINER:/build/qemu-system-$arch.wasm" "$DIST/qemu-system-$arch.wasm"
  docker cp "$CONTAINER:/build/qemu-system-$arch.worker.js" "$DIST/qemu-system-$arch.worker.js"
  node "$SCRIPT_DIR/patch-es6-glue.mjs" "$DIST/qemu-system-$arch.js"
  case "$arch" in
    x86_64)
      for f in bios-256k.bin vgabios-stdvga.bin kvmvapic.bin linuxboot_dma.bin; do
        cp "$WORK/qemu-wasm/pc-bios/$f" "$DIST/"
      done
      ;;
    riscv64)
      cp "$WORK/qemu-wasm/pc-bios/opensbi-riscv64-generic-fw_dynamic.bin" "$DIST/"
      ;;
    aarch64) ;; # virt direct-boots -kernel; no firmware needed
  esac
done

ls -la "$DIST"
echo "done — engine artifacts for: ${ARCHES[*]}"
