#!/usr/bin/env bash
# Build the linux-wasm kernel artifact for pc's Linux app (ticket #74, V2).
#
# Produces (and this repo vendors) the two files pc loads:
#   vendor/linux-wasm/vmlinux.wasm        — kernel (Linux 7.0 wasm arch port) with
#                                           our trans_cb 9P transport built in
#   vendor/linux-wasm/initramfs.cpio.gz   — BusyBox + musl userspace + pc-init
#
# This script encodes the EXACT sequence that produced the committed artifacts
# (validated 2026-06-09). The committed .wasm/.cpio.gz run as-is; you only need
# this to rebuild (like vendor/doom, vendor/wren).
#
# ── Usage ─────────────────────────────────────────────────────────────────────
#   build.sh [all|toolchain|kernel|userspace|initramfs|cxx|guest-clang|llvm-src|toolchain-key|guest-clang-key]
#
#   all (default)  — full build: toolchain + kernel + userspace + initramfs.
#   toolchain      — just ensure the patched LLVM exists (download the cached
#                    release asset if available, else compile from source).
#   kernel         — toolchain + kernel (vmlinux.wasm). For kernel-patch work.
#   userspace      — toolchain + kernel *headers only* (no vmlinux compile) +
#                    musl + BusyBox + initramfs. For musl/BusyBox/libc work —
#                    ~10 min with a cached toolchain instead of a ~2h full build.
#   initramfs      — repack initramfs.cpio.gz only (pc-init / inittab tweaks;
#                    seconds, no compiler). Requires a prior userspace build in
#                    the workspace ($LW_WORK).
#   cxx            — C++ runtime for the GUEST (#139 Gate 0): libunwind +
#                    libc++abi + libc++ static archives for wasm32-linux-musl,
#                    built from the same pinned LLVM source against the musl
#                    sysroot (built if missing). Installs to
#                    $LW_WORK/ws/install/cxx-$VARIANT; nothing is committed —
#                    guest programs (scripts/linux-demo/cbcpp/) link against it.
#   guest-clang    — clang + lld cross-built FOR THE GUEST (#139 Gate 0.2):
#                    the pinned LLVM's clang/lld compiled to the
#                    wasm32-linux-musl ABI (same PIC/-shared link recipe as
#                    scripts/linux-demo/cbcpp/) against the cxx sysroot, so
#                    the guest can run a compiler in-guest. WebAssembly
#                    backend only, single-threaded, MinSizeRel. Installs to
#                    $LW_WORK/ws/install/guest-clang-$VARIANT; CI uploads it
#                    as clang-guest-<sha12>-<recipe>-<variant>.tar.zst (too
#                    big for a branch commit). Nothing is committed.
#                    Restores that asset instead of building when one exists
#                    for the current key (#210) — the key folds in a hash of
#                    the build recipe + llvm/musl patches, so recipe changes
#                    self-invalidate while probe-only changes restore in
#                    minutes (skipping the toolchain/userspace/cxx prereqs
#                    entirely).
#   guest-clang-key— print that release asset's name (used by CI).
#   llvm-src       — just ensure the pinned LLVM *source* tree exists in the
#                    workspace (restore the llvm-src release asset, else
#                    depth-1 fetch; with LW_UPLOAD_LLVM_SRC=1, upload it back
#                    so the cache self-populates). cxx needs it; the toolchain
#                    cache asset holds only the install tree, not source.
#   toolchain-key  — print the toolchain cache asset name (used by CI).
#
# ── Toolchain cache (issue #129) ──────────────────────────────────────────────
# The patched LLVM is ~90% of a cold build (~2h). The GH Actions workflow
# .github/workflows/linux-wasm-toolchain.yml (manual dispatch) builds it once
# and attaches `llvm-<sha12>-linux-<arch>.tar.zst` to the rolling release
# `linux-wasm-toolchain` on this repo. ensure_llvm tries, in order:
#   1. an existing install ($LW_WORKSPACE/install/llvm/bin/clang)
#   2. downloading that asset (needs `gh` authed, or GITHUB_TOKEN/GH_TOKEN —
#      the repo is private, so an unauthenticated curl can't fetch it)
#   3. building from source via the harness (`linux-wasm.sh all-llvm`) — but
#      ONLY with explicit opt-in (LW_LLVM_FROM_SOURCE=1). Without it, a cache
#      miss is a hard error that points at the CI escape hatch
#      (`.rebuild-request`, see docs/linux.md) so a token-less cloud session
#      never silently sinks ~2h into compiling LLVM.
# The asset name is keyed by the pinned LLVM commit (LLVM_REF), so moving the
# pin self-invalidates the cache (re-run the workflow to repopulate).
#
# The toolchain cache holds ONLY the install tree — not the LLVM source, which
# the `cxx` runtimes build needs. The source is cached on the same release as
# `llvm-src-<sha12>.tar.zst` (also keyed by LLVM_REF); ensure_llvm_src restores
# it, falls back to a depth-1 fetch of the pinned commit, and (in CI, with
# LW_UPLOAD_LLVM_SRC=1) re-uploads it on a miss so the cache self-populates.
#
# ── Prerequisites (NOT in the default cloud container) ───────────────────────
#   apt-get update && apt-get install -y \
#       git clang lld cmake ninja-build flex bison bc cpio zstd \
#       gzip xz-utils python3 rsync
#   (rsync is needed by the kernel's `headers_install`; zstd/cpio by initramfs.)
#
# ── Pinned upstream sources (the SHAs the committed artifacts were built from)─
#   linux-wasm harness  joelseverin/linux-wasm  master   3103d5c877a8f6251b4b451c866a46941fd1fab3
#   llvm (wasm-ld patch)joelseverin/llvm     wasm-18.1.2 30dfc8fca8c206fa4f483e300937637291f61716
#   kernel              joelseverin/linux     wasm-7.0   039e5f3e583f56f329657d1fe9945510dba10f41
#   musl                git.musl-libc.org     v1.2.5     7fd8de89cfb515c53a554e628a34cd6e6fb108db
#   busybox (MIRROR)    github.com/mirror/busybox 1_36_1 f236fb29a022bb0e5485eac132d5611cad474016
#
# NOTE: busybox is fetched from the GitHub mirror, NOT git.busybox.net — that
# host's TLS cert is expired (503 / CERTIFICATE_VERIFY_FAILED), which breaks
# upstream linux-wasm.sh's busybox clone. We replicate its fetch (clone + the
# same `git am` patch) against the mirror.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${LW_WORK:-$HERE/.build}"
VARIANT="${LW_VARIANT:-wasm32_nommu}"
JOBS="${LW_JOBS:-$(nproc)}"

LW_UPSTREAM_URL="${LW_UPSTREAM_URL:-https://github.com/joelseverin/linux-wasm.git}"
LW_REF="${LW_REF:-3103d5c877a8f6251b4b451c866a46941fd1fab3}"
BUSYBOX_URL="${BUSYBOX_URL:-https://github.com/mirror/busybox.git}"
BUSYBOX_REF="${BUSYBOX_REF:-1_36_1}"
KERNEL_URL="${KERNEL_URL:-https://github.com/joelseverin/linux.git}"
KERNEL_REF="${KERNEL_REF:-039e5f3e583f56f329657d1fe9945510dba10f41}"
# The LLVM commit the harness pins (joelseverin/llvm wasm-18.1.2). Used only as
# the toolchain cache key — the actual clone happens inside linux-wasm.sh.
LLVM_REF="${LLVM_REF:-30dfc8fca8c206fa4f483e300937637291f61716}"
TOOLCHAIN_REPO="${LW_TOOLCHAIN_REPO:-codebutler/pc}"
TOOLCHAIN_TAG="${LW_TOOLCHAIN_TAG:-linux-wasm-toolchain}"

mkdir -p "$WORK"
LW="$WORK/linux-wasm"
export LW_WORKSPACE="$WORK/ws"
export LW_VARIANT
SH="$LW/linux-wasm.sh"

KSRC="$LW_WORKSPACE/src/kernel"
KBUILD="$LW_WORKSPACE/build/kernel-$VARIANT"
INSTK="$LW_WORKSPACE/install/kernel-$VARIANT"

toolchain_asset() {
	local arch
	case "$(uname -m)" in
		x86_64) arch=x64 ;;
		aarch64 | arm64) arch=arm64 ;;
		*) arch="$(uname -m)" ;;
	esac
	echo "llvm-${LLVM_REF:0:12}-linux-$arch.tar.zst"
}

ensure_harness() {
	if [ ! -d "$LW/.git" ]; then
		git clone "$LW_UPSTREAM_URL" "$LW"
		git -C "$LW" checkout "$LW_REF"
	fi
}

# The pinned LLVM *source* cache asset (the toolchain asset above holds only
# the install tree — see ensure_llvm_src). Arch-independent.
llvm_src_asset() {
	echo "llvm-src-${LLVM_REF:0:12}.tar.zst"
}

# Fetch a `linux-wasm-toolchain` release asset into $2. Returns non-zero
# (without failing the script) when no credential path / asset is available.
download_release_asset() {
	local asset="$1" tmp="$2"
	if [ ! -s "$tmp" ]; then
		if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
			gh release download "$TOOLCHAIN_TAG" --repo "$TOOLCHAIN_REPO" \
				--pattern "$asset" --output "$tmp" || return 1
		elif [ -n "${GITHUB_TOKEN:-${GH_TOKEN:-}}" ]; then
			GH_API_TOKEN="${GITHUB_TOKEN:-${GH_TOKEN:-}}" python3 - "$TOOLCHAIN_REPO" "$TOOLCHAIN_TAG" "$asset" "$tmp" <<-'PY' || return 1
				import json, os, sys, urllib.request
				repo, tag, asset, out = sys.argv[1:5]
				tok = os.environ["GH_API_TOKEN"]
				req = urllib.request.Request(
				    f"https://api.github.com/repos/{repo}/releases/tags/{tag}",
				    headers={"Authorization": f"Bearer {tok}"})
				rel = json.load(urllib.request.urlopen(req))
				url = next((a["url"] for a in rel.get("assets", []) if a["name"] == asset), None)
				if not url:
				    sys.exit(f"no asset {asset} on release {tag}")
				req = urllib.request.Request(url, headers={
				    "Authorization": f"Bearer {tok}", "Accept": "application/octet-stream"})
				with urllib.request.urlopen(req) as r, open(out, "wb") as f:
				    while chunk := r.read(1 << 20):
				        f.write(chunk)
			PY
		else
			echo "build.sh: no gh/GITHUB_TOKEN — can't fetch release asset $asset" >&2
			return 1
		fi
	fi
	[ -s "$tmp" ]
}

download_toolchain() {
	local asset tmp
	asset="$(toolchain_asset)"
	tmp="$WORK/$asset"
	download_release_asset "$asset" "$tmp" || return 1
	mkdir -p "$LW_WORKSPACE/install"
	tar --use-compress-program=unzstd -xf "$tmp" -C "$LW_WORKSPACE/install"
	[ -x "$LW_WORKSPACE/install/llvm/bin/clang" ]
}

ensure_llvm() {
	ensure_harness
	# Already installed (or restored): done.
	if [ -x "$LW_WORKSPACE/install/llvm/bin/clang" ]; then
		return 0
	fi
	echo "build.sh: trying toolchain cache ($(toolchain_asset))…" >&2
	if download_toolchain && "$LW_WORKSPACE/install/llvm/bin/clang" --version >/dev/null 2>&1; then
		echo "build.sh: toolchain restored from release cache" >&2
		return 0
	fi
	if [ "${LW_LLVM_FROM_SOURCE:-}" != "1" ]; then
		cat >&2 <<-'EOF'
			build.sh: toolchain cache unavailable and LW_LLVM_FROM_SOURCE is not set.
			REFUSING the ~2h from-source LLVM build. Pick the right path instead:
			  - Token-less cloud/web session (no gh, no GITHUB_TOKEN): do NOT build
			    locally. Push a `vendor/linux-wasm/.rebuild-request` file on your
			    claude/** branch — .github/workflows/linux-wasm-kernel.yml builds with
			    the cached toolchain (~15 min) and commits vmlinux.wasm back.
			  - Credentialed machine: auth `gh` or export GITHUB_TOKEN and re-run;
			    the cache restore takes ~2 min.
			  - LLVM pin moved (cache key miss): re-dispatch
			    .github/workflows/linux-wasm-toolchain.yml to repopulate the cache.
			  - You really do want a local from-source build: re-run with
			    LW_LLVM_FROM_SOURCE=1.
		EOF
		exit 1
	fi
	echo "build.sh: LW_LLVM_FROM_SOURCE=1 — building LLVM from source (~1h on 4 cores)" >&2
	rm -rf "$LW_WORKSPACE/install/llvm"
	"$SH" all-llvm
}

ensure_kernel_src() {
	ensure_harness
	# Fetch the exact commit at depth 1 rather than the harness's
	# `--shallow-exclude=v7.0` clone of the whole wasm-7.0 branch: that large
	# transfer can truncate ("fatal: expected 'packfile'") and isn't SHA-pinned.
	if [ ! -d "$KSRC/.git" ]; then
		rm -rf "$KSRC"
		mkdir -p "$KSRC"
		git -C "$KSRC" init -q
		git -C "$KSRC" remote add origin "$KERNEL_URL"
		for attempt in 1 2 3 4; do
			git -C "$KSRC" fetch --depth 1 --no-tags origin "$KERNEL_REF" && break
			echo "build.sh: kernel fetch attempt $attempt failed; retrying in 5s…" >&2
			sleep 5
		done
		git -C "$KSRC" checkout -q FETCH_HEAD \
			|| { echo "build.sh: kernel fetch/checkout failed after retries" >&2; exit 1; }
	fi
	# Layer our kernel patches, in order: 9P trans_cb, hvc multi-console, hvc
	# winsize, single-CPU pin, 16K kernel stacks (#118). All-or-nothing:
	# per-patch reverse-checking is NOT
	# safe on a patched tree (0002/0003 overlap in hvc_wasm.c, so reversing 0002
	# under 0003 fails and the loop would mis-apply) — instead, if the first patch
	# forward-applies the tree is clean → apply all; otherwise it's already
	# patched → skip.
	local first=("$HERE"/patches/[0-9]*.patch)
	if git -C "$KSRC" apply --check "${first[0]}" 2>/dev/null; then
		for p in "$HERE"/patches/[0-9]*.patch; do
			git -C "$KSRC" apply "$p"
		done
	fi
}

kernel_make() {
	make -C "$KSRC" "O=$KBUILD" ARCH=wasm "LLVM=$LW/tools/fake-llvm/" \
		"REAL_LLVM=$LW_WORKSPACE/install/llvm/bin/" \
		CROSS_COMPILE=wasm32-unknown-unknown- HOSTCC=gcc "$@"
}

configure_kernel() {
	mkdir -p "$KBUILD"
	kernel_make "${VARIANT}_defconfig"
	# Enable 9P + our host-callback transport, plus devtmpfs for /dev/hvcN (the
	# multi-tty consoles), plus POSIX file locking (flock/fcntl — sqlite et al;
	# the base tinyconfig has it off), plus the stack-end canary check (#118 —
	# the wasm shadow stack has no guard page, see patches/0005), plus a 128MB
	# buddy max order (#139 Gate 0.2 — NOMMU exec needs the WHOLE binary in one
	# contiguous allocation, so the default order 10 = 4MB caps executable
	# size below any real compiler; knob added by patches/0006), on top of the
	# known-good defconfig.
	"$KSRC/scripts/config" --file "$KBUILD/.config" \
		--enable CONFIG_NET --enable CONFIG_NET_9P --enable CONFIG_NET_9P_CB --enable CONFIG_9P_FS \
		--enable CONFIG_DEVTMPFS --enable CONFIG_DEVTMPFS_MOUNT \
		--enable CONFIG_FILE_LOCKING \
		--enable CONFIG_SCHED_STACK_END_CHECK \
		--set-val CONFIG_ARCH_FORCE_MAX_ORDER 15
	kernel_make olddefconfig
}

install_kernel_headers() {
	kernel_make headers_install
	mkdir -p "$INSTK/include"
	cp -R "$KBUILD/usr/include/." "$INSTK/include"
}

build_kernel() {
	ensure_kernel_src
	configure_kernel
	kernel_make -j"$JOBS" vmlinux
	install_kernel_headers
	cp "$KBUILD/vmlinux" "$INSTK/vmlinux.wasm"
	cp "$INSTK/vmlinux.wasm" "$HERE/vmlinux.wasm"
}

# Kernel *headers* only — what musl/BusyBox compile against. No vmlinux
# compile, so a userspace-only change skips the long kernel build entirely.
ensure_kernel_headers() {
	if [ -d "$INSTK/include/linux" ]; then
		return 0
	fi
	ensure_kernel_src
	configure_kernel
	install_kernel_headers
}

install_pc_init() {
	# pc's /init (mounts /mnt/pc over 9P) into the initramfs template.
	cp "$HERE/pc-init" "$LW/patches/initramfs/init"
	chmod +x "$LW/patches/initramfs/init"
}

build_userspace() {
	# musl (upstream URL works) + pc's musl patches (patches/musl/), layered
	# on top of the harness's own wasm patch:
	#   0001 clone varargs/tls/ctid — pthread_create's tls+ctid reach the kernel
	#        (without it every pthread runs with TP=0 and exits/hangs the process)
	#   0002 file-backed utmp/utmpx — musl stubs the API by design; BusyBox
	#        getty/login record console sessions, wall/who/w/last read them
	#   0003 exact-arity set*id — musl's generic 3-arg __setxid invocation is a
	#        typed-call signature mismatch on wasm → kernel trap ("Aiee" panic)
	#   0004 exact-arity misc — same trap class at every other short-arity site
	#        the #137 audit found (2-arg fcntl incl. fopen-append's F_GETFL,
	#        3-arg openat, 4-arg ppoll in pause(), 0-arg exit in __unmapself,
	#        5-arg ptrace); scripts/linux-audit/syscall-arity.mjs must stay green
	# Per-patch reverse-check is safe here because the patches touch disjoint
	# files (unlike the kernel set above).
	if [ ! -d "$LW_WORKSPACE/src/musl/.git" ]; then
		"$SH" fetch-musl
	fi
	for p in "$HERE"/patches/musl/[0-9]*.patch; do
		if ! git -C "$LW_WORKSPACE/src/musl" apply --reverse --check "$p" 2>/dev/null; then
			git -C "$LW_WORKSPACE/src/musl" apply "$p"
		fi
	done
	# BusyBox from the mirror (see NOTE above) + the same wasm patch.
	local BSRC="$LW_WORKSPACE/src/busybox"
	if [ ! -d "$BSRC/.git" ]; then
		git clone -b "$BUSYBOX_REF" --depth 1 --single-branch --no-tags "$BUSYBOX_URL" "$BSRC"
		git -C "$BSRC" -c user.email=pc@local -c user.name=pc \
			am < "$LW/patches/busybox/"0001-*.patch
	fi
	# pc's BusyBox patches (patches/busybox/), layered on the harness's 0001.
	# Disjoint files → per-patch reverse-check is idempotent (as for musl):
	#   0002 hush $(...) spawn via clone() — command substitution used vfork(),
	#        which wasm can't do (no return-twice on the structured call stack);
	#        route it through the same clone(CLONE_VM|CLONE_VFORK) path the
	#        harness already uses for pipes (run_pipe_child).
	for p in "$HERE"/patches/busybox/[0-9]*.patch; do
		[ -e "$p" ] || continue
		if ! git -C "$BSRC" apply --reverse --check "$p" 2>/dev/null; then
			git -C "$BSRC" apply "$p"
		fi
	done
	# Force the host-bridge signal ABI exports into the BusyBox link. The host
	# calls __libc_handle_signal / __set_tls_base on signal delivery, but no
	# guest code references them, so --gc-sections drops them unless they are
	# explicit export roots — exactly as every other guest binary (clang.wasm,
	# nix.wasm, …) force-exports them. The upstream harness links BusyBox with
	# only "-shared --export-all", which cannot resurrect a gc'd symbol, so
	# inject the exports into its LDFLAGS line (idempotent; the harness clone is
	# re-created fresh on a cold build).
	if ! grep -q 'export=__libc_handle_signal' "$SH"; then
		sed -i 's|CONFIG_EXTRA_LDFLAGS="-m$LW_ARCH -shared"|CONFIG_EXTRA_LDFLAGS="-m$LW_ARCH -shared -Wl,--export=__libc_handle_signal -Wl,--export=__set_tls_base"|' "$SH"
	fi
	install_pc_init
	for step in build-musl build-busybox-kernel-headers build-busybox build-initramfs; do
		"$SH" "$step"
	done
	cp "$LW_WORKSPACE/install/initramfs-$VARIANT/initramfs.cpio.gz" "$HERE/initramfs.cpio.gz"
}

# The pinned LLVM source tree — present after a from-source toolchain build,
# but NOT after a release-cache restore (the cache holds only the install
# tree). The runtimes build (build_cxx) needs the source. Restore order:
#   1. an existing tree in the workspace
#   2. the `llvm-src-<sha12>.tar.zst` release asset (same rolling release as
#      the toolchain, same credential paths, keyed by LLVM_REF so it
#      self-invalidates with the pin)
#   3. a depth-1 fetch of the exact pinned commit (same shape as
#      ensure_kernel_src) — and, with LW_UPLOAD_LLVM_SRC=1 (set by the CI
#      workflows), pack the pristine checkout and upload it as that asset so
#      the cache self-populates on the next miss.
ensure_llvm_src() {
	local LSRC="$LW_WORKSPACE/src/llvm"
	if [ -d "$LSRC/.git" ] || [ -d "$LSRC/runtimes" ]; then
		ensure_llvm_patches
		return 0
	fi
	local asset tmp
	asset="$(llvm_src_asset)"
	tmp="$WORK/$asset"
	if download_release_asset "$asset" "$tmp" 2>/dev/null; then
		echo "build.sh: llvm source restored from release cache ($asset)" >&2
		mkdir -p "$LSRC"
		tar --use-compress-program=unzstd -xf "$tmp" -C "$LSRC"
		[ -d "$LSRC/runtimes" ] || { echo "build.sh: bad llvm source asset" >&2; exit 1; }
		ensure_llvm_patches
		return 0
	fi
	echo "build.sh: no llvm source cache — depth-1 fetch of the pinned commit" >&2
	mkdir -p "$LSRC"
	git -C "$LSRC" init -q
	git -C "$LSRC" remote add origin "https://github.com/joelseverin/llvm.git"
	for attempt in 1 2 3 4; do
		git -C "$LSRC" fetch --depth 1 --no-tags origin "$LLVM_REF" && break
		echo "build.sh: llvm fetch attempt $attempt failed; retrying in 5s…" >&2
		sleep 5
	done
	git -C "$LSRC" checkout -q FETCH_HEAD \
		|| { echo "build.sh: llvm source fetch/checkout failed after retries" >&2; exit 1; }
	# Self-populate the cache (pristine pinned tree — `git archive` ignores any
	# working-tree patches, so restores are patch-state-independent; pc's
	# patches/llvm/ re-apply on every restore via ensure_llvm_patches).
	if [ "${LW_UPLOAD_LLVM_SRC:-}" = "1" ] && command -v gh >/dev/null 2>&1; then
		echo "build.sh: packing + uploading $asset to the $TOOLCHAIN_TAG release" >&2
		git -C "$LSRC" archive --format=tar FETCH_HEAD | zstd -T0 -8 -o "$tmp" -f
		gh release upload "$TOOLCHAIN_TAG" "$tmp" --repo "$TOOLCHAIN_REPO" --clobber \
			|| echo "build.sh: WARN — llvm source upload failed (cache stays cold)" >&2
	fi
	ensure_llvm_patches
}

# pc's LLVM runtime patches (patches/llvm/) — currently the wasm-EH fix for
# __cxa_init_primary_exception (LLVM 18 added it without the wasm
# dtor-returns-this signature; fixed upstream after 18). Per-patch
# reverse-check is safe (disjoint files), same as the musl set.
ensure_llvm_patches() {
	local LSRC="$LW_WORKSPACE/src/llvm"
	for p in "$HERE"/patches/llvm/[0-9]*.patch; do
		[ -e "$p" ] || continue
		if ! git -C "$LSRC" apply --reverse --check "$p" 2>/dev/null; then
			git -C "$LSRC" apply "$p"
		fi
	done
}

# C++ runtime for the guest (#139 Gate 0) — libunwind + libc++abi + libc++ as
# static, PIC archives for the wasm32-linux-musl ABI, from the SAME pinned LLVM
# tree the toolchain builds from. Mirrors the cbhello recipe's compile flags
# (PIC + atomics + bulk-memory + the manual __linux__ defines, since the real
# triple is wasm32-unknown-unknown). Exceptions use wasm EH (-fwasm-exceptions
# — the only unwinding model that exists on wasm; libunwind contributes the
# _Unwind_* shims via __WASM_EXCEPTIONS__).
build_cxx() {
	local MUSL="$LW_WORKSPACE/install/musl-$VARIANT"
	local KHDR="$LW_WORKSPACE/install/busybox-kernel-headers-$VARIANT"
	if [ ! -f "$MUSL/lib/crt1.o" ] || [ ! -d "$KHDR/linux" ]; then
		echo "build.sh: musl sysroot / kernel headers missing — building userspace first" >&2
		ensure_kernel_headers
		build_userspace
	fi
	ensure_llvm_src
	local LLVMBIN="$LW_WORKSPACE/install/llvm/bin"
	local SRC="$LW_WORKSPACE/src/llvm/runtimes"
	local BUILD="$LW_WORKSPACE/build/cxx-$VARIANT"
	local INST="$LW_WORKSPACE/install/cxx-$VARIANT"
	local FLAGS="-fPIC --sysroot=$MUSL -isystem $KHDR -D__linux__ -D__unix__ -D__unix -matomics -mbulk-memory -fwasm-exceptions -D__USING_WASM_EXCEPTIONS__ -fvisibility=hidden -fvisibility-inlines-hidden -O2 -I$LW_WORKSPACE/src/llvm/libunwind/include"
	mkdir -p "$BUILD"
	cmake -G Ninja -S "$SRC" -B "$BUILD" \
		-DCMAKE_BUILD_TYPE=Release \
		"-DCMAKE_INSTALL_PREFIX=$INST" \
		-DCMAKE_SYSTEM_NAME=Linux \
		-DCMAKE_SYSTEM_PROCESSOR=wasm32 \
		"-DCMAKE_C_COMPILER=$LLVMBIN/clang" \
		"-DCMAKE_CXX_COMPILER=$LLVMBIN/clang++" \
		"-DCMAKE_AR=$LLVMBIN/llvm-ar" \
		"-DCMAKE_RANLIB=$LLVMBIN/llvm-ranlib" \
		-DCMAKE_C_COMPILER_TARGET=wasm32-unknown-unknown \
		-DCMAKE_CXX_COMPILER_TARGET=wasm32-unknown-unknown \
		"-DCMAKE_C_FLAGS=$FLAGS" \
		"-DCMAKE_CXX_FLAGS=$FLAGS" \
		-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY \
		-DLLVM_ENABLE_RUNTIMES="libcxxabi;libcxx" \
		-DLIBCXXABI_ENABLE_SHARED=OFF \
		-DLIBCXXABI_ENABLE_STATIC=ON \
		-DLIBCXXABI_HERMETIC_STATIC_LIBRARY=ON \
		-DLIBCXX_HERMETIC_STATIC_LIBRARY=ON \
		-DLIBCXXABI_USE_COMPILER_RT=ON \
		-DLIBCXXABI_USE_LLVM_UNWINDER=OFF \
		-DLIBCXXABI_ENABLE_THREADS=ON \
		-DLIBCXX_ENABLE_SHARED=OFF \
		-DLIBCXX_ENABLE_STATIC=ON \
		-DLIBCXX_USE_COMPILER_RT=ON \
		-DLIBCXX_CXX_ABI=libcxxabi \
		-DLIBCXX_HAS_MUSL_LIBC=ON \
		-DLIBCXX_ENABLE_THREADS=ON \
		-DLIBCXX_INCLUDE_BENCHMARKS=OFF \
		-DLIBCXX_INCLUDE_TESTS=OFF
	cmake --build "$BUILD" -j"$JOBS"
	cmake --install "$BUILD"
	# The full libunwind doesn't build for (or mean anything on) wasm — the
	# only piece wasm EH needs is the Unwind-wasm.c shim (_Unwind_RaiseException
	# → __builtin_wasm_throw, the landing-pad context). Compile just that into
	# libunwind.a, like Emscripten does. _LIBUNWIND_HIDE_SYMBOLS avoids the
	# __declspec(dllexport) export path libunwind picks on non-ELF targets.
	"$LLVMBIN/clang" $FLAGS \
		--target=wasm32-unknown-unknown \
		-D_LIBUNWIND_HIDE_SYMBOLS \
		-I "$LW_WORKSPACE/src/llvm/libunwind/src" \
		-c "$LW_WORKSPACE/src/llvm/libunwind/src/Unwind-wasm.c" \
		-o "$BUILD/Unwind-wasm.o"
	"$LLVMBIN/llvm-ar" rcs "$INST/lib/libunwind.a" "$BUILD/Unwind-wasm.o"
}

# Everything that shapes the guest clang/lld *binaries* besides the LLVM pin
# (#210): the build_guest_clang recipe (flags/cmake config), the build_cxx
# recipe (its libc++/libunwind archives are statically linked in), and the
# llvm/musl patch sets (applied to the source / baked into the sysroot).
# Folding a hash of those into the asset key means any recipe or patch edit
# self-invalidates the cache and rebuilds, while probe-only changes
# (scripts/linux-demo/exec-clang.*) keep the key and restore in minutes.
# `declare -f` prints the parsed function body, so comment-only edits don't
# churn the key.
guest_clang_recipe_hash() {
	{
		declare -f build_cxx build_guest_clang
		local p
		for p in "$HERE"/patches/llvm/[0-9]*.patch "$HERE"/patches/musl/[0-9]*.patch; do
			[ -e "$p" ] || continue
			cat "$p"
		done
	} | sha256sum | cut -c1-12
}

# The Gate 0.2 guest-compiler release asset (clang + lld cross-built to the
# guest ABI). Keyed by LLVM_REF like the toolchain/source assets, plus the
# recipe hash above (#210); the variant is part of the ABI so it's in the
# name too.
guest_clang_asset() {
	echo "clang-guest-${LLVM_REF:0:12}-$(guest_clang_recipe_hash)-$VARIANT.tar.zst"
}

# Fast path for `guest-clang` (#210): restore the cross-built binaries from
# the rolling release instead of paying the ~2.5h cross-build, mirroring
# ensure_llvm. On a hit this skips ALL build prerequisites — host toolchain,
# userspace, cxx runtimes, LLVM source — the in-guest probe needs nothing
# from the sysroot. A restore drops a marker file ($WORK/.guest-clang-restored)
# so CI can skip the redundant re-upload. On a miss (new recipe hash, cold
# cache, or no credentials) it falls through to the full build.
ensure_guest_clang() {
	local INST="$LW_WORKSPACE/install/guest-clang-$VARIANT"
	rm -f "$WORK/.guest-clang-restored"
	if [ -s "$INST/bin/clang.wasm" ] && [ -s "$INST/bin/lld.wasm" ]; then
		echo "build.sh: guest clang already installed ($INST)" >&2
		return 0
	fi
	local asset tmp
	asset="$(guest_clang_asset)"
	tmp="$WORK/$asset"
	echo "build.sh: trying guest-clang cache ($asset)…" >&2
	if download_release_asset "$asset" "$tmp" 2>/dev/null; then
		rm -rf "$INST"
		mkdir -p "$INST"
		tar --use-compress-program=unzstd -xf "$tmp" -C "$INST"
		if [ -s "$INST/bin/clang.wasm" ] && [ -s "$INST/bin/lld.wasm" ] && [ -d "$INST/lib/clang" ]; then
			echo "build.sh: guest clang restored from release cache" >&2
			: > "$WORK/.guest-clang-restored"
			return 0
		fi
		echo "build.sh: bad guest-clang asset — falling back to a build" >&2
		rm -rf "$INST"
	fi
	echo "build.sh: no guest-clang cache for this key — cross-building (~2.5h)" >&2
	ensure_llvm
	build_guest_clang
}

# clang + lld FOR THE GUEST (#139 Gate 0.2) — the pinned LLVM cross-compiled
# to wasm32-linux-musl against the cxx sysroot, so the guest can exec a real
# compiler. Scope is the minimum that can compile+link for the guest's own
# ABI (Gate 0.3): WebAssembly backend only, clang + lld, no threads, no
# plugins/zlib/terminfo. Compile/link flags mirror cbcpp/build.sh — that
# recipe is the proven path to a binary the kernel host can instantiate
# (PIC + -shared + -Bsymbolic + the fixed env import surface). MinSizeRel:
# the open Gate 0.2 question is whether a ~100MB binary loads under NOMMU,
# so size is part of the experiment.
build_guest_clang() {
	local MUSL="$LW_WORKSPACE/install/musl-$VARIANT"
	local KHDR="$LW_WORKSPACE/install/busybox-kernel-headers-$VARIANT"
	local CXXRT="$LW_WORKSPACE/install/cxx-$VARIANT"
	if [ ! -f "$CXXRT/lib/libc++.a" ]; then
		echo "build.sh: cxx runtimes missing — building them first" >&2
		build_cxx
	fi
	ensure_llvm_src
	local LLVMBIN="$LW_WORKSPACE/install/llvm/bin"
	local SRC="$LW_WORKSPACE/src/llvm/llvm"
	local BUILD="$LW_WORKSPACE/build/guest-clang-$VARIANT"
	local INST="$LW_WORKSPACE/install/guest-clang-$VARIANT"
	mkdir -p "$BUILD"
	# Only the kernel-host env surface may remain an import (same guard idea as
	# cbcpp/build.sh — everything else must resolve at link time).
	local ALLOW="$BUILD/allow-undefined.txt"
	{
		echo __wasm_abort
		echo __cpp_exception
		echo logAPIs
		for n in 0 1 2 3 4 5 6; do echo "__wasm_syscall_$n"; done
	} > "$ALLOW"
	local FLAGS="-fPIC --sysroot=$MUSL -isystem $KHDR -D__linux__ -D__unix__ -D__unix -matomics -mbulk-memory -fwasm-exceptions -D__USING_WASM_EXCEPTIONS__ -fvisibility=hidden -fvisibility-inlines-hidden -D_LIBCPP_DISABLE_VISIBILITY_ANNOTATIONS -D_LIBCXXABI_DISABLE_VISIBILITY_ANNOTATIONS"
	local CXXFLAGS="$FLAGS -nostdinc++ -isystem $CXXRT/include/c++/v1"
	# Exports: NOT --export-all (cbcpp-style) — on a 100MB binary the kernel
	# host bridge only ever touches this fixed set (see runtime/
	# kernel-worker.js: instantiate → __wasm_apply_data_relocs/__set_tls_base,
	# run → _start/__wasm_call_ctors, clone → __libc_clone_callback, signals →
	# __libc_handle_signal), and dropping export-all lets --gc-sections (the
	# wasm-ld default) strip unreachable code instead of keeping everything
	# live. --strip-all drops the giant name section on top.
	local EXPORTS="-Wl,--export=_start"
	for e in __wasm_apply_data_relocs __wasm_call_ctors __set_tls_base __libc_clone_callback __libc_handle_signal; do
		EXPORTS="$EXPORTS -Wl,--export-if-defined=$e"
	done
	local LDFLAGS="-nostdlib++ -L$CXXRT/lib -lc++ -lc++abi -lunwind -Wl,-shared -Wl,-Bsymbolic -Wl,--no-entry $EXPORTS -Wl,--strip-all -Wl,--import-memory -Wl,--shared-memory -Wl,--max-memory=4294967296 -Wl,--import-table -Wl,--no-merge-data-segments -Wl,--allow-undefined-file=$ALLOW"
	cmake -G Ninja -S "$SRC" -B "$BUILD" \
		-DCMAKE_BUILD_TYPE=MinSizeRel \
		"-DCMAKE_INSTALL_PREFIX=$INST" \
		-DCMAKE_SYSTEM_NAME=Linux \
		-DCMAKE_SYSTEM_PROCESSOR=wasm32 \
		"-DCMAKE_C_COMPILER=$LLVMBIN/clang" \
		"-DCMAKE_CXX_COMPILER=$LLVMBIN/clang++" \
		"-DCMAKE_AR=$LLVMBIN/llvm-ar" \
		"-DCMAKE_RANLIB=$LLVMBIN/llvm-ranlib" \
		-DCMAKE_C_COMPILER_TARGET=wasm32-unknown-unknown \
		-DCMAKE_CXX_COMPILER_TARGET=wasm32-unknown-unknown \
		"-DCMAKE_C_FLAGS=$FLAGS" \
		"-DCMAKE_CXX_FLAGS=$CXXFLAGS" \
		"-DCMAKE_EXE_LINKER_FLAGS=$LDFLAGS" \
		-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY \
		`# wasm output isn't ELF, so CMake can't relink-on-install to fix` \
		`# RPATHs (generate-step hard error under Ninja); RPATH is meaningless` \
		`# for wasm anyway — link with the (skipped) install RPATH up front.` \
		-DCMAKE_BUILD_WITH_INSTALL_RPATH=ON \
		-DCMAKE_SKIP_INSTALL_RPATH=ON \
		"-DCROSS_TOOLCHAIN_FLAGS_NATIVE=-DCMAKE_C_COMPILER=cc;-DCMAKE_CXX_COMPILER=c++" \
		-DLLVM_HOST_TRIPLE=wasm32-unknown-linux-musl \
		-DLLVM_DEFAULT_TARGET_TRIPLE=wasm32-unknown-unknown \
		-DLLVM_TARGETS_TO_BUILD=WebAssembly \
		"-DLLVM_ENABLE_PROJECTS=clang;lld" \
		-DLLVM_ENABLE_THREADS=OFF \
		-DLLVM_ENABLE_ZLIB=OFF \
		-DLLVM_ENABLE_ZSTD=OFF \
		-DLLVM_ENABLE_LIBXML2=OFF \
		-DLLVM_ENABLE_TERMINFO=OFF \
		-DLLVM_ENABLE_LIBEDIT=OFF \
		-DLLVM_ENABLE_PLUGINS=OFF \
		-DLLVM_ENABLE_BINDINGS=OFF \
		-DLLVM_ENABLE_BACKTRACES=OFF \
		-DLLVM_ENABLE_CRASH_OVERRIDES=OFF \
		-DLLVM_INCLUDE_EXAMPLES=OFF \
		-DLLVM_INCLUDE_TESTS=OFF \
		-DLLVM_INCLUDE_BENCHMARKS=OFF \
		-DLLVM_INCLUDE_DOCS=OFF \
		-DCLANG_ENABLE_ARCMT=OFF \
		-DCLANG_ENABLE_STATIC_ANALYZER=OFF \
		-DCLANG_PLUGIN_SUPPORT=OFF
	cmake --build "$BUILD" -j"$JOBS" --target clang lld
	rm -rf "$INST"
	mkdir -p "$INST/bin" "$INST/lib"
	# clang's driver binary is clang-18 (`clang` is a symlink); lld is one
	# multi-call binary (wasm-ld etc. dispatch on argv[0] — the guest symlinks).
	cp "$BUILD/bin/clang-18" "$INST/bin/clang.wasm"
	cp "$BUILD/bin/lld" "$INST/bin/lld.wasm"
	# The clang resource dir (builtin headers — stddef.h et al) for Gate 0.3's
	# in-guest compile.
	cp -R "$BUILD/lib/clang" "$INST/lib/"
	ls -lh "$INST/bin"
}

repack_initramfs() {
	ensure_harness
	if [ ! -d "$LW_WORKSPACE/install/busybox-$VARIANT" ] && [ ! -d "$LW_WORKSPACE/build/busybox-$VARIANT" ]; then
		echo "build.sh: no userspace build in $LW_WORKSPACE — run 'build.sh userspace' first" >&2
		exit 1
	fi
	install_pc_init
	"$SH" build-initramfs
	cp "$LW_WORKSPACE/install/initramfs-$VARIANT/initramfs.cpio.gz" "$HERE/initramfs.cpio.gz"
}

CMD="${1:-all}"
case "$CMD" in
	toolchain-key)
		toolchain_asset
		;;
	toolchain)
		ensure_llvm
		echo "Toolchain ready: $LW_WORKSPACE/install/llvm"
		;;
	kernel)
		ensure_llvm
		build_kernel
		echo "Built: vendor/linux-wasm/vmlinux.wasm (variant=$VARIANT)"
		;;
	userspace)
		ensure_llvm
		ensure_kernel_headers
		build_userspace
		echo "Built: vendor/linux-wasm/initramfs.cpio.gz (variant=$VARIANT)"
		;;
	cxx)
		ensure_llvm
		build_cxx
		echo "Built: \$LW_WORK/ws/install/cxx-$VARIANT (libunwind+libc++abi+libc++ for wasm32-linux-musl)"
		;;
	llvm-src)
		ensure_llvm_src
		echo "LLVM source ready: \$LW_WORK/ws/src/llvm (pin ${LLVM_REF:0:12})"
		;;
	guest-clang-key)
		guest_clang_asset
		;;
	guest-clang)
		ensure_guest_clang
		echo "Ready: \$LW_WORK/ws/install/guest-clang-$VARIANT (clang+lld for wasm32-linux-musl)"
		;;
	initramfs)
		repack_initramfs
		echo "Repacked: vendor/linux-wasm/initramfs.cpio.gz (variant=$VARIANT)"
		;;
	all)
		ensure_llvm
		build_kernel
		build_userspace
		echo "Built: vendor/linux-wasm/{vmlinux.wasm,initramfs.cpio.gz} (variant=$VARIANT)"
		;;
	*)
		echo "usage: build.sh [all|toolchain|kernel|userspace|initramfs|cxx|guest-clang|llvm-src|toolchain-key|guest-clang-key]" >&2
		exit 2
		;;
esac
