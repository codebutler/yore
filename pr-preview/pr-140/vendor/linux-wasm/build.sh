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
# ── Prerequisites (NOT in the default cloud container) ───────────────────────
#   apt-get update && apt-get install -y \
#       git clang lld cmake ninja-build flex bison bc cpio zstd \
#       gzip xz-utils python3 rsync
#   (rsync is needed by the kernel's `headers_install`; zstd/cpio by initramfs.)
# It builds a patched LLVM 18 from source first — expect a long first run.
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

mkdir -p "$WORK"
LW="$WORK/linux-wasm"
export LW_WORKSPACE="$WORK/ws"
export LW_VARIANT

# 1. linux-wasm build harness.
if [ ! -d "$LW/.git" ]; then
	git clone "$LW_UPSTREAM_URL" "$LW"
	git -C "$LW" checkout "$LW_REF"
fi
SH="$LW/linux-wasm.sh"

# 2. Patched LLVM 18 (fetch + build — the long pole; ~1h on 4 cores). Skip when
# already built so re-runs (e.g. after a transient kernel-fetch failure) are fast.
if [ ! -x "$LW_WORKSPACE/install/llvm/bin/clang" ]; then
	"$SH" all-llvm
fi

# 3. Kernel: fetch the pinned SHA, layer our patches, then build with 9P enabled.
# We fetch the exact commit at depth 1 rather than the harness's
# `--shallow-exclude=v7.0` clone of the whole wasm-7.0 branch: that large
# transfer can truncate ("fatal: expected 'packfile'") and isn't SHA-pinned.
KSRC="$LW_WORKSPACE/src/kernel"
if [ ! -d "$KSRC/.git" ]; then
	rm -rf "$KSRC"; mkdir -p "$KSRC"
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
# winsize, single-CPU pin. All-or-nothing: per-patch reverse-checking is NOT
# safe on a patched tree (0002/0003 overlap in hvc_wasm.c, so reversing 0002
# under 0003 fails and the loop would mis-apply) — instead, if the first patch
# forward-applies the tree is clean → apply all; otherwise it's already
# patched → skip.
first=("$HERE"/patches/[0-9]*.patch)
if git -C "$KSRC" apply --check "${first[0]}" 2>/dev/null; then
	for p in "$HERE"/patches/[0-9]*.patch; do
		git -C "$KSRC" apply "$p"
	done
fi

KBUILD="$LW_WORKSPACE/build/kernel-$VARIANT"
INSTK="$LW_WORKSPACE/install/kernel-$VARIANT"
MK=(make -C "$KSRC" "O=$KBUILD" ARCH=wasm "LLVM=$LW/tools/fake-llvm/"
    "REAL_LLVM=$LW_WORKSPACE/install/llvm/bin/" CROSS_COMPILE=wasm32-unknown-unknown- HOSTCC=gcc)
mkdir -p "$KBUILD"
"${MK[@]}" "${VARIANT}_defconfig"
# Enable 9P + our host-callback transport, plus devtmpfs for /dev/hvcN (the
# multi-tty consoles), plus POSIX file locking (flock/fcntl — sqlite et al;
# the base tinyconfig has it off), on top of the known-good defconfig.
"$KSRC/scripts/config" --file "$KBUILD/.config" \
	--enable CONFIG_NET --enable CONFIG_NET_9P --enable CONFIG_NET_9P_CB --enable CONFIG_9P_FS \
	--enable CONFIG_DEVTMPFS --enable CONFIG_DEVTMPFS_MOUNT \
	--enable CONFIG_FILE_LOCKING
"${MK[@]}" olddefconfig
"${MK[@]}" -j"$JOBS" vmlinux
"${MK[@]}" headers_install
mkdir -p "$INSTK/include"
cp -R "$KBUILD/usr/include/." "$INSTK/include"
cp "$KBUILD/vmlinux" "$INSTK/vmlinux.wasm"

# 4. musl (upstream URL works) + pc's musl patches (patches/musl/), layered
# on top of the harness's own wasm patch:
#   0001 clone varargs/tls/ctid — pthread_create's tls+ctid reach the kernel
#        (without it every pthread runs with TP=0 and exits/hangs the process)
#   0002 file-backed utmp/utmpx — musl stubs the API by design; BusyBox
#        getty/login record console sessions, wall/who/w/last read them
#   0003 exact-arity set*id — musl's generic 3-arg __setxid invocation is a
#        typed-call signature mismatch on wasm → kernel trap ("Aiee" panic)
# Per-patch reverse-check is safe here because the three touch disjoint files
# (unlike the kernel set above).
if [ ! -d "$LW_WORKSPACE/src/musl/.git" ]; then
	"$SH" fetch-musl
fi
for p in "$HERE"/patches/musl/[0-9]*.patch; do
	if ! git -C "$LW_WORKSPACE/src/musl" apply --reverse --check "$p" 2>/dev/null; then
		git -C "$LW_WORKSPACE/src/musl" apply "$p"
	fi
done

# 5. BusyBox from the mirror (see NOTE above) + the same wasm patch.
BSRC="$LW_WORKSPACE/src/busybox"
if [ ! -d "$BSRC/.git" ]; then
	git clone -b "$BUSYBOX_REF" --depth 1 --single-branch --no-tags "$BUSYBOX_URL" "$BSRC"
	git -C "$BSRC" -c user.email=pc@local -c user.name=pc \
		am < "$LW/patches/busybox/"0001-*.patch
fi

# 6. pc's /init (mounts /mnt/pc over 9P) into the initramfs template.
cp "$HERE/pc-init" "$LW/patches/initramfs/init"
chmod +x "$LW/patches/initramfs/init"

# 7. Build the rest of the userspace + package the initramfs.
for step in build-musl build-busybox-kernel-headers build-busybox build-initramfs; do
	"$SH" "$step"
done

# 8. Collect the artifacts pc vendors.
cp "$INSTK/vmlinux.wasm" "$HERE/vmlinux.wasm"
cp "$LW_WORKSPACE/install/initramfs-$VARIANT/initramfs.cpio.gz" "$HERE/initramfs.cpio.gz"
echo "Built: vendor/linux-wasm/{vmlinux.wasm,initramfs.cpio.gz} (variant=$VARIANT)"
