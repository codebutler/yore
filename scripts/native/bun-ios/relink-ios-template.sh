#!/bin/bash
# Relink an iOS Bun (bun-profile from `bun scripts/build.ts --profile=ios-simulator|ios`) with extra
# static archives whose entry points bun:ffi reaches through dlopen(process.execPath), then strip it
# as Bun's build does. The result is the template for `bun build --compile --aot
# --compile-executable-path=<it>`.
#
# usage: relink-ios-template.sh <bun checkout> <profile> <build dir> <out> <exports.txt> <archive.a>...
#   The build dir is the one the profile was built in (`--buildDir`), absolute.
set -euo pipefail
src="$1" profile="$2" build="$3" out="$4" exports="$5"
shift 5
[[ -f "$exports" ]] || { echo "no export list $exports" >&2; exit 1; }
cmd="$(cd "$src" && bun scripts/build.ts --profile="$profile" --buildDir="$build" -t commands bun-profile 2>/dev/null | grep -m1 '@bun-profile.rsp')"
[[ -n "$cmd" ]] || { echo "no link command for $profile" >&2; exit 1; }
# Bun's own output name, its linker map and its LTO object path become ours.
cmd="${cmd/ -o bun-profile/ -o $out.profile}"
cmd="${cmd//-Wl,-map,$build\/bun-profile.linker-map/-Wl,-map,$out.linker-map}"
cmd="${cmd//-Wl,-object_path_lto,$build\/bun-profile.lto.o/-Wl,-object_path_lto,$out.lto.o}"
undefs=()
while read -r sym; do [[ -n "$sym" ]] && undefs+=("-Wl,-u,$sym"); done <"$exports"
(cd "$build" && eval "$cmd" "$@" -Wl,-exported_symbols_list,"$exports" "${undefs[@]}")
llvm-strip --strip-all --strip-debug --discard-all --remove-section=__TEXT,__eh_frame \
  --remove-section=__TEXT,__unwind_info --remove-section=__TEXT,__gcc_except_tab "$out.profile" -o "$out"
codesign --force --sign - "$out"
# The dyld export trie (what dlsym reads; strip leaves it). Read whole: `grep -q` closing the pipe early fails under pipefail.
exported="$(dyld_info -exports "$out")"
while read -r sym; do
  [[ -z "$sym" ]] || grep -q "[[:space:]]$sym\$" <<<"$exported" || { echo "$sym is not exported from $out" >&2; exit 1; }
done <"$exports"
ls -la "$out"
