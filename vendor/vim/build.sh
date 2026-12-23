#!/usr/bin/env bash
# Build a wasm32-wasi Vim (9.2) for the Yore shell — a real TUI editor on the
# same host ABI busybox vi already uses (yore.poll_stdin + yore.get_winsize).
#
# Self-contained-WASM subvendor (file/curl/busybox pattern): no build.json, so
# vendor/build.sh skips it; the committed vim.wasm runs as-is. You only need
# the toolchain to REBUILD.
#
# Reproduce:  WASI_SDK=/path/to/wasi-sdk-25.0  vendor/vim/build.sh
set -euo pipefail

VIM_TAG="v9.2.0000"
WASI_SDK_VER="25"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPAT="$HERE/wasi-compat"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

log() { printf '\033[1;36m[vim]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[vim]\033[0m %s\n' "$*" >&2; exit 1; }

command -v make >/dev/null || die "make missing"
command -v git >/dev/null || die "git missing"

# --- locate or fetch wasi-sdk -------------------------------------------------
WASI="${WASI_SDK:-}"
if [ -z "$WASI" ] || [ ! -x "$WASI/bin/clang" ]; then
  arch="$(uname -m)"
  os="$(uname -s)"
  case "$os:$arch" in
    Darwin:arm64)  triple="arm64-macos" ;;
    Darwin:x86_64) triple="x86_64-macos" ;;
    Linux:aarch64) triple="arm64-linux" ;;
    Linux:x86_64)  triple="x86_64-linux" ;;
    *) die "unsupported host $os/$arch — set WASI_SDK" ;;
  esac
  cache="$HOME/.cache/wasi-sdk-${WASI_SDK_VER}.0-${triple}"
  if [ ! -x "$cache/bin/clang" ]; then
    log "downloading wasi-sdk ${WASI_SDK_VER} ($triple)"
    mkdir -p "$HOME/.cache"
    curl -sSL -o "$WORK/wasi-sdk.tar.gz" \
      "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_SDK_VER}/wasi-sdk-${WASI_SDK_VER}.0-${triple}.tar.gz"
    tar xzf "$WORK/wasi-sdk.tar.gz" -C "$HOME/.cache"
  fi
  WASI="$cache"
fi
[ -x "$WASI/bin/clang" ] || die "wasi-sdk clang not found at $WASI/bin/clang"
log "wasi-sdk: $("$WASI/bin/clang" --version | head -1)"
SYSROOT="$WASI/share/wasi-sysroot"

# --- fetch vim ----------------------------------------------------------------
log "cloning vim ($VIM_TAG)"
git clone --depth 1 --branch "$VIM_TAG" https://github.com/vim/vim.git "$WORK/vim"
SRC="$WORK/vim"
cd "$SRC/src"

# --- termcap stub (configure requires *a* tgetent; vim then uses builtins) ----
log "building libtermstub"
"$WASI/bin/clang" --target=wasm32-wasi --sysroot="$SYSROOT" -O2 -c \
  "$COMPAT/termstub.c" -o "$WORK/termstub.o"
"$WASI/bin/llvm-ar" rcs "$WORK/libtermstub.a" "$WORK/termstub.o"

# --- configure ----------------------------------------------------------------
log "configuring vim for wasm32-wasi"
# osdef.sh invokes $CC -E without CFLAGS, so wrap clang to always pass the
# WASI flags + our include path (otherwise it invents wrong poll/fchown
# prototypes from a failed preprocess). Every path is in the wrapper too, and
# CC is its bare name: vim bakes $CC, $CFLAGS and $LDFLAGS into the text
# `:version` prints, which must not name the machine that built it.
EMUL="-D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID -D_WASI_EMULATED_MMAN"
mkdir "$WORK/bin"
cat > "$WORK/bin/wasi-cc" <<EOF
#!/usr/bin/env bash
exec "$WASI/bin/clang" --target=wasm32-wasi --sysroot="$SYSROOT" $EMUL \\
  -mllvm -wasm-enable-sjlj -isystem "$COMPAT/include" -include "$COMPAT/wasi_extra.h" \\
  -Wno-implicit-function-declaration -Wno-int-conversion \\
  -Wno-unused-command-line-argument -L"$WORK" "\$@"
EOF
chmod +x "$WORK/bin/wasi-cc"
export PATH="$WORK/bin:$PATH"
export CC=wasi-cc
export AR="$WASI/bin/llvm-ar"
export RANLIB="$WASI/bin/llvm-ranlib"
export STRIP="$WASI/bin/llvm-strip"
export CFLAGS="-O2"
export LDFLAGS="-ltermstub -lsetjmp -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid -lwasi-emulated-mman"

# configure declares each function it looks for as `char name()`, which clashes
# with the prototype wasi_extra.h brings in: without this, gettimeofday reads as
# missing and vim loses +reltime, +timers and +startuptime.
export ac_cv_func_gettimeofday=yes
export vim_cv_getcwd_broken=no
export vim_cv_memmove_handles_overlap=yes
export vim_cv_stat_ignores_slash=no
export vim_cv_terminfo=no
export vim_cv_tgetent=zero
export vim_cv_toupper_broken=no
export vim_cv_uname_output=Linux
export vim_cv_uname_r_output=1.0
export vim_cv_uname_m_output=wasm32
export vim_cv_tty_group=world
export vim_cv_tty_mode=0620
export vim_cv_timer_create=no
export vim_cv_timer_create_with_lrt=no

./configure --host=wasm32-wasi --with-features=normal \
  --disable-gui --without-x --disable-darwin --disable-smack \
  --disable-selinux --disable-xsmp --disable-netbeans --disable-channel \
  --disable-terminal --disable-acl --disable-gpm --disable-sysmouse \
  --disable-nls --disable-canberra --disable-libsodium \
  --disable-cscope --disable-socketserver \
  --with-tlib=termstub --disable-fail-if-missing \
  --prefix=/usr --with-compiledby=yore

log "building vim"
make auto/osdef.h
# osdef.sh sometimes keeps a wrong poll/fchown prototype (nfds_t vs long)
# if the preprocess pass missed a header. Drop those leftovers.
sed -i.bak -e '/extern int[[:space:]]*poll(/d' -e '/extern int[[:space:]]*fchown(/d' auto/osdef.h
# objects first; the final autotools link is redone by hand so we can inject
# the yore TUI stubs (same pattern as file.wasm).
make -j"$(sysctl -n hw.ncpu 2>/dev/null || nproc)" || true
[ -s objects/main.o ] || [ -s main.o ] || die "vim objects not built — see configure/make output"

# locate objects: vim 9.x puts them in objects/
if [ -d objects ]; then
  set -- objects/*.o
else
  set -- ./*.o
fi
[ "$#" -gt 10 ] || die "too few objects ($#) — compile failed"

log "linking vim.wasm ($# objects)"
"$WASI/bin/clang" --target=wasm32-wasi --sysroot="$SYSROOT" -O2 $EMUL \
  -mllvm -wasm-enable-sjlj \
  -isystem "$COMPAT/include" -include "$COMPAT/wasi_extra.h" \
  "$@" \
  "$COMPAT/wasi_vim_stubs.c" \
  "$WORK/termstub.o" \
  -lsetjmp -lwasi-emulated-signal -lwasi-emulated-process-clocks \
  -lwasi-emulated-getpid -lwasi-emulated-mman \
  -Wl,--wrap=stat -Wl,--wrap=lstat -Wl,--wrap=fstat \
  -Wl,--wrap=__stat_time64 -Wl,--wrap=__lstat_time64 -Wl,--wrap=__fstat_time64 \
  -Wl,--gc-sections -Wl,--strip-all \
  -o "$WORK/vim.wasm"
"$WASI/bin/llvm-strip" "$WORK/vim.wasm" || true
cp "$WORK/vim.wasm" "$HERE/vim.wasm"

# sanity: only wasi_snapshot_preview1 + the two yore TUI imports
node -e '
  const fs=require("fs"), m=new WebAssembly.Module(fs.readFileSync(process.argv[1]));
  const allowed=new Set(["poll_stdin","get_winsize"]);
  const bad=WebAssembly.Module.imports(m).filter(i =>
    i.module !== "wasi_snapshot_preview1" && !(i.module==="yore" && allowed.has(i.name)));
  if (bad.length) { console.error("unexpected imports:", bad); process.exit(1); }
  const yore=WebAssembly.Module.imports(m).filter(i=>i.module==="yore").map(i=>i.name).sort();
  for (const n of allowed) if (!yore.includes(n)) { console.error("missing yore."+n); process.exit(1); }
  console.log("vim.wasm yore imports:", yore.join(", "));
' "$HERE/vim.wasm" 2>/dev/null || log "warn: node unavailable to verify imports"

cp "$SRC/LICENSE" "$HERE/LICENSE"
printf '["vim"]\n' > "$HERE/applets.json"
log "done — vim.wasm $(wc -c < "$HERE/vim.wasm") bytes"
