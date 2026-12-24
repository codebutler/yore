#!/bin/bash
# Builds the pinned ANGLE for Linux inside the build container (Containerfile):
# WebGL's rules over the system's OpenGL ES, which it opens through the system's
# EGL (vendor/angle/native-linux.gn).
#   build-angle.sh           into $YORE_LINUX_CACHE/native/lib/angle
#   build-angle.sh --probe   everything but the compile: fetches the sources,
#                            makes the build's files, and compiles one file
# The sources are ANGLE's own, unchanged. Its build is made for Google's clang;
# the container's is an ordinary one, so a compiler of ours stands before it that
# leaves out the options it does not know.
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
cache="${YORE_LINUX_CACHE:-/b}/angle-cache"
native="${YORE_LINUX_CACHE:-/b}/native"
bun="${YORE_LINUX_BUN:-$(command -v bun || echo "${YORE_LINUX_CACHE:-/b}/bun/bun")}"
machine="$(uname -m)"
case "$machine" in aarch64) cpu=arm64 ;; x86_64) cpu=x64 ;; *) echo "unsupported CPU" >&2; exit 1 ;; esac
probe=0
[ "${1:-}" != --probe ] || probe=1

"$bun" "$here/scripts/native/build-angle-dependencies.mjs" --cache "$cache" --sources --fetch
angle="$cache/angle" out=out/NativeLinux tools="$cache/tools"

# The GN that ANGLE's own dependencies name: Arch's may be older than its build files.
pinned() { "$bun" -e 'const { gn } = await Bun.file(process.argv[1]).json(); console.log(gn[process.argv[2]][process.argv[3]]);' "$here/vendor/angle/linux.json" "$machine" "$1"; }
sum="$(pinned sha256)"
if [ "$(cat "$tools/gn.sha256" 2>/dev/null)" != "$sum" ]; then
  mkdir -p "$tools"
  curl -fsSL "$(pinned url)" -o "$tools/gn.zip"
  echo "$sum  $tools/gn.zip" | sha256sum -c -
  unzip -qo "$tools/gn.zip" gn -d "$tools"
  rm "$tools/gn.zip"
  echo "$sum" > "$tools/gn.sha256"
fi

# A folder laid out as the one of Google's clang.
version="$(basename "$(clang -print-resource-dir)")"
llvm="$tools/llvm"
rm -rf "$llvm"
mkdir -p "$llvm/bin" "$llvm/lib/clang/$version/lib/$machine-unknown-linux-gnu"
for tool in lld ld.lld llvm-ar llvm-nm llvm-objcopy llvm-readelf llvm-strip; do ln -s "$(command -v $tool)" "$llvm/bin/$tool"; done
ln -s "$(gcc -print-libgcc-file-name)" "$llvm/lib/clang/$version/lib/$machine-unknown-linux-gnu/libclang_rt.builtins.a"
# Options that clang's newest versions brought, one a line.
unknown=()
while read -r option; do
  # shellcheck disable=SC2086 # An option of two words is two.
  clang $option -x c -c /dev/null -o /dev/null 2>/dev/null || unknown+=("$option")
done <<'OPTIONS'
-fno-lifetime-dse
-fdiagnostics-show-inlining-chain
-mllvm -split-threshold-for-reg-with-hint=0
-mllvm -instcombine-lower-dbg-declare=0
-Wa,--crel,--allow-experimental-crel
OPTIONS
echo "[angle] clang $version does not know: ${unknown[*]:-nothing new}"
for name in clang clang++; do
  {
    echo '#!/bin/bash'
    echo 'words=()'
    echo 'while [ $# -gt 0 ]; do'
    echo '  case "$1 ${2:-}" in'
    for option in "${unknown[@]}"; do
      case "$option" in
        *' '*) echo "    '$option') shift 2; continue ;;" ;;
        *) echo "    '$option '*) shift; continue ;;" ;;
      esac
    done
    echo '  esac'
    echo '  words+=("$1"); shift'
    echo 'done'
    echo "exec $(command -v $name) \"\${words[@]}\""
  } > "$llvm/bin/$name"
  chmod 755 "$llvm/bin/$name"
done

cd "$angle"
mkdir -p "$out"
{
  cat "$here/vendor/angle/native-linux.gn"
  echo "target_cpu = \"$cpu\""
  echo "clang_base_path = \"$llvm\""
  echo "clang_version = \"$version\""
} > "$out/args.new"
cmp -s "$out/args.new" "$out/args.gn" && rm "$out/args.new" || mv "$out/args.new" "$out/args.gn"
"$tools/gn" gen "$out" --fail-on-unused-args
if [ "$probe" = 1 ]; then
  echo "[angle] $(ninja -C "$out" -n libEGL libGLESv2 | tail -1)"
  ninja -C "$out" obj/angle_common/mathutil.o
  exit
fi
ninja -C "$out" -j "${JOBS:-4}" libEGL libGLESv2
# In a folder of their own, by names the system's (`libEGL.so.1`) do not have.
install -Dm 755 -t "$native/lib/angle" "$out/libEGL.so" "$out/libGLESv2.so"
strip --strip-unneeded "$native"/lib/angle/*.so
ls -la "$native/lib/angle"
