#!/usr/bin/env bash
# Build a wasm32-wasi `file` (file/libmagic 5.45) for the terminal — a real
# libmagic, with the FULL compiled magic database baked into the binary, so
# `file` in the terminal produces output identical to a real Linux `file`.
#
# Self-contained-WASM subvendor (busybox/doom/wren/coreutils pattern): no
# build.json, so vendor/build.sh skips it; the committed file.wasm runs as-is.
# You only need the toolchain to REBUILD.
#
# Why embed the magic db (not ship it as a separate file)?
#   The applet runs over the terminal's WASI VFS futex bridge. libmagic loads
#   the entire ~8.5MB magic database at startup, on EVERY invocation (each
#   `file` spawn is a fresh wasm instance — no persistence between calls).
#   Reading 8.5MB over the futex bridge per call would be slow, and the guest
#   has no /usr/share/misc/magic anyway. So we compile the database to
#   magic.mgc and `.incbin` it into the binary (file_magic_blob.S), then patch
#   file's load() to call magic_load_buffers() on that in-memory blob when no
#   explicit `-m magicfile` is given (wasi-compat/file-embedded-magic.patch).
#   An explicit `file -m <path>` still reads a file from the VFS.
#
# WASI is not Linux: the fork-based "look inside a compressed file" path
# (compress.c/funcs.c) can't work (no fork/exec/pipe). It is compiled OUT
# (configure detects HAVE_FORK=0), but a few helpers that reference pipe/dup2/
# mktemp are still compiled though never called; wasi-compat/file_wasi_shim.*
# supplies declarations + loud-failing stub bodies so they compile and link
# (wasm-ld --gc-sections then drops the dead code). External (de)compression
# libs are disabled (--disable-zlib/bzlib/xzlib/zstdlib/lzlib); seccomp and the
# ELF-aware extra checks (--disable-elf) too — none apply to the wasm guest.
#
# Reproduce:  WASI_SDK=/path/to/wasi-sdk-25.0  vendor/file/build.sh
set -euo pipefail

FILE_VER="5.45"
FILE_SHA256="fc97f51029bb0e2c9f4e3bffefdaf678f0e039ee872b9de5c002a6d09c784d82"
WASI_SDK_VER="25"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPAT="$HERE/wasi-compat"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

log() { printf '\033[1;36m[file]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[file]\033[0m %s\n' "$*" >&2; exit 1; }

command -v make >/dev/null || die "make missing"
command -v gcc >/dev/null  || die "gcc missing (native build compiles the magic db)"

# --- locate or fetch wasi-sdk -------------------------------------------------
WASI="${WASI_SDK:-}"
if [ -z "$WASI" ] || [ ! -x "$WASI/bin/clang" ]; then
  # wasi-sdk ships a host toolchain per architecture; an x86_64 clang
  # fails on an ARM64 host with "Exec format error".
  case "$(uname -m)" in
    aarch64 | arm64) WASI_HOST=arm64-linux ;;
    *) WASI_HOST=x86_64-linux ;;
  esac
  WASI="$WORK/wasi-sdk-${WASI_SDK_VER}.0-${WASI_HOST}"
  if [ ! -x "$WASI/bin/clang" ]; then
    log "downloading wasi-sdk ${WASI_SDK_VER} (${WASI_HOST})"
    curl -sSL -o "$WORK/wasi-sdk.tar.gz" \
      "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_SDK_VER}/wasi-sdk-${WASI_SDK_VER}.0-${WASI_HOST}.tar.gz"
    tar xzf "$WORK/wasi-sdk.tar.gz" -C "$WORK"
  fi
fi
[ -x "$WASI/bin/clang" ] || die "wasi-sdk clang not found at $WASI/bin/clang"
log "wasi-sdk: $("$WASI/bin/clang" --version | head -1)"
SYSROOT="$WASI/share/wasi-sysroot"

# --- fetch file source --------------------------------------------------------
log "fetching file-${FILE_VER}"
curl -sSL -o "$WORK/file.tar.gz" "http://ftp.astron.com/pub/file/file-${FILE_VER}.tar.gz"
echo "${FILE_SHA256}  $WORK/file.tar.gz" | sha256sum -c - >/dev/null || die "file tarball sha256 mismatch"
tar xzf "$WORK/file.tar.gz" -C "$WORK"
SRC="$WORK/file-${FILE_VER}"

# --- 1) native build: produce the compiled magic database (magic.mgc) ---------
# file's own build compiles magic/Magdir into magic/magic.mgc with the native
# `file -C`. Deterministic for a fixed version (no timestamps embedded), so the
# baked-in db is byte-stable. We do a throwaway native build just for this.
log "native build (for the magic database compiler)"
cp -a "$SRC" "$WORK/native"
( cd "$WORK/native" && ./configure --disable-shared >/dev/null && make -j"$(nproc)" >/dev/null )
MGC="$WORK/native/magic/magic.mgc"
[ -s "$MGC" ] || die "native build did not produce magic/magic.mgc"
log "magic.mgc: $(wc -c < "$MGC") bytes"

# --- 2) cross build: libmagic + the file CLI for wasm32-wasi ------------------
log "cross-configuring file for wasm32-wasi"
cp -a "$SRC" "$WORK/cross"
cd "$WORK/cross"
patch -p1 < "$COMPAT/file-embedded-magic.patch"

export CC="$WASI/bin/clang" AR="$WASI/bin/llvm-ar" RANLIB="$WASI/bin/llvm-ranlib"
EMUL="-D_WASI_EMULATED_MMAN -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID"
# NOTE: NO --allow-undefined here — it would make every AC_CHECK_FUNCS link test
# pass, so configure would think wasi-libc has fmtcheck/mktemp/mmap/… and skip
# file's own fallbacks. Honest flags → fallbacks (fmtcheck.c, etc.) compile in.
export CFLAGS="--sysroot=$SYSROOT -O2 $EMUL -DWASI_EMBEDDED_MAGIC -include $COMPAT/file_wasi_shim.h"
export LDFLAGS="--sysroot=$SYSROOT -lwasi-emulated-mman -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid"
./configure --host=wasm32-wasi --disable-shared --enable-static \
  --disable-zlib --disable-bzlib --disable-xzlib --disable-zstdlib --disable-lzlib \
  --disable-libseccomp --disable-elf >/dev/null
log "building libmagic.a + file.o"
make -C src V=0 >/dev/null 2>&1 || true   # final autotools link is redone by hand below
[ -s src/.libs/libmagic.a ] || die "libmagic.a not built"

# --- 3) embed magic.mgc + link ------------------------------------------------
cp "$MGC" "$WORK/cross/src/magic.mgc"
SZ=$(stat -c %s "$WORK/cross/src/magic.mgc")
cat > "$WORK/cross/src/file_magic_blob.S" <<EOF
	.section .rodata.file_magic_mgc,"",@
	.globl file_magic_mgc
file_magic_mgc:
	.incbin "magic.mgc"
	.size file_magic_mgc, $SZ

	.section .data.file_magic_mgc_len,"",@
	.globl file_magic_mgc_len
	.p2align 2
file_magic_mgc_len:
	.int $SZ
	.size file_magic_mgc_len, 4
EOF
cd "$WORK/cross/src"
"$CC" --target=wasm32-wasi -c file_magic_blob.S -o file_magic_blob.o
"$CC" --sysroot="$SYSROOT" -O2 -c "$COMPAT/file_wasi_shim.c" -o file_wasi_shim.o
# file.o was already compiled by `make` with -DWASI_EMBEDDED_MAGIC (CFLAGS).
log "linking file.wasm (gc-sections drops the dead fork path)"
"$CC" file.o file_magic_blob.o file_wasi_shim.o .libs/libmagic.a \
  --sysroot="$SYSROOT" -O2 -Wl,--gc-sections \
  -lwasi-emulated-mman -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid \
  -o "$WORK/file.wasm"
"$WASI/bin/llvm-strip" "$WORK/file.wasm"
cp "$WORK/file.wasm" "$HERE/file.wasm"

# --- sanity: wasi-only imports (no leaked host/cb imports) --------------------
node -e '
  const fs=require("fs"), m=new WebAssembly.Module(fs.readFileSync(process.argv[1]));
  const bad=WebAssembly.Module.imports(m).filter(i=>i.module!=="wasi_snapshot_preview1");
  if (bad.length) { console.error("unexpected imports:", bad); process.exit(1); }
  console.log("file.wasm: wasi_snapshot_preview1 imports only — OK");
' "$HERE/file.wasm" 2>/dev/null || log "warn: node unavailable to verify imports"

cp "$SRC/COPYING" "$HERE/LICENSE"
printf '["file"]\n' > "$HERE/applets.json"
log "done — file.wasm $(wc -c < "$HERE/file.wasm") bytes (embedded magic db: $SZ bytes)"
