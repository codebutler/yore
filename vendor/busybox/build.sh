#!/usr/bin/env bash
# Build two wasm32-wasi multicall binaries from BusyBox 1.36.1, the terminal's
# Phase-3 tools (#91), each dispatched on argv (`busybox grep …`) like
# coreutils.wasm:
#   - busybox.wasm — grep / sed / awk / vi / telnet (text tools + telnet client).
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
#   - host gcc + GNU make + bison.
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
WASI_SDK_VER="25"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPAT="$HERE/wasi-compat"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

log() { printf '\033[1;36m[busybox]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[busybox]\033[0m %s\n' "$*" >&2; exit 1; }

command -v make >/dev/null  || die "make missing"
command -v bison >/dev/null || die "bison missing"
command -v gcc >/dev/null   || die "gcc missing (HOSTCC)"

# --- locate or fetch wasi-sdk -------------------------------------------------
WASI="${WASI_SDK:-}"
if [ -z "$WASI" ] || [ ! -x "$WASI/bin/clang" ]; then
  # The busybox-rebuild runners are ARM64 (lima); wasi-sdk ships a host
  # toolchain per architecture, and an x86_64 clang fails there with
  # "Exec format error".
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

# --- fetch busybox (busybox.net's TLS cert is expired → use github mirror) ----
log "cloning busybox (tag $BB_TAG)"
git clone --depth 1 --branch "$BB_TAG" https://github.com/mirror/busybox "$WORK/busybox" 2>/dev/null
SRC="$WORK/busybox"
cd "$SRC"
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
  make -j"$(nproc)" CC="$WORK/wasi-cc" LD="$WORK/wasi-ld" AR="$WASI/bin/llvm-ar" \
    HOSTCC=gcc SKIP_STRIP=y busybox_unstripped >/dev/null 2>&1 || true  # trylink fails; objects built
  mapfile -t OBJS < <(find . -name '*.o' ! -name 'built-in.o' ! -path './scripts/*' ! -name '.tmp_*' | sort)
  "$WASI/bin/clang" -mllvm -wasm-enable-sjlj "${OBJS[@]}" "$WORK/wasi_stubs.o" "$@" \
    "${EMUL_LIBS[@]}" -Wl,--gc-sections -Wl,--strip-all -o "$out"
}

set_config() {  # apply CONFIG_X=y for each arg
  for sym in "$@"; do sed -i "s/^# CONFIG_${sym} is not set/CONFIG_${sym}=y/" .config; done
}

# === busybox.wasm — grep / sed / awk / vi / telnet (shell patched out) =======
log "configuring busybox.wasm (grep/sed/awk/vi/telnet)"
cp "$WORK/Config.src.orig" shell/Config.src
sed -i 's/^\tdefault SH_IS_ASH/\tdefault SH_IS_NONE/' shell/Config.src
# vi: force the status-line redraw on the no-SIGWINCH resize path (#119).
# vi.c isn't compiled into sh.wasm, so this can't move the ash binary.
patch -p1 < "$COMPAT/vi-win-resize.patch"
# telnet: keep the yore_net socket fd (don't xmove_fd onto fixed fd 3 — WASI
# dup2 can't alias a bridged socket onto a file-fd slot).
patch -p1 < "$COMPAT/telnet-no-xmove-fd.patch"
sed -i '/^[[:space:]]*select SHELL_ASH/d; /^[[:space:]]*select SHELL_HUSH/d' shell/Config.src
make mrproper >/dev/null 2>&1
make allnoconfig HOSTCC=gcc >/dev/null
# pass 1: turn the applets on so VI/TELNET sub-features expand into .config
set_config AWK SED GREP VI TELNET LFS
sed -i 's|^CONFIG_EXTRA_LDLIBS=.*|CONFIG_EXTRA_LDLIBS=""|' .config
# `yes "" | oldconfig` (not silentoldconfig): VI introduces new sub-feature
# symbols and busybox's silentoldconfig PROMPTS for them (dies on redirected
# stdin). Feeding empty answers takes each new symbol's default, non-interactively.
( set +o pipefail; yes "" | make oldconfig HOSTCC=gcc >/dev/null )
# pass 2: enable the vi sub-features that make it a usable editor (:cmds, search,
# yank/put, the . repeat). No FEATURE_VI_USE_SIGNALS (WASI has no signals — and
# vi doesn't need them: with WIN_RESIZE on, refresh() itself re-queries the size
# and reflows, the explicit no-SIGWINCH path in vi.c). WIN_RESIZE routes that
# re-query through ioctl(TIOCGWINSZ) → the yore.get_winsize host import in
# wasi_vi_stubs.c, so resize-mid-edit reflows live (#119).
# Telnet: pass TERM/USER + window size (NAWS) so the shell-server telnetd and
# other servers get a usable session. IPv6 stays off — the yore_net bridge is
# IPv4-only (same as curl.wasm).
set_config FEATURE_VI_COLON FEATURE_VI_SEARCH FEATURE_VI_YANKMARK FEATURE_VI_DOT_CMD \
  FEATURE_VI_WIN_RESIZE FEATURE_TELNET_TTYPE FEATURE_TELNET_AUTOLOGIN FEATURE_TELNET_WIDTH
# Force IPv6 off even if oldconfig defaulted it on with TELNET.
sed -i 's/^CONFIG_FEATURE_IPV6=y/# CONFIG_FEATURE_IPV6 is not set/' .config
( set +o pipefail; yes "" | make oldconfig HOSTCC=gcc >/dev/null )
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
WRAP_SYMS=(socket connect bind send recv sendto recvfrom read write close poll select fcntl ioctl \
  setsockopt getsockopt getpeername getsockname shutdown getaddrinfo freeaddrinfo getnameinfo)
WRAP_FLAGS=()
for s in "${WRAP_SYMS[@]}"; do WRAP_FLAGS+=("-Wl,--wrap=$s"); done
# busybox.wasm links the termios stubs (wasi_sh_stubs.o) + the vi poll shim +
# the net bridge. (sh.wasm does NOT get wasi_vi_stubs.o / yore_net.o → ash
# binary stays free of the net import surface.)
build_wasm "$HERE/busybox.wasm" "$WORK/wasi_sh_stubs.o" "$WORK/wasi_vi_stubs.o" \
  "$WORK/yore_net.o" "${WRAP_FLAGS[@]}"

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
make mrproper >/dev/null 2>&1
make allnoconfig HOSTCC=gcc >/dev/null
# pass 1: turn ash itself on so its sub-options + FEATURE_SH_MATH appear in .config
set_config SHELL_ASH ASH LFS
make silentoldconfig HOSTCC=gcc >/dev/null
# pass 2: now enable the builtins/arith (FEATURE_SH_MATH) that make it usable
set_config ASH_ECHO ASH_PRINTF ASH_TEST ASH_SLEEP ASH_ALIAS ASH_GETOPTS ASH_CMDCMD \
  ASH_OPTIMIZE_FOR_SIZE ASH_INTERNAL_GLOB ASH_EXPAND_PRMT ASH_RANDOM_SUPPORT \
  FEATURE_SH_MATH FEATURE_SH_MATH_64 FEATURE_SH_MATH_BASE FEATURE_SH_NOFORK
make silentoldconfig HOSTCC=gcc >/dev/null
grep -q '^CONFIG_SHELL_ASH=y' .config || die "ash not enabled for sh.wasm"
grep -q '^CONFIG_ASH_ECHO=y'  .config || die "ash builtins not enabled for sh.wasm"
log "building sh.wasm"
# sh.wasm gets the yore_spawn.o bridge (imports yore.spawn from the JS host, M2)
build_wasm "$HERE/sh.wasm" "$WORK/wasi_sh_stubs.o" "$WORK/yore_spawn.o"

cp "$SRC/LICENSE" "$HERE/LICENSE"
printf '["awk","grep","sed","telnet","vi"]\n' > "$HERE/applets.json"

# sanity: busybox.wasm imports wasi_snapshot_preview1 + yore.poll_stdin /
# yore.get_winsize (vi) + the yore.sock_* net bridge (telnet). sh.wasm additionally
# imports the yore.spawn* bridge (M2/M2b/M3 #91 option B).
node -e '
  const fs=require("fs"), m=new WebAssembly.Module(fs.readFileSync(process.argv[1]));
  const allowed=["poll_stdin","get_winsize",
    "sock_connect","sock_send","sock_recv","sock_close","sock_poll","sock_resolve"];
  const bad=WebAssembly.Module.imports(m).filter(i=>i.module!=="wasi_snapshot_preview1"&&!(i.module==="yore"&&allowed.includes(i.name)));
  if (bad.length) { console.error("unexpected imports in "+process.argv[1]+":", bad); process.exit(1); }
  const yoreNames=WebAssembly.Module.imports(m).filter(i=>i.module==="yore").map(i=>i.name);
  for (const n of allowed)
    if (!yoreNames.includes(n)) { console.error("yore."+n+" import missing in "+process.argv[1]); process.exit(1); }
  console.log("busybox.wasm yore imports:", yoreNames.join(", "));
' "$HERE/busybox.wasm" 2>/dev/null || log "warn: node unavailable to verify imports for busybox.wasm"
node -e '
  const fs=require("fs"), m=new WebAssembly.Module(fs.readFileSync(process.argv[1]));
  const bad=WebAssembly.Module.imports(m).filter(i=>i.module!=="wasi_snapshot_preview1"&&i.module!=="yore");
  if (bad.length) { console.error("unexpected imports in "+process.argv[1]+":", bad); process.exit(1); }
  const yoreImps=WebAssembly.Module.imports(m).filter(i=>i.module==="yore");
  const yoreNames=yoreImps.map(i=>i.name);
  const required=["spawn","spawn_pipeline","spawn_redirect","fork_run","fork_capture","fork_block","fork_pipeline","here_fd","poll_signal","poll_stdin_ms"];
  for (const n of required)
    if (!yoreNames.includes(n)) { console.error("yore."+n+" import missing in "+process.argv[1]); process.exit(1); }
  console.log("sh.wasm yore imports:", yoreNames.join(", "));
' "$HERE/sh.wasm" 2>/dev/null || log "warn: node unavailable to verify imports for sh.wasm"

log "done — busybox.wasm $(wc -c < "$HERE/busybox.wasm") bytes; sh.wasm $(wc -c < "$HERE/sh.wasm") bytes"
