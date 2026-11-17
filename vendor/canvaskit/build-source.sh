#!/usr/bin/env bash
set -euo pipefail

SKIA_COMMIT=e2def78fa232884d4aedcf3ad92d4a0dd673b898
EMSDK_COMMIT=c69d433d8509c5c64564c2f0d054bf102a5cf67e
IMAGE=docker.io/emscripten/emsdk@sha256:8acec700a48dbff5250afc1e3ee545b7c002b689043ee82c277de6481a237fd7
HERE=$(cd "$(dirname "$0")" && pwd)
SOURCE=${1:-}
if [[ -z "$SOURCE" ]]; then
  echo "usage: vendor/canvaskit/build-source.sh <clean-skia-source-checkout>" >&2
  exit 2
fi
SOURCE=$(cd "$SOURCE" && pwd)
[[ $(git -C "$SOURCE" rev-parse HEAD) == "$SKIA_COMMIT" ]]
git -C "$SOURCE" diff --quiet
git -C "$SOURCE" diff --cached --quiet
(cd "$SOURCE" && GIT_SYNC_DEPS_SKIP_EMSDK=1 python3 tools/git-sync-deps)
[[ $(git -C "$SOURCE/third_party/externals/emsdk" rev-parse HEAD) == "$EMSDK_COMMIT" ]]
[[ $(shasum -a 256 "$HERE/patches/css-line-height.patch" | cut -d' ' -f1) == 40746d8b083d8269c0e7f3849a9c5ef7e67e3a5eae673246df5fca13e760dd61 ]]
[[ $(shasum -a 256 "$HERE/patches/memory.patch" | cut -d' ' -f1) == 7183b206ae5e71b942bf72fce59e9bec695b9c94ddf8942dea8983d2ae3f4bc9 ]]
[[ $(shasum -a 256 "$HERE/patches/mesh.patch" | cut -d' ' -f1) == be8dda7c1495edf83ce668bdf5ad3e09a1419a0c8ba20d847174fe306bd39272 ]]
[[ $(shasum -a 256 "$HERE/patches/paragraph-cache-unresolved.patch" | cut -d' ' -f1) == edb094494d0752576ec1c13d451e8ac6f0ff258babc0e54ced993aa44659b589 ]]
[[ $(shasum -a 256 "$HERE/patches/svg.patch" | cut -d' ' -f1) == 69247c3d75887345e256e85653f4172444ba887dd0ca9c1486fdbb574d080352 ]]
git -C "$SOURCE" apply --check "$HERE/patches/css-line-height.patch"
git -C "$SOURCE" apply --check "$HERE/patches/memory.patch"
git -C "$SOURCE" apply "$HERE/patches/css-line-height.patch"
git -C "$SOURCE" apply "$HERE/patches/memory.patch"
# Applies on top of the line-height patch, which also edits index.d.ts.
git -C "$SOURCE" apply --check "$HERE/patches/mesh.patch"
git -C "$SOURCE" apply "$HERE/patches/mesh.patch"
# Applies on top of the line-height patch, which also edits ParagraphCache.cpp.
git -C "$SOURCE" apply --check "$HERE/patches/paragraph-cache-unresolved.patch"
git -C "$SOURCE" apply "$HERE/patches/paragraph-cache-unresolved.patch"
# Applies on top of the others (it extends compile.sh, BUILD.gn and index.d.ts).
git -C "$SOURCE" apply --check "$HERE/patches/svg.patch"
git -C "$SOURCE" apply "$HERE/patches/svg.patch"

docker run --rm --platform linux/amd64 -v "$SOURCE:/src" -w /src "$IMAGE" \
  bash -lc 'third_party/externals/emsdk/emsdk install 4.0.7 &&
    third_party/externals/emsdk/emsdk activate 4.0.7 &&
    source third_party/externals/emsdk/emsdk_env.sh &&
    emcc --version | head -1 | grep -F "4.0.7" &&
    bash modules/canvaskit/compile.sh release no_skottie no_sksl_trace no_alias_font \
      no_effects_deserialization no_encode_jpeg no_encode_webp legacy_draw_vertices no_embedded_font svg'

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
cp "$SOURCE/out/canvaskit_wasm/canvaskit.js" "$STAGE/canvaskit.cjs"
cp "$SOURCE/out/canvaskit_wasm/canvaskit.wasm" "$STAGE/canvaskit.wasm"
cp "$SOURCE/modules/canvaskit/npm_build/types/index.d.ts" "$STAGE/canvaskit.d.cts"
cp "$SOURCE/LICENSE" "$STAGE/LICENSE"
bun "$HERE/write-source-manifest.mjs" "$STAGE"
cp "$STAGE"/{canvaskit.cjs,canvaskit.wasm,canvaskit.d.cts,LICENSE,manifest.json} "$HERE/"

# Browser and native worker hosts import this generated factory statically.
bun "$HERE/../../scripts/vendor-engine-modules.mjs" canvaskit
