#!/bin/bash
# Build the TinyEMU (RISC-V) wasm engine for the Machines `tinyemu` backend.
#
#   vendor/tinyemu/build.sh [out-dir]
#
# Fetches the pinned upstream TinyEMU source, drops pc's emscripten entry
# (src/pcemu.c + src/pclib.js) over it, and compiles the riscv64 machine to a
# self-contained ES6-module wasm factory. By default the artifacts land in
# vendor/tinyemu/ — i.e. a run REFRESHES the committed engine files (never
# hand-edit them; rebuild instead, per the vendoring rules).
#
# Needs emscripten (`emcc` on PATH, or $EMSDK set so this script can source
# emsdk_env.sh) — NOT installed in the default dev container / cloud sessions.
# Install it first, e.g.:
#   git clone https://github.com/emscripten-core/emsdk && cd emsdk \
#     && ./emsdk install 3.1.74 && ./emsdk activate 3.1.74
#   EMSDK=$PWD vendor/tinyemu/build.sh
#
# The guest image (bios/kernel/rootfs) is fetched + committed separately by
# fetch-guest.sh — see SOURCE.md.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST="${1:-$SCRIPT_DIR}"

# Pinned upstream (bellard.org/tinyemu). MIT-licensed.
TINYEMU_URL="https://bellard.org/tinyemu/tinyemu-2019-12-21.tar.gz"
TINYEMU_SHA256="be8351f2121819b3172fcedce5cb1826fa12c87da1b7ed98f269d3e802a05555"

if ! command -v emcc >/dev/null 2>&1; then
  if [ -n "${EMSDK:-}" ] && [ -f "$EMSDK/emsdk_env.sh" ]; then
    # shellcheck disable=SC1091
    source "$EMSDK/emsdk_env.sh"
  fi
fi
command -v emcc >/dev/null 2>&1 || { echo "emcc not found (install emscripten / set \$EMSDK)"; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "=== fetch TinyEMU source ==="
curl -sSL -o "$WORK/tinyemu.tar.gz" "$TINYEMU_URL"
echo "$TINYEMU_SHA256  $WORK/tinyemu.tar.gz" | sha256sum -c -
mkdir -p "$WORK/src"
tar xzf "$WORK/tinyemu.tar.gz" -C "$WORK/src" --strip-components=1

# Drop pc's entry point + JS library over the upstream tree.
cp "$SCRIPT_DIR/src/pcemu.c" "$WORK/src/pcemu.c"
cp "$SCRIPT_DIR/src/pclib.js" "$WORK/src/pclib.js"

cd "$WORK/src"

# pc (#658): raw 9P proxy mode in virtio.c — the native virtio-9p → pc VFS
# bridge (NULL-FSDevice passthrough + the pc_9p_reply/pc_9p_proxy_detach
# exports). See src/virtio-9p-proxy.patch.
patch -p1 < "$SCRIPT_DIR/src/virtio-9p-proxy.patch"

CFLAGS="-O2 -Wall -Wno-unused-variable -Wno-format -D_FILE_OFFSET_BITS=64 -D_LARGEFILE_SOURCE -fno-strict-aliasing -DMAX_XLEN=64 -DCONFIG_RISCV_MAX_XLEN=64"

# Sources: pc's entry + the riscv64 machine + support (no fs_net/fs_wget/
# block_net/slirp — pc boots from a vendored MEMFS block device, no runtime
# HTTP; no jsemu.c — replaced by pcemu.c).
SRCS="pcemu.c cutils.c virtio.c fs.c fs_disk.c fs_utils.c simplefb.c json.c \
      iomem.c aes.c sha256.c softfp.c pci.c riscv_machine.c machine.c"

echo "=== compile objects ==="
OBJS=""
for s in $SRCS; do
  o="${s%.c}.o"
  emcc $CFLAGS -c -o "$o" "$s"
  OBJS="$OBJS $o"
done
# riscv_cpu.c is XLEN-specialized (64-bit target).
emcc $CFLAGS -c -o riscv_cpu64.o riscv_cpu.c
OBJS="$OBJS riscv_cpu64.o"

echo "=== link wasm ==="
emcc -O3 --closure 0 \
  -s MODULARIZE=1 -s EXPORT_ES6=1 -s EXPORT_NAME=createTinyEmu \
  -s ENVIRONMENT=worker \
  -s FORCE_FILESYSTEM=1 \
  -s ALLOW_MEMORY_GROWTH=1 -s INITIAL_MEMORY=67108864 \
  -s "EXPORTED_RUNTIME_METHODS=['ccall','cwrap','FS']" \
  -s "EXPORTED_FUNCTIONS=['_pc_vm_start','_pc_vm_pause','_pc_vm_resume','_pc_vm_reset','_pc_console_queue','_pc_console_resize','_pc_net_rx','_pc_9p_reply','_pc_disk_dirty_count','_pc_disk_export_dirties','_pc_disk_apply_dirty','_malloc','_free']" \
  --js-library pclib.js \
  -o tinyemu-riscv64.mjs $OBJS

cp tinyemu-riscv64.mjs tinyemu-riscv64.wasm "$DIST/"
ls -la "$DIST"/tinyemu-riscv64.*
echo "done — engine refreshed (commit it per vendor rules)"
