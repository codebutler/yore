#!/usr/bin/env bash
# Source-only build: no ghostty-web npm package, no bundled prebuilt engine.
set -euo pipefail
DEST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GHOSTTY_WEB_REF=d04d6f861014d989cb6280e660fb8a272a89053d
GHOSTTY_REF=637f8efe3a25239a18d2c83f6db3fcfe2f999be5
GHOSTTY_UPSTREAM_REF=35a81a980bb9fce09a1ea762a68b55f8eb3477ed

scratch="$(mktemp -d "${TMPDIR:-/tmp}/yore-ghostty.XXXXXX")"
trap '[[ -z "$scratch" ]] || rm -rf "$scratch"' EXIT
if [[ -n "${GHOSTTY_WEB_SOURCE:-}" ]]; then
  source_dir="$(cd "$GHOSTTY_WEB_SOURCE" && pwd)"
  ln -s "$source_dir" "$scratch/source"
else
  source_dir="$scratch/source"
  git init -q "$source_dir"
  git -C "$source_dir" remote add origin https://github.com/codebutler/ghostty-web.git
  git -C "$source_dir" fetch --depth 1 origin "$GHOSTTY_WEB_REF"
  git -C "$source_dir" checkout -q --detach FETCH_HEAD
fi
[[ "$(git -C "$source_dir" rev-parse HEAD)" == "$GHOSTTY_WEB_REF" ]] || {
  echo "Ghostty browser source must be at $GHOSTTY_WEB_REF" >&2; exit 1;
}
git -C "$source_dir" diff --quiet HEAD --ignore-submodules=all || {
  echo 'Ghostty browser source has uncommitted changes' >&2; exit 1;
}
[[ "$(git -C "$source_dir" rev-parse HEAD:ghostty)" == "$GHOSTTY_REF" ]] || {
  echo 'Unexpected Ghostty engine submodule' >&2; exit 1;
}
bash "$source_dir/scripts/build-wasm.sh"
cp "$DEST/entry.mjs" "$scratch/entry.mjs"
bun build "$scratch/entry.mjs" --target=browser --format=esm --minify-whitespace \
  --banner '// @ts-nocheck' --outfile="$DEST/ghostty.mjs"
cp "$source_dir/ghostty-vt.wasm" "$DEST/ghostty-vt.wasm"
{
  cat "$source_dir/LICENSE"
  printf '\n\nGhostty engine license:\n\n'
  cat "$source_dir/ghostty/LICENSE"
  printf '\n\nWuffs license:\n\n'
  cat "$source_dir/ghostty/zig-pkg/N-V-__8AAP5JWgCGP_AD0teWpa4krRvE9VPZzvviGdbmN4jI/LICENSE"
  printf '\n\nuucode license:\n\n'
  cat "$source_dir"/ghostty/zig-pkg/uucode-*/LICENSE.md
} > "$DEST/LICENSE"
cat > "$DEST/SOURCE.md" <<EOF
# Ghostty — source provenance

The engine is built from **ghostty-org/ghostty**, not an npm WASM artifact.

| Source | Exact revision |
|---|---|
| ghostty-org/ghostty upstream | \`$GHOSTTY_UPSTREAM_REF\` (1.3.2-dev) |
| codebutler/ghostty | \`$GHOSTTY_REF\` |
| codebutler/ghostty-web browser bridge | \`$GHOSTTY_WEB_REF\` |

The engine fork enables direct Kitty transfers on freestanding targets and
bundles Ghostty's Wuffs PNG decoder. The browser bridge is based on the native
C-API integration from diegosouzapw/ghostty-web at
\`faf6fbd055f5768923b3df659f3968c2abbab4a1\`, adapted to current upstream.
Maintained changes live in the codebutler forks; no pc-local patch stack.
The bridge exposes a generic public API. Application export selection and
bundle options live here in \`entry.mjs\` and \`build.sh\`.

Rebuild with Bun and Zig **0.16.0**:

\`\`\`sh
ZIG=/path/to/zig bash vendor/ghostty/build.sh
\`\`\`

This clones pinned sources and compiles the engine and browser bridge without
installing npm packages. \`GHOSTTY_WEB_SOURCE\` may point at a clean local
checkout of the same pinned commit. \`vendor/build.sh\` leaves this build alone.

Generated files: \`ghostty.mjs\`, \`ghostty-vt.wasm\`, \`LICENSE\`, \`SOURCE.md\`.
The JS loads the WASM beside itself on the same origin; both are checked in
for offline use. Do not edit generated artifacts.

Supported image path: Kitty direct RGB/RGBA/PNG, chunks, queries, placement,
cropping, offsets, z layers, scrollback, deletion and image replacement.
Images are capped at 64 MiB per terminal screen. File/shared-memory transfers,
animation playback, Sixel and iTerm2 graphics are not supported.
EOF
