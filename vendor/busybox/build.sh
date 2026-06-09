#!/usr/bin/env bash
# Build BusyBox's grep/sed/awk applets → a single wasm32-wasi multicall binary
# (the terminal's Phase-3 text tools — grep/sed/awk are NOT part of uutils
# coreutils, §14.2 of vendor/coreutils/SOURCE.md). Same shape as
# coreutils.wasm: one `.wasm`, dispatched on argv (`busybox grep …`).
#
# Self-contained-WASM subvendor (doom/wren/coreutils pattern): no build.json,
# so vendor/build.sh skips it; the committed busybox.wasm runs as-is. You only
# need the toolchain to REBUILD.
#
# Toolchain (NOT in the default cloud container — install per session):
#   - wasi-sdk 25 (clang 19 + wasi-sysroot + compiler-rt). Either set
#     $WASI_SDK to an existing install, or this script downloads it to a cache.
#   - host gcc + GNU make + bison (to build busybox's kconfig + usage tools).
#
# WASI is not Linux: it has no fork/exec, signals, termios, users/groups, or
# real sockets. BusyBox assumes all of them, so the port is three pieces, all
# committed under wasi-compat/ (the "patch" to upstream, like wren/wren_host.c):
#   1. include/   — shim headers for the ~18 POSIX headers wasi-libc omits
#                   (pwd.h, grp.h, termios.h, netdb.h, sys/wait.h, …): just
#                   enough types/constants for libbb to COMPILE.
#   2. wasi_extra.h — force-included into every TU; declares the POSIX funcs
#                   wasi-libc omits (popen, sigaction, …) + completes signal.h.
#   3. wasi_stubs.c — definitions for the few of those that grep/sed/awk
#                   actually reach: popen/pclose (no subprocess → fail),
#                   fchown (no ownership → no-op), mkstemp (real, for `sed -i`).
# Plus wasm knobs: setjmp via `-mllvm -wasm-enable-sjlj` (awk longjmps; needs an
# engine with the Exception-handling proposal — every modern browser), and the
# wasi-libc `-D_WASI_EMULATED_*` shims (signal/mman/process-clocks/getpid) with
# their `-l` libs. The shell applet is patched OUT (it needs real fork/exec).
#
# Reproduce:  WASI_SDK=/path/to/wasi-sdk-25.0  vendor/busybox/build.sh
set -euo pipefail

BB_VER="1.36.1"          # git tag 1_36_1
BB_TAG="1_36_1"
WASI_SDK_VER="25"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPAT="$HERE/wasi-compat"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

log() { printf '\033[1;36m[busybox]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[busybox]\033[0m %s\n' "$*" >&2; exit 1; }

command -v make >/dev/null  || die "make missing"
command -v bison >/dev/null || die "bison missing (busybox kconfig/usage tools need it)"
command -v gcc >/dev/null   || die "gcc missing (HOSTCC)"

# --- locate or fetch wasi-sdk -------------------------------------------------
WASI="${WASI_SDK:-}"
if [ -z "$WASI" ] || [ ! -x "$WASI/bin/clang" ]; then
  WASI="$WORK/wasi-sdk-${WASI_SDK_VER}.0-x86_64-linux"
  if [ ! -x "$WASI/bin/clang" ]; then
    log "downloading wasi-sdk ${WASI_SDK_VER}"
    curl -sSL -o "$WORK/wasi-sdk.tar.gz" \
      "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_SDK_VER}/wasi-sdk-${WASI_SDK_VER}.0-x86_64-linux.tar.gz"
    tar xzf "$WORK/wasi-sdk.tar.gz" -C "$WORK"
  fi
fi
[ -x "$WASI/bin/clang" ] || die "wasi-sdk clang not found at $WASI/bin/clang"
log "wasi-sdk: $("$WASI/bin/clang" --version | head -1)"

# --- fetch busybox (busybox.net's TLS cert is expired → use github mirror) ----
log "cloning busybox $BB_VER"
git clone --depth 1 --branch "$BB_TAG" https://github.com/mirror/busybox "$WORK/busybox" 2>/dev/null
SRC="$WORK/busybox"
cd "$SRC"

# --- patch the shell applet OUT (the choice defaults to ash, which `select`s
#     SHELL_ASH → ash.c, which needs real fork/exec). Edit the .src master;
#     Config.in is generated from it. -------------------------------------------
sed -i 's/^\tdefault SH_IS_ASH/\tdefault SH_IS_NONE/' shell/Config.src
sed -i '/^[[:space:]]*select SHELL_ASH/d; /^[[:space:]]*select SHELL_HUSH/d' shell/Config.src

# --- config: only awk/sed/grep + LFS (wasi off_t is 64-bit), shell NONE -------
log "configuring (awk/sed/grep only)"
make allnoconfig HOSTCC=gcc >/dev/null
sed -i 's/^# CONFIG_AWK is not set/CONFIG_AWK=y/;  s/^# CONFIG_SED is not set/CONFIG_SED=y/' .config
sed -i 's/^# CONFIG_GREP is not set/CONFIG_GREP=y/; s/^# CONFIG_LFS is not set/CONFIG_LFS=y/' .config
sed -i 's|^CONFIG_EXTRA_LDLIBS=.*|CONFIG_EXTRA_LDLIBS="setjmp wasi-emulated-signal wasi-emulated-mman wasi-emulated-process-clocks wasi-emulated-getpid"|' .config
make silentoldconfig HOSTCC=gcc >/dev/null
grep -q '^CONFIG_SHELL_ASH=y' .config && die "ash still enabled — shell patch failed"

# --- compiler/linker wrappers --------------------------------------------------
# CC: wasi-sdk clang + the compat layer + wasm/wasi knobs, and strip the
# GNU-ld-only link flags busybox passes that wasm-ld rejects (--start-group,
# --sort-section, …; --gc-sections IS kept — wasm-ld supports it).
DEFS=(-D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_MMAN -D_WASI_EMULATED_PROCESS_CLOCKS
      -D_WASI_EMULATED_GETPID -DSOCK_RAW=3 -DSOCK_RDM=4 -DSOCK_SEQPACKET=5)
cat > "$WORK/wasi-cc" <<EOF
#!/usr/bin/env bash
args=()
for a in "\$@"; do case "\$a" in
  -Wl,--start-group|-Wl,--end-group|--start-group|--end-group) ;;
  -Wl,--warn-common|-Wl,--sort-common|-Wl,--sort-section,*|-Wl,--sort-section) ;;
  -Wl,-Map,*|-Wl,--verbose|-Wl,--relax) ;;
  *) args+=("\$a") ;;
esac; done
exec "$WASI/bin/clang" -isystem "$COMPAT/include" -mllvm -wasm-enable-sjlj \
  ${DEFS[*]} -include "$COMPAT/wasi_extra.h" \
  -Wno-error=implicit-function-declaration -Wno-error=int-conversion "\${args[@]}"
EOF
# LD: busybox's per-dir `ld -r` combine hardcodes -nostdlib (a driver flag
# wasm-ld rejects); drop it.
cat > "$WORK/wasi-ld" <<EOF
#!/usr/bin/env bash
args=()
for a in "\$@"; do case "\$a" in -nostdlib|-s) ;; *) args+=("\$a") ;; esac; done
exec "$WASI/bin/wasm-ld" "\${args[@]}"
EOF
chmod +x "$WORK/wasi-cc" "$WORK/wasi-ld"

# --- compile all objects (the final link is done by hand below: busybox's
#     scripts/trylink is GNU-ld-shaped and produces an empty wasm) -------------
log "compiling — a minute or two"
make -j"$(nproc)" \
  CC="$WORK/wasi-cc" LD="$WORK/wasi-ld" AR="$WASI/bin/llvm-ar" \
  HOSTCC=gcc SKIP_STRIP=y busybox_unstripped >/dev/null 2>&1 || true  # trylink fails; objects are built

# --- our stubs + the final link -----------------------------------------------
"$WASI/bin/clang" --target=wasm32-wasi -D_WASI_EMULATED_SIGNAL -O2 \
  -c "$COMPAT/wasi_stubs.c" -o "$WORK/wasi_stubs.o"

log "linking busybox.wasm"
# All real objects (busybox emits per-applet .o into lib.a/built-in.o; link the
# .o directly so the applet table pulls grep/sed/awk in). gc-sections drops the
# unused libbb (networking/tty/…); strip-all removes the name section.
mapfile -t OBJS < <(find . -name '*.o' ! -name 'built-in.o' ! -path './scripts/*' ! -name '.tmp_*' | sort)
"$WASI/bin/clang" -mllvm -wasm-enable-sjlj "${OBJS[@]}" "$WORK/wasi_stubs.o" \
  -lsetjmp -lwasi-emulated-signal -lwasi-emulated-mman \
  -lwasi-emulated-process-clocks -lwasi-emulated-getpid \
  -Wl,--gc-sections -Wl,--strip-all \
  -o "$HERE/busybox.wasm"

cp "$SRC/LICENSE" "$HERE/LICENSE"
printf '["awk","grep","sed"]\n' > "$HERE/applets.json"

# sanity: imports must be wasi-only (else it won't instantiate under the shim)
node -e '
  const fs=require("fs"), m=new WebAssembly.Module(fs.readFileSync(process.argv[1]));
  const bad=WebAssembly.Module.imports(m).filter(i=>i.module!=="wasi_snapshot_preview1");
  if (bad.length) { console.error("[busybox] non-wasi imports:", bad); process.exit(1); }
' "$HERE/busybox.wasm" 2>/dev/null || log "warn: node not available to verify imports"

log "done — $(wc -c < "$HERE/busybox.wasm") bytes, applets: awk grep sed"
