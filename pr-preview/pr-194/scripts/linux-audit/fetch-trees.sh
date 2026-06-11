#!/usr/bin/env bash
# fetch-trees.sh — fetch the EXACT musl + kernel sources the committed
# linux-wasm artifacts are built from, patched with pc's patches, into
# scripts/linux-audit/.trees/. This is sources-only — NO toolchain / LLVM
# build — so the static audits (syscall-arity.mjs) can run in ~30s on a fresh
# container. (Companion to vendor/linux-wasm/build.sh, which does the same
# fetch+patch as part of a full build; this is the cheap subset.)
#
# Pins mirror vendor/linux-wasm/build.sh + SOURCE.md. Override via env:
#   LW_REF, KERNEL_REF, MUSL_REF, *_URL, AUDIT_TREES.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
VENDOR="$HERE/../../vendor/linux-wasm"
TREES="${AUDIT_TREES:-$HERE/.trees}"

LW_UPSTREAM_URL="${LW_UPSTREAM_URL:-https://github.com/joelseverin/linux-wasm.git}"
LW_REF="${LW_REF:-3103d5c877a8f6251b4b451c866a46941fd1fab3}"
KERNEL_URL="${KERNEL_URL:-https://github.com/joelseverin/linux.git}"
KERNEL_REF="${KERNEL_REF:-039e5f3e583f56f329657d1fe9945510dba10f41}"
MUSL_URL="${MUSL_URL:-https://git.musl-libc.org/git/musl}"
MUSL_REF="${MUSL_REF:-v1.2.5}"

mkdir -p "$TREES"
HARNESS="$TREES/linux-wasm"
KERNEL="$TREES/kernel"
MUSL="$TREES/musl"

retry() { for a in 1 2 3 4; do "$@" && return 0; echo "retry $a: $*" >&2; sleep $((a*2)); done; return 1; }

# 1. linux-wasm harness (provides the base musl wasm patch fetch-musl applies).
if [ ! -d "$HARNESS/.git" ]; then
	retry git clone "$LW_UPSTREAM_URL" "$HARNESS"
	git -C "$HARNESS" checkout -q "$LW_REF"
fi

# 2. Kernel: pinned SHA, depth 1 (same as build.sh step 3), then pc's patches.
if [ ! -d "$KERNEL/.git" ]; then
	rm -rf "$KERNEL"; mkdir -p "$KERNEL"
	git -C "$KERNEL" init -q
	git -C "$KERNEL" remote add origin "$KERNEL_URL"
	retry git -C "$KERNEL" fetch --depth 1 --no-tags origin "$KERNEL_REF"
	git -C "$KERNEL" checkout -q FETCH_HEAD
	# All-or-nothing (0002/0003 overlap in hvc_wasm.c) — same logic as build.sh.
	first=("$VENDOR"/patches/[0-9]*.patch)
	if git -C "$KERNEL" apply --check "${first[0]}" 2>/dev/null; then
		for p in "$VENDOR"/patches/[0-9]*.patch; do git -C "$KERNEL" apply "$p"; done
	fi
fi

# 3. musl: v1.2.5 + the harness's wasm patch + pc's musl patches.
if [ ! -d "$MUSL/.git" ]; then
	retry git clone -b "$MUSL_REF" --depth 1 --single-branch --no-tags "$MUSL_URL" "$MUSL"
	git -C "$MUSL" -c user.email=pc@local -c user.name=pc \
		am < "$HARNESS/patches/musl/"0001-NOMERGE-*.patch
	for p in "$VENDOR"/patches/musl/[0-9]*.patch; do
		git -C "$MUSL" apply "$p"
	done
fi

echo "Trees ready under $TREES:"
echo "  musl   $(git -C "$MUSL" rev-parse --short HEAD) + pc musl patches"
echo "  kernel $(git -C "$KERNEL" rev-parse --short HEAD) + pc kernel patches"
echo
echo "Run:  bun $HERE/syscall-arity.mjs"
