#!/usr/bin/env bash
set -euo pipefail
vendor_dir=$(cd "$(dirname "$0")" && pwd)
repo_dir=$(cd "$vendor_dir/../.." && pwd)
source_ref=f42d532527974a4504e644f6836946ad108d4133
build_dir=$(mktemp -d "${TMPDIR:-/tmp}/yore-yoga-build.XXXXXX")
trap 'rm -rf "$build_dir"' EXIT
# Physical paths avoid Emscripten's cache-relative source paths crossing /tmp symlinks.
build_dir=$(cd "$build_dir" && pwd -P)
if [[ $# -gt 0 ]]; then
  cp "$1" "$build_dir/source.tar.gz"
else
  curl -fsSL "https://codeload.github.com/react/yoga/tar.gz/$source_ref" -o "$build_dir/source.tar.gz"
fi
printf '%s  %s\n' 'e517cb487891b49bfc2b4801eb13e737c8ecff14a3e56a9a8f39b4ac30ce3297' "$build_dir/source.tar.gz" | shasum -a 256 -c -
tar -xzf "$build_dir/source.tar.gz" -C "$build_dir"
source_dir="$build_dir/yoga-$source_ref"
(cd "$source_dir" && patch --batch --forward -p1 < "$vendor_dir/current-grid.patch")
python3 "$source_dir/enums.py"
export EM_CACHE="${EM_CACHE:-$build_dir/em-cache}"
# The bundle's asserts and path comments name the source tree, not this machine.
export EM_COMPILER_WRAPPER="$vendor_dir/../prefix-map-clang.sh"
export PREFIX_MAPS="$EM_CACHE=/emscripten/cache $source_dir=/yoga"
emcmake cmake -S "$source_dir/javascript" -B "$build_dir/build" -G Ninja
cmake --build "$build_dir/build" -j 4
(cd "$source_dir" && bun build javascript/src/index.ts --target browser --format esm --outfile "$vendor_dir/yoga.mjs")
cd "$repo_dir"
bun --bun tsc --ignoreConfig "$source_dir/javascript/src/index.ts" --declaration --emitDeclarationOnly --outDir "$build_dir/types" --module esnext --moduleResolution bundler --target es2022 --skipLibCheck --allowImportingTsExtensions
mkdir -p "$vendor_dir/types"
cp -R "$build_dir/types/." "$vendor_dir/types/"
cp "$source_dir/LICENSE" "$vendor_dir/LICENSE"
printf 'export { default } from "./types/index.js";\nexport * from "./types/index.js";\n' > "$vendor_dir/yoga.d.mts"
bun scripts/renderer/check-yoga-grid.mjs "$vendor_dir/yoga.mjs"

bun "$vendor_dir/manifest.mjs"
