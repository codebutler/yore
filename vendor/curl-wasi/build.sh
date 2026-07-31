#!/usr/bin/env bash
# Build curl.wasm — real curl 8.11.1 + mbedTLS 3.6.6 compiled to wasm32-wasi,
# with its BSD-sockets layer redirected (at link time, via -Wl,--wrap) to the
# yore net bridge (wasi-compat/yore_net.c → yore.sock_* imports → the futex net
# servicer → the vnet WISP uplink). curl's TLS + HTTP engine runs unmodified
# INSIDE the wasm; only the transport is bridged. HTTPS works end-to-end: the
# TLS handshake happens in-wasm, so the relay only ever sees ciphertext.
#
# Self-contained-WASM subvendor (doom/wren/busybox pattern): no build.json, so
# vendor/build.sh skips it; the committed curl.wasm runs as-is. You only need
# the toolchain to REBUILD.
#
# Toolchain — either works (auto-detected):
#   • wasi-sdk 25 (canonical, matches vendor/busybox): set $WASI_SDK to an
#     install, or the script downloads it to a temp cache. Uses its clang +
#     wasi-sysroot.
#   • apt (Ubuntu 24.04+): `clang-18 lld llvm wasi-libc libclang-rt-18-dev-wasm32`
#     — the script assembles a sysroot from /usr/{include,lib}/wasm32-wasi. This
#     is the path the committed artifact was built with (wasi-sdk's GitHub
#     release is unreachable behind the agent proxy).
#
# WASI is not Linux (no sockets/termios), so the port lives under wasi-compat/:
#   yore_net.c       — the BSD-sockets → yore.sock_* bridge (the editable source).
#   curl_stubs.c   — mbedTLS entropy/time hooks + termios stubs.
#   curl_extra.h   — force-included constants wasi-libc omits (SOL_IP, PF_*, …).
#   include/       — shared POSIX header shims, reused from vendor/busybox/.
#
# Reproduce:  vendor/curl-wasi/build.sh        (apt or $WASI_SDK)
set -euo pipefail

CURL_VER="8.11.1"
MBEDTLS_VER="3.6.6"
WASI_SDK_VER="25"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPAT="$HERE/wasi-compat"
BB_INCLUDE="$HERE/../busybox/wasi-compat/include" # shared POSIX header shims
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

log() { printf '\033[1;35m[curl-wasi]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[curl-wasi]\033[0m %s\n' "$*" >&2; exit 1; }

command -v cmake >/dev/null || die "cmake missing"
command -v make >/dev/null  || die "make missing"
[ -d "$BB_INCLUDE" ] || die "vendor/busybox/wasi-compat/include not found (shared header shims)"

# ── locate the toolchain ─────────────────────────────────────────────────────
# Sets: CC, AR, RANLIB, SYSROOT, TARGET.
TARGET="wasm32-wasi"
if [ -n "${WASI_SDK:-}" ] && [ -x "${WASI_SDK}/bin/clang" ]; then
  log "toolchain: wasi-sdk at $WASI_SDK"
  CC="$WASI_SDK/bin/clang"; AR="$WASI_SDK/bin/llvm-ar"; RANLIB="$WASI_SDK/bin/llvm-ranlib"
  SYSROOT="$WASI_SDK/share/wasi-sysroot"
elif command -v clang-18 >/dev/null && [ -f /usr/lib/wasm32-wasi/libc.a ]; then
  log "toolchain: apt clang-18 + wasi-libc (assembling sysroot)"
  CC="clang-18"; AR="llvm-ar-18"; RANLIB="llvm-ranlib-18"
  SYSROOT="$WORK/sysroot"
  mkdir -p "$SYSROOT/include" "$SYSROOT/lib"
  ln -sfn /usr/include/wasm32-wasi "$SYSROOT/include/wasm32-wasi"
  ln -sfn /usr/lib/wasm32-wasi     "$SYSROOT/lib/wasm32-wasi"
  # The apt wasi-libc snapshot predates setjmp.h; drop in a header-only stub
  # (curl includes <setjmp.h> unconditionally but only calls sigsetjmp under
  # USE_ALARM_TIMEOUT, which WASI never defines — no signals).
  if [ ! -f /usr/include/wasm32-wasi/setjmp.h ]; then
    mkdir -p "$WORK/shim"
    cat > "$WORK/shim/setjmp.h" <<'EOF'
#ifndef _CURL_WASI_SETJMP_H
#define _CURL_WASI_SETJMP_H
typedef int jmp_buf[1];
typedef int sigjmp_buf[1];
int setjmp(jmp_buf);
void longjmp(jmp_buf, int);
#define sigsetjmp(e, s) 0
void siglongjmp(sigjmp_buf, int);
#endif
EOF
    SHIM_INC="$WORK/shim"
  fi
else
  die "no toolchain: set \$WASI_SDK to a wasi-sdk-${WASI_SDK_VER} install, or apt-get install clang-18 lld llvm wasi-libc libclang-rt-18-dev-wasm32"
fi

# wasi-sdk 25's setjmp.h hard-errors without EH/sjlj; curl includes it via
# hostip.h even though WASI never enables USE_ALARM_TIMEOUT. Match busybox.
CFLAGS_COMMON=(--target="$TARGET" --sysroot="$SYSROOT"
  -isystem "${SHIM_INC:-$WORK/none}" -isystem "$BB_INCLUDE"
  -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID
  -mllvm -wasm-enable-sjlj)

# ── fetch sources (curl.se + Ubuntu mirror — both reachable behind the proxy;
#    deliberately NOT github, whose release host the agent proxy blocks) ───────
log "fetching curl $CURL_VER + mbedTLS $MBEDTLS_VER"
curl -sSL -o "$WORK/curl.tar.gz" "https://curl.se/download/curl-${CURL_VER}.tar.gz"
curl -sSL -o "$WORK/mbedtls.tar.bz2" \
  "http://archive.ubuntu.com/ubuntu/pool/universe/m/mbedtls/mbedtls_${MBEDTLS_VER}.orig.tar.bz2"
tar xzf "$WORK/curl.tar.gz" -C "$WORK"
tar xjf "$WORK/mbedtls.tar.bz2" -C "$WORK"
CURL_SRC="$WORK/curl-${CURL_VER}"
MBEDTLS_SRC="$WORK/mbedtls-${MBEDTLS_VER}"

# ── build mbedTLS (no NET_C: sockets are ours; hardware-entropy + ms-time alt
#    hooks are provided by curl_stubs.c) ───────────────────────────────────────
log "configuring mbedTLS"
python3 "$MBEDTLS_SRC/scripts/config.py" -f "$MBEDTLS_SRC/include/mbedtls/mbedtls_config.h" unset MBEDTLS_NET_C
python3 "$MBEDTLS_SRC/scripts/config.py" -f "$MBEDTLS_SRC/include/mbedtls/mbedtls_config.h" unset MBEDTLS_TIMING_C
python3 "$MBEDTLS_SRC/scripts/config.py" -f "$MBEDTLS_SRC/include/mbedtls/mbedtls_config.h" set  MBEDTLS_NO_PLATFORM_ENTROPY
python3 "$MBEDTLS_SRC/scripts/config.py" -f "$MBEDTLS_SRC/include/mbedtls/mbedtls_config.h" set  MBEDTLS_ENTROPY_HARDWARE_ALT
python3 "$MBEDTLS_SRC/scripts/config.py" -f "$MBEDTLS_SRC/include/mbedtls/mbedtls_config.h" set  MBEDTLS_PLATFORM_MS_TIME_ALT

cmake -S "$MBEDTLS_SRC" -B "$WORK/mbedtls-build" -G "Unix Makefiles" \
  -DCMAKE_SYSTEM_NAME=Generic -DCMAKE_SYSTEM_PROCESSOR=wasm32 \
  -DCMAKE_C_COMPILER="$CC" -DCMAKE_C_COMPILER_TARGET="$TARGET" \
  -DCMAKE_SYSROOT="$SYSROOT" -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY \
  -DCMAKE_AR="$(command -v "$AR")" -DCMAKE_RANLIB="$(command -v "$RANLIB")" \
  -DENABLE_TESTING=OFF -DENABLE_PROGRAMS=OFF -DCMAKE_BUILD_TYPE=MinSizeRel \
  -DCMAKE_C_FLAGS="${CFLAGS_COMMON[*]}" >/dev/null
make -C "$WORK/mbedtls-build" -j"$(nproc)" >/dev/null 2>&1
log "mbedTLS built"

# ── compile our compat objects (curl_extra.h force-included for the socket /
#    ioctl constants wasi-libc omits) ──────────────────────────────────────────
"$CC" "${CFLAGS_COMMON[@]}" -include "$COMPAT/curl_extra.h" -O2 -c "$COMPAT/yore_net.c"     -o "$WORK/yore_net.o"
"$CC" "${CFLAGS_COMMON[@]}" -O2 -c "$COMPAT/curl_stubs.c" -o "$WORK/curl_stubs.o"

# ── build curl (HTTP/HTTPS only, mbedTLS backend, no ipv6/threads/zlib) ───────
# The socket layer is redirected to yore_net.c by the --wrap link flags below, so
# HAVE_SOCKET is preset (its cmake probe can't link a bare socket() under WASI).
log "configuring curl"
WRAP_SYMS=(socket connect bind send recv sendto recvfrom read write close poll select fcntl ioctl \
  setsockopt getsockopt getpeername getsockname shutdown getaddrinfo freeaddrinfo getnameinfo)
WRAP_FLAGS=""
for s in "${WRAP_SYMS[@]}"; do WRAP_FLAGS="$WRAP_FLAGS -Wl,--wrap=$s"; done

cmake -S "$CURL_SRC" -B "$WORK/curl-build" -G "Unix Makefiles" \
  -DCMAKE_SYSTEM_NAME=Generic -DCMAKE_SYSTEM_PROCESSOR=wasm32 \
  -DCMAKE_C_COMPILER="$CC" -DCMAKE_C_COMPILER_TARGET="$TARGET" \
  -DCMAKE_SYSROOT="$SYSROOT" \
  -DCMAKE_AR="$(command -v "$AR")" -DCMAKE_RANLIB="$(command -v "$RANLIB")" \
  -DCMAKE_BUILD_TYPE=MinSizeRel \
  -DCMAKE_C_FLAGS="${CFLAGS_COMMON[*]} -include $COMPAT/curl_extra.h" \
  -DCMAKE_EXE_LINKER_FLAGS="$WORK/yore_net.o $WORK/curl_stubs.o $WRAP_FLAGS -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid" \
  -DHAVE_SOCKET=1 \
  -DBUILD_SHARED_LIBS=OFF -DBUILD_STATIC_LIBS=ON -DBUILD_CURL_EXE=ON \
  -DBUILD_LIBCURL_DOCS=OFF -DBUILD_MISC_DOCS=OFF -DENABLE_CURL_MANUAL=OFF \
  -DHTTP_ONLY=ON -DCURL_ENABLE_SSL=ON -DCURL_USE_MBEDTLS=ON \
  -DMBEDTLS_INCLUDE_DIRS="$MBEDTLS_SRC/include" \
  -DMBEDTLS_LIBRARY="$WORK/mbedtls-build/library/libmbedtls.a" \
  -DMBEDX509_LIBRARY="$WORK/mbedtls-build/library/libmbedx509.a" \
  -DMBEDCRYPTO_LIBRARY="$WORK/mbedtls-build/library/libmbedcrypto.a" \
  -DENABLE_IPV6=OFF -DENABLE_THREADED_RESOLVER=OFF -DENABLE_UNIX_SOCKETS=OFF \
  -DCURL_DISABLE_SOCKETPAIR=ON -DCURL_DISABLE_NTLM=ON \
  -DCURL_DISABLE_KERBEROS_AUTH=ON -DCURL_DISABLE_NEGOTIATE_AUTH=ON \
  -DCURL_USE_LIBPSL=OFF -DCURL_USE_LIBSSH2=OFF -DCURL_ZLIB=OFF -DCURL_BROTLI=OFF \
  -DCURL_ZSTD=OFF -DUSE_LIBIDN2=OFF -DUSE_NGHTTP2=OFF \
  -DCURL_CA_BUNDLE="/etc/ssl/cert.pem" -DCURL_CA_PATH=none >/dev/null
if ! make -C "$WORK/curl-build" -j"$(nproc)" >"$WORK/make.log" 2>&1; then
  tail -n 40 "$WORK/make.log" >&2 || true
  die "curl link failed (make exited non-zero)"
fi
[ -f "$WORK/curl-build/src/curl" ] || die "curl link failed (no src/curl artifact)"
cp "$WORK/curl-build/src/curl" "$HERE/curl.wasm"

# ── vendor the Mozilla CA bundle (curl.se, PEM) so HTTPS can verify certs.
#    The terminal serves it into the guest VFS at /etc/ssl/cert.pem (the
#    compiled CURL_CA_BUNDLE path). ──────────────────────────────────────────
log "fetching Mozilla CA bundle"
curl -sSL -o "$HERE/cacert.pem" "https://curl.se/ca/cacert.pem"

# curl is a single applet (not multicall); applets.json is its /bin mount list.
printf '["curl"]\n' > "$HERE/applets.json"
cp "$CURL_SRC/COPYING" "$HERE/LICENSE"

# ── verify the import surface: wasi_snapshot_preview1 + exactly the yore.sock_* /
#    yore.sock_resolve bridge, nothing else. ──────────────────────────────────
log "verifying imports"
node -e '
  const fs=require("fs"), m=new WebAssembly.Module(fs.readFileSync(process.argv[1]));
  const imps=WebAssembly.Module.imports(m);
  const bad=imps.filter(i=>i.module!=="wasi_snapshot_preview1"&&i.module!=="yore");
  if (bad.length){console.error("unexpected imports:",bad);process.exit(1);}
  const cb=imps.filter(i=>i.module==="yore").map(i=>i.name).sort();
  const need=["sock_connect","sock_send","sock_recv","sock_close","sock_poll","sock_resolve"];
  for(const n of need) if(!cb.includes(n)){console.error("missing yore."+n);process.exit(1);}
  console.log("curl.wasm yore imports:",cb.join(", "));
' "$HERE/curl.wasm" || die "import verification failed"

log "done — curl.wasm $(wc -c < "$HERE/curl.wasm") bytes; cacert.pem $(wc -c < "$HERE/cacert.pem") bytes"
