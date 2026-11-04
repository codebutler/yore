#!/usr/bin/env bash
# Build two wasm32-wasi multicall binaries from BusyBox 1.36.1, the terminal's
# Phase-3 tools (#91), each dispatched on argv (`busybox grep …`) like
# coreutils.wasm:
#   - busybox.wasm — all upstream applets, minus documented WASI exclusions.
#                    telnet links the shared yore_net.c bridge (curl-wasi) so
#                    BSD sockets become yore.sock_* futex ops → vnet.
#   - sh.wasm      — ash (a real shell, item #2). REPL/builtins/arith/functions
#                    work; external commands need the yore_spawn host bridge (M2).
#                    (SSH is NOT a busybox applet — see vendor/ssh-client/.)
#
# Self-contained-WASM subvendor (doom/wren/coreutils pattern): no build.json, so
# vendor/build.sh skips it; the committed .wasm files run as-is. You only need
# the toolchain to REBUILD.
#
# Toolchain (NOT in the default cloud container — install per session):
#   - wasi-sdk 25 (clang 19 + wasi-sysroot + compiler-rt). Set $WASI_SDK to an
#     existing install, or this script downloads it to a temp cache.
#   - host gcc + GNU make + bison + Python 3 + Node.js.
#
# WASI is not Linux (no fork/exec, signals, termios, users/groups, sockets), so
# the BusyBox→WASI port lives under wasi-compat/ as the editable source (like
# wren/wren_host.c):
#   include/      — shim headers for the ~19 POSIX headers wasi-libc omits.
#   wasi_extra.h  — force-included; declares the POSIX funcs wasi-libc omits +
#                   completes <signal.h>.
#   wasi_stubs.c  — defs grep/sed/awk reach (popen/pclose fail, fchown no-op,
#                   mkstemp real for `sed -i`).
#   wasi_sh_stubs.c — defs ash reaches (get*id/getppid/umask, dup2/pipe stubs,
#                   sigaction/sigprocmask no-ops, getrlimit, and the fork/execve/
#                   waitpid trio — M1 stubs that the yore_spawn host bridge will
#                   route in M2).
# Plus: setjmp via -mllvm -wasm-enable-sjlj (wasm exception-handling), the
# -D_WASI_EMULATED_* libc shims, and a hand-rolled final link (BusyBox's
# trylink is GNU-ld-shaped and emits an empty wasm under wasm-ld).
#
# Reproduce:  WASI_SDK=/path/to/wasi-sdk-25.0  vendor/busybox/build.sh
set -euo pipefail

BB_TAG="1_36_1"
BB_COMMIT="1a64f6a20aaf6ea4dbba68bbfa8cc1ab7e5c57c4"
WASI_SDK_VER="25"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPAT="$HERE/wasi-compat"
WORK="${BUSYBOX_WORK:-$(mktemp -d)}"
mkdir -p "$WORK"
if [ -z "${BUSYBOX_WORK:-}" ]; then trap 'rm -rf "$WORK"' EXIT; fi
MAKE="${MAKE:-$(command -v gmake || command -v make)}"
DEST="${BUSYBOX_OUT:-$HERE}"
OUT="$WORK/artifacts"
mkdir -p "$OUT" "$DEST"

log() { printf '\033[1;36m[busybox]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[busybox]\033[0m %s\n' "$*" >&2; exit 1; }

command -v "$MAKE" >/dev/null || die "$MAKE missing"
command -v bison >/dev/null || die "bison missing"
command -v gcc >/dev/null   || die "gcc missing (HOSTCC)"
command -v python3 >/dev/null || die "python3 missing"
command -v node >/dev/null || die "node missing (WASM import validation)"

# --- locate or fetch wasi-sdk -------------------------------------------------
WASI="${WASI_SDK:-}"
if [ -z "$WASI" ] || [ ! -x "$WASI/bin/clang" ]; then
  # The busybox-rebuild runners are ARM64 (lima); wasi-sdk ships a host
  # toolchain per architecture, and an x86_64 clang fails there with
  # "Exec format error".
  case "$(uname -m)" in
    aarch64 | arm64) WASI_ARCH=arm64 ;;
    *) WASI_ARCH=x86_64 ;;
  esac
  case "$(uname -s)" in Darwin) WASI_OS=macos ;; Linux) WASI_OS=linux ;; *) die "unsupported host OS" ;; esac
  WASI_HOST="$WASI_ARCH-$WASI_OS"
  WASI="$WORK/wasi-sdk-${WASI_SDK_VER}.0-${WASI_HOST}"
  if [ ! -x "$WASI/bin/clang" ]; then
    log "downloading wasi-sdk ${WASI_SDK_VER} (${WASI_HOST})"
    curl -fSL -o "$WORK/wasi-sdk.tar.gz" \
      "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_SDK_VER}/wasi-sdk-${WASI_SDK_VER}.0-${WASI_HOST}.tar.gz"
    tar xzf "$WORK/wasi-sdk.tar.gz" -C "$WORK"
  fi
fi
[ -x "$WASI/bin/clang" ] || die "wasi-sdk clang not found at $WASI/bin/clang"
log "wasi-sdk: $("$WASI/bin/clang" --version | head -1)"

# --- fetch busybox (busybox.net's TLS cert is expired → use github mirror) ----
log "cloning busybox (tag $BB_TAG)"
if [ ! -d "$WORK/busybox" ]; then
  git clone --depth 1 --branch "$BB_TAG" https://github.com/mirror/busybox "$WORK/busybox"
fi
SRC="$WORK/busybox"
cd "$SRC"
[ "$(git rev-parse HEAD)" = "$BB_COMMIT" ] || die "BusyBox source does not match pinned commit $BB_COMMIT"
cp shell/Config.src "$WORK/Config.src.orig"   # pristine (ash enabled)

# wasi-pwd-chdir.patch: chdir(getenv("PWD")) at multicall-main start so
# wasi-libc's emulated cwd (default "/") matches the shell's cwd and relative
# paths in applets (grep/sed/awk/vi) resolve correctly. Applies to BOTH
# binaries (in sh.wasm it duplicates ash-m3-m4.patch's init() chdir, harmlessly).
patch -p1 < "$COMPAT/wasi-pwd-chdir.patch"

# --- toolchain knobs ----------------------------------------------------------
DEFS=(-D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_MMAN -D_WASI_EMULATED_PROCESS_CLOCKS
      -D_WASI_EMULATED_GETPID -DSOCK_RAW=3 -DSOCK_RDM=4 -DSOCK_SEQPACKET=5)
EMUL_LIBS=(-lsetjmp -lwasi-emulated-signal -lwasi-emulated-mman
           -lwasi-emulated-process-clocks -lwasi-emulated-getpid)
# CC: clang + compat + wasm/wasi knobs, stripping the GNU-ld-only link flags
# busybox passes that wasm-ld rejects (--start-group, --sort-section, …;
# --gc-sections IS kept — wasm-ld supports it).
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
# LD: busybox's per-dir `ld -r` combine hardcodes -nostdlib (a driver flag).
cat > "$WORK/wasi-ld" <<EOF
#!/usr/bin/env bash
args=()
for a in "\$@"; do case "\$a" in -nostdlib|-s) ;; *) args+=("\$a") ;; esac; done
exec "$WASI/bin/wasm-ld" "\${args[@]}"
EOF
chmod +x "$WORK/wasi-cc" "$WORK/wasi-ld"

# compile our compat stub objects
"$WASI/bin/clang" --target=wasm32-wasi -isystem "$COMPAT/include" "${DEFS[@]}" \
  -include "$COMPAT/wasi_extra.h" -O2 -c "$COMPAT/wasi_stubs.c"    -o "$WORK/wasi_stubs.o"
"$WASI/bin/clang" --target=wasm32-wasi -isystem "$COMPAT/include" "${DEFS[@]}" \
  -include "$COMPAT/wasi_extra.h" -O2 -c "$COMPAT/wasi_sh_stubs.c" -o "$WORK/wasi_sh_stubs.o"
# yore_spawn.c: sh.wasm host bridge for external command spawning (M2, #91 option B)
"$WASI/bin/clang" --target=wasm32-wasi -isystem "$COMPAT/include" "${DEFS[@]}" \
  -include "$COMPAT/wasi_extra.h" -O2 -c "$COMPAT/yore_spawn.c"      -o "$WORK/yore_spawn.o"
# wasi_vi_stubs.c: busybox.wasm-only shims for vi (poll); kept out of sh.wasm
"$WASI/bin/clang" --target=wasm32-wasi -isystem "$COMPAT/include" "${DEFS[@]}" \
  -include "$COMPAT/wasi_extra.h" -O2 -c "$COMPAT/wasi_vi_stubs.c" -o "$WORK/wasi_vi_stubs.o"

# compile every configured .o, then hand-link (trylink is GNU-ld-shaped). The
# applet code lives in per-dir lib.a; link the .o directly so the applet table
# pulls them in. gc-sections drops unused libbb; strip-all removes names.
build_wasm() {  # $1=output  $2…=extra stub objects
  local out="$1"; shift
  # Skip only the GNU-ld-shaped trylink recipe; compilation failures remain fatal.
  if ! "$MAKE" -j"${JOBS:-$(getconf _NPROCESSORS_ONLN)}" CC="$WORK/wasi-cc" LD="$WORK/wasi-ld" AR="$WASI/bin/llvm-ar" \
    HOSTCC=gcc SKIP_STRIP=y cmd_busybox__=true busybox_unstripped > "$WORK/compile.log" 2>&1; then
    cat "$WORK/compile.log" >&2
    die "Compilation failed"
  fi
  OBJS=()
  while IFS= read -r object; do OBJS+=("$object"); done < <(find . -name '*.o' ! -name 'built-in.o' ! -path './scripts/*' ! -name '.tmp_*' | sort)
  "$WASI/bin/clang" -mllvm -wasm-enable-sjlj "${OBJS[@]}" "$WORK/wasi_stubs.o" "$@" \
    "${EMUL_LIBS[@]}" -Wl,--gc-sections -Wl,--strip-all -o "$out"
}

set_config() {  # apply CONFIG_X=y for each arg
  for sym in "$@"; do sed_in_place "s/^# CONFIG_${sym} is not set/CONFIG_${sym}=y/" .config; done
}
unset_config() {  # turn CONFIG_X=y off for each arg
  for sym in "$@"; do sed_in_place "s/^CONFIG_${sym}=y/# CONFIG_${sym} is not set/" .config; done
}

# Portable in-place sed (BSD and GNU).
sed_in_place() {
  local expression="$1" file="$2"
  sed "$expression" "$file" > "$file.tmp"
  mv "$file.tmp" "$file"
}

"$WASI/bin/clang" --target=wasm32-wasi -isystem "$COMPAT/include" "${DEFS[@]}" \
  -include "$COMPAT/wasi_extra.h" -O2 -ffunction-sections -c "$COMPAT/wasi_applets.c" -o "$WORK/wasi_applets.o"

# === busybox.wasm — default-enabled applets (shell packaged separately) =====
log "configuring busybox.wasm (all applets minus documented WASI exclusions)"
cp "$WORK/Config.src.orig" shell/Config.src
sed_in_place 's/default SH_IS_ASH/default SH_IS_NONE/' shell/Config.src
# vi: force the status-line redraw on the no-SIGWINCH resize path (#119).
# vi.c isn't compiled into sh.wasm, so this can't move the ash binary.
patch -p1 < "$COMPAT/vi-win-resize.patch"
# telnet: keep the yore_net socket fd (don't xmove_fd onto fixed fd 3 — WASI
# dup2 can't alias a bridged socket onto a file-fd slot).
patch -p1 < "$COMPAT/telnet-no-xmove-fd.patch"
patch -p1 < "$COMPAT/nc-udp-build.patch"
patch -p1 < "$COMPAT/ed-open-flags.patch"
sed_in_place '/^[[:space:]]*select SHELL_ASH/d; /^[[:space:]]*select SHELL_HUSH/d' shell/Config.src
"$MAKE" mrproper >/dev/null 2>&1
"$MAKE" defconfig HOSTCC=gcc > "$WORK/configure.log" 2>&1
python3 "$HERE/configure.py" "$SRC"
( set +o pipefail; yes "" | "$MAKE" oldconfig HOSTCC=gcc >> "$WORK/configure.log" )
python3 "$HERE/configure.py" "$SRC" --check
grep -q '^CONFIG_SHELL_ASH=y' .config && die "ash leaked into busybox.wasm"
grep -q '^CONFIG_VI=y' .config || die "vi not enabled for busybox.wasm"
grep -q '^CONFIG_TELNET=y' .config || die "telnet not enabled for busybox.wasm"
log "building busybox.wasm"
# yore_net.c: BSD-sockets → yore.sock_* bridge (shared with curl-wasi). SOCK_FD_BASE
# 700 avoids the ash dup-slot range (500..519) also linked via wasi_sh_stubs.o.
# --wrap redirects socket/read/write/poll/… to the bridge; vi's poll/ioctl
# become __real_* and still service stdin / TIOCGWINSZ.
YORE_NET_SRC="$HERE/../curl-wasi/wasi-compat/yore_net.c"
[ -f "$YORE_NET_SRC" ] || die "missing $YORE_NET_SRC (shared net bridge)"
CURL_EXTRA="$HERE/../curl-wasi/wasi-compat/curl_extra.h"
"$WASI/bin/clang" --target=wasm32-wasi -isystem "$COMPAT/include" "${DEFS[@]}" \
  -include "$COMPAT/wasi_extra.h" -include "$CURL_EXTRA" -DSOCK_FD_BASE=700 \
  -O2 -c "$YORE_NET_SRC" -o "$WORK/yore_net.o"
"$WORK/wasi-cc" -I"$SRC/include" -include "$SRC/include/autoconf.h" \
  -O2 -ffunction-sections -c "$COMPAT/wasi_archive.c" -o "$WORK/wasi_archive.o"
WRAP_SYMS=(dup2 fork_transformer spawn_and_wait socket connect bind send recv sendto recvfrom read write writev close poll select fcntl ioctl \
  setsockopt getsockopt getpeername getsockname shutdown getaddrinfo freeaddrinfo getnameinfo)
WRAP_FLAGS=()
for s in "${WRAP_SYMS[@]}"; do WRAP_FLAGS+=("-Wl,--wrap=$s"); done
# busybox.wasm links the termios stubs (wasi_sh_stubs.o) + the vi poll shim +
# the net bridge. (sh.wasm does NOT get wasi_vi_stubs.o / yore_net.o → ash
# binary stays free of the net import surface.)
build_wasm "$OUT/busybox.wasm" "$WORK/wasi_sh_stubs.o" "$WORK/wasi_vi_stubs.o" \
  "$WORK/yore_net.o" "$WORK/wasi_applets.o" "$WORK/wasi_archive.o" "${WRAP_FLAGS[@]}"

# Build the manifest from the compiled upstream table, never a hand-maintained list.
python3 - "$SRC/include/applet_tables.h" "$OUT/applets.json" <<'PYCODE'
import json, re, sys
from pathlib import Path
text = Path(sys.argv[1]).read_text().split('const char applet_names[]')[1].split(';', 1)[0]
names = re.findall(r'"([^"\\]+)" "\\0"', text)
if not names: raise SystemExit('No compiled applets found')
Path(sys.argv[2]).write_text(json.dumps(sorted(["busybox", *names]), indent=2) + '\n')
PYCODE
cp .config "$OUT/busybox.config"

node -e '
  const fs=require("fs"), m=new WebAssembly.Module(fs.readFileSync(process.argv[1]));
  const allowed=["poll_stdin","poll_fd","get_winsize","run_command","fd_path","sync","fd_replace",
    "sock_connect","sock_send","sock_recv","sock_close","sock_poll","sock_resolve"];
  const bad=WebAssembly.Module.imports(m).filter(i=>i.module!=="wasi_snapshot_preview1"&&!(i.module==="yore"&&allowed.includes(i.name)));
  if (bad.length) { console.error("unexpected imports in "+process.argv[1]+":", bad); process.exit(1); }
  const yoreNames=WebAssembly.Module.imports(m).filter(i=>i.module==="yore").map(i=>i.name);
  for (const n of allowed)
    if (!yoreNames.includes(n)) { console.error("yore."+n+" import missing in "+process.argv[1]); process.exit(1); }
  console.log("busybox.wasm yore imports:", yoreNames.join(", "));
' "$OUT/busybox.wasm"

publish_busybox() {
  cp "$OUT/busybox.wasm" "$OUT/applets.json" "$OUT/busybox.config" "$DEST/"
}
if [ "${BUSYBOX_ONLY:-0}" = 1 ]; then publish_busybox; exit 0; fi

# === sh.wasm — ash (a real shell) ============================================
log "configuring sh.wasm (ash)"
cp "$WORK/Config.src.orig" shell/Config.src   # ash enabled (default SH_IS_ASH)
# apply the yore_spawn patch: routes ash's CMDUNKNOWN to the host spawn bridge (M2/M2b)
patch -p1 < "$COMPAT/ash-yore-spawn.patch"
# apply the M3/M4 patch: redirections, $(external) capture, and pwd fix
patch -p1 < "$COMPAT/ash-m3-m4.patch"
# apply the forkshell patch (M6, #106 item 1): fork-without-exec — subshells,
# $(shell-code), and backgrounded commands run in a fresh sh.wasm child seeded
# with the parent's serialized state (busybox-w32's forkshell, ported to the
# yore host bridge: yore.fork_run / yore.fork_capture / yore.fork_block)
patch -p1 < "$COMPAT/ash-forkshell.patch"
# the line editor's ^C (§23.14): hand SIGINT to ash's own handler, not raise()
patch -p1 < "$COMPAT/ash-lineedit.patch"
# Tab completion inside an open quote writes the name in that quote's syntax
# and closes it (upstream backslash-escapes, which is literal inside "...")
patch -p1 < "$COMPAT/lineedit-quoted-completion.patch"
"$MAKE" mrproper >/dev/null 2>&1
"$MAKE" allnoconfig HOSTCC=gcc >/dev/null
# pass 1: turn ash itself on so its sub-options + FEATURE_SH_MATH appear in .config,
# and the line editor (§23.14 of docs/terminal.md) so its sub-options appear too.
# Unicode: the editor moves, erases and wraps by character, not by byte (the
# terminal is UTF-8; without it Backspace leaves half a multibyte character)
set_config SHELL_ASH ASH LFS FEATURE_EDITING UNICODE_SUPPORT
# allnoconfig wrote the int options as 0: the editor's are out of range (Kconfig
# re-asks for them), and Unicode's would substitute NUL for an unprintable
# character; give them upstream's defaults (0 for LAST_SUPPORTED_WCHAR: no limit)
sed_in_place "s/^CONFIG_FEATURE_EDITING_MAX_LEN=.*/CONFIG_FEATURE_EDITING_MAX_LEN=1024/" .config
sed_in_place "s/^CONFIG_FEATURE_EDITING_HISTORY=.*/CONFIG_FEATURE_EDITING_HISTORY=255/" .config
sed_in_place "s/^CONFIG_SUBST_WCHAR=.*/CONFIG_SUBST_WCHAR=63/" .config
"$MAKE" silentoldconfig HOSTCC=gcc >/dev/null
# pass 2: now enable the builtins/arith (FEATURE_SH_MATH) that make it usable,
# and the editor's history search, Tab completion and prompt escapes
set_config ASH_ECHO ASH_PRINTF ASH_TEST ASH_SLEEP ASH_ALIAS ASH_GETOPTS ASH_CMDCMD \
  ASH_OPTIMIZE_FOR_SIZE ASH_INTERNAL_GLOB ASH_EXPAND_PRMT ASH_RANDOM_SUPPORT \
  FEATURE_SH_MATH FEATURE_SH_MATH_64 FEATURE_SH_MATH_BASE FEATURE_SH_NOFORK \
  FEATURE_REVERSE_SEARCH FEATURE_TAB_COMPLETION FEATURE_EDITING_FANCY_PROMPT \
  UNICODE_COMBINING_WCHARS UNICODE_WIDE_WCHARS
# History stays in memory: a saved $HOME/.ash_history would appear in the
# user's Home folder. ~user completion has one user to offer, and no SIGWINCH
# reaches a WASI process (the editor re-reads the width before every prompt).
unset_config FEATURE_EDITING_SAVEHISTORY FEATURE_USERNAME_COMPLETION FEATURE_EDITING_WINCH
"$MAKE" silentoldconfig HOSTCC=gcc >/dev/null
grep -q '^CONFIG_SHELL_ASH=y' .config || die "ash not enabled for sh.wasm"
grep -q '^CONFIG_ASH_ECHO=y'  .config || die "ash builtins not enabled for sh.wasm"
grep -q '^CONFIG_FEATURE_TAB_COMPLETION=y' .config || die "line editing not enabled for sh.wasm"
grep -q '^CONFIG_UNICODE_WIDE_WCHARS=y' .config || die "Unicode line editing not enabled for sh.wasm"
grep -q '^CONFIG_FEATURE_EDITING_SAVEHISTORY=y' .config && die "sh.wasm must not save history"
log "building sh.wasm"
# sh.wasm gets the yore_spawn.o bridge (imports yore.spawn from the JS host, M2)
build_wasm "$OUT/sh.wasm" "$WORK/wasi_sh_stubs.o" "$WORK/yore_spawn.o"

cp "$SRC/LICENSE" "$HERE/LICENSE"

# sanity: busybox.wasm imports wasi_snapshot_preview1 + yore.poll_stdin /
# yore.get_winsize (vi) + the yore.sock_* net bridge (telnet). sh.wasm additionally
# imports the yore.spawn* bridge (M2/M2b/M3 #91 option B).
node -e '
  const fs=require("fs"), m=new WebAssembly.Module(fs.readFileSync(process.argv[1]));
  const bad=WebAssembly.Module.imports(m).filter(i=>i.module!=="wasi_snapshot_preview1"&&i.module!=="yore");
  if (bad.length) { console.error("unexpected imports in "+process.argv[1]+":", bad); process.exit(1); }
  const yoreImps=WebAssembly.Module.imports(m).filter(i=>i.module==="yore");
  const yoreNames=yoreImps.map(i=>i.name);
  const required=["spawn","spawn_pipeline","spawn_redirect","fork_run","fork_capture","fork_block","fork_pipeline","here_fd","poll_signal","poll_stdin_ms","tty_mode","get_winsize","command_names"];
  for (const n of required)
    if (!yoreNames.includes(n)) { console.error("yore."+n+" import missing in "+process.argv[1]); process.exit(1); }
  console.log("sh.wasm yore imports:", yoreNames.join(", "));
' "$OUT/sh.wasm"

publish_busybox
cp "$OUT/sh.wasm" "$DEST/sh.wasm"

log "done — busybox.wasm $(wc -c < "$OUT/busybox.wasm") bytes; sh.wasm $(wc -c < "$OUT/sh.wasm") bytes"
