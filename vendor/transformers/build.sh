#!/usr/bin/env bash
# Vendor @huggingface/transformers as a single-file ESM bundle, plus the
# ONNX Runtime wasm artifacts it loads at runtime. Re-run after bumping
# TRANSFORMERS_VERSION and commit the regenerated files.
#
# Usage:
#   ./build.sh                            # default version
#   TRANSFORMERS_VERSION=4.2.0 ./build.sh
#
# Even though the npm tarball ships a pre-built dist/transformers.web.js,
# that file externalizes onnxruntime-web and onnxruntime-common as bare
# specifiers — it would not resolve in a browser. We re-bundle it with
# esbuild (after `bun install` resolves the deps) to inline those imports,
# producing a fully self-contained ESM module. ORT wasm files come from
# the exact onnxruntime-web version pinned in transformers' package.json
# dependencies, so the wasm-loader code in the bundle matches the wasm
# artifacts we ship.

set -euo pipefail
VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

TRANSFORMERS_VERSION="${TRANSFORMERS_VERSION:-4.2.0}"
TRANSFORMERS_REGISTRY="${TRANSFORMERS_REGISTRY:-https://registry.npmjs.org}"
# Internal alias so the rest of the script stays terse.
REGISTRY="$TRANSFORMERS_REGISTRY"

log() { printf '\033[1;36m[vendor-transformers]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[vendor-transformers]\033[0m %s\n' "$*" >&2; exit 1; }

command -v curl    >/dev/null || die "curl missing"
command -v tar     >/dev/null || die "tar missing"
command -v python3 >/dev/null || die "python3 missing"
command -v bun     >/dev/null || die "bun missing (install from https://bun.sh)"
command -v bunx    >/dev/null || die "bunx missing (project rule: use bunx, not npx)"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/vendor-transformers.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# ---------------------------------------------------------------------------
# 1. Download @huggingface/transformers
# ---------------------------------------------------------------------------
log "fetching @huggingface/transformers@$TRANSFORMERS_VERSION"
TARBALL_URL="$REGISTRY/@huggingface/transformers/-/transformers-$TRANSFORMERS_VERSION.tgz"
curl -fsSL "$TARBALL_URL" -o "$WORK/transformers.tgz" \
  || die "download failed: $TARBALL_URL"
mkdir -p "$WORK/pkg"
tar -xzf "$WORK/transformers.tgz" -C "$WORK/pkg"

PKG="$WORK/pkg/package"
[[ -f "$PKG/package.json" ]] || die "package.json missing — upstream layout changed"

# The "default" export condition in package.json points at dist/transformers.web.js.
# Esbuild re-bundles this to inline the externalized onnxruntime-* imports.
ENTRY="$PKG/dist/transformers.web.js"
[[ -f "$ENTRY" ]] || die "entry $ENTRY missing — upstream layout changed; check dist/"

# ---------------------------------------------------------------------------
# 2. Install runtime deps so esbuild can resolve onnxruntime-web /
#    onnxruntime-common bare imports.
# ---------------------------------------------------------------------------
log "installing runtime deps with bun (needed for esbuild to resolve onnxruntime-*)"
( cd "$PKG" && bun install --no-save >/dev/null ) \
  || die "bun install failed"
[[ -d "$PKG/node_modules/onnxruntime-web" ]]    || die "onnxruntime-web not installed"
[[ -d "$PKG/node_modules/onnxruntime-common" ]] || die "onnxruntime-common not installed"

# ---------------------------------------------------------------------------
# 3. Bundle with esbuild → transformers.mjs
# ---------------------------------------------------------------------------
log "bundling with esbuild → transformers.mjs"
OUT="$VENDOR_DIR/transformers.mjs"
( cd "$PKG" && bunx --bun esbuild "$ENTRY" \
    --bundle \
    --format=esm \
    --target=es2022 \
    --platform=browser \
    --outfile="$OUT" \
    --legal-comments=none ) \
  || die "esbuild failed"

# ---------------------------------------------------------------------------
# 4. Verify the bundle is self-contained and exports what we use.
# ---------------------------------------------------------------------------
log "verifying bundle"

# No top-level bare-specifier imports — every external dep should be inlined.
# Match `import ... "non-relative"` or `import ... 'non-relative'`. Lines like
# doc comments or string literals don't start with `import`, so anchoring on
# `^import` keeps this precise.
if grep -nE '^import\s' "$OUT" >/dev/null; then
  log "stray top-level imports detected:"
  grep -nE '^import\s' "$OUT" >&2
  die "bundle is not self-contained — esbuild left bare imports unresolved"
fi

# Parse the final `export { ... }` block and check the *public* names
# (right-hand side of `as`, or the bare identifier if there is no `as`).
# Esbuild renames local bindings to avoid collisions — e.g. `pipeline2 as
# pipeline` — and the `2` suffix is not stable across esbuild versions or
# upstream internals. Checking against the public name keeps this guard
# valid regardless of how esbuild mangles the local.
python3 - "$OUT" <<'PY' || die "bundle export verification failed"
import re, sys
src = open(sys.argv[1]).read()
matches = list(re.finditer(r'export\s*\{([^}]+)\}', src))
if not matches:
    sys.exit("no `export { ... }` block found")
exported = set()
for entry in matches[-1].group(1).split(','):
    entry = entry.strip()
    if not entry:
        continue
    # "pipeline2 as pipeline" → "pipeline"; "TextStreamer" → "TextStreamer".
    exported.add(re.split(r'\s+as\s+', entry)[-1].strip())
required = {'pipeline', 'TextStreamer', 'env'}
missing = required - exported
if missing:
    sys.exit(f"bundle missing public exports: {sorted(missing)}")
PY

# ---------------------------------------------------------------------------
# 5. Discover the onnxruntime-web version pinned by this transformers release
# ---------------------------------------------------------------------------
ORT_VERSION=$(python3 -c '
import json, re, sys
with open(sys.argv[1]) as f:
    d = json.load(f)
deps = d.get("dependencies", {})
v = deps.get("onnxruntime-web")
if not v:
    sys.exit("onnxruntime-web not in dependencies")
# Strip semver range operators (^, ~, >=, etc.)
print(re.sub(r"^[^0-9]*", "", v))
' "$PKG/package.json") || die "could not determine onnxruntime-web version"
log "onnxruntime-web version pinned by transformers: $ORT_VERSION"

# ---------------------------------------------------------------------------
# 6. Copy ORT wasm + mjs files from the installed onnxruntime-web/dist.
#    (Same artifacts the bundled loader code expects to fetch at runtime.)
# ---------------------------------------------------------------------------
ORT_DIST="$PKG/node_modules/onnxruntime-web/dist"
[[ -d "$ORT_DIST" ]] || die "onnxruntime-web/dist missing — bun install incomplete"

# The web bundle's wasm loader references four files at runtime:
#   ort-wasm-simd-threaded.{mjs,wasm}           — used on Safari
#   ort-wasm-simd-threaded.asyncify.{mjs,wasm}  — used on all other browsers
# Copy both sets so the app works cross-browser.
rm -rf "$VENDOR_DIR/ort"
mkdir -p "$VENDOR_DIR/ort"

WASM_FILES=(
  "ort-wasm-simd-threaded.mjs"
  "ort-wasm-simd-threaded.wasm"
  "ort-wasm-simd-threaded.asyncify.mjs"
  "ort-wasm-simd-threaded.asyncify.wasm"
)
for f in "${WASM_FILES[@]}"; do
  [[ -f "$ORT_DIST/$f" ]] || die "expected ORT file missing: $f — upstream layout changed"
  cp "$ORT_DIST/$f" "$VENDOR_DIR/ort/"
  log "  copied ort/$f ($(wc -c < "$ORT_DIST/$f") bytes)"
done

# ---------------------------------------------------------------------------
# 7. Copy LICENSE
# ---------------------------------------------------------------------------
[[ -f "$PKG/LICENSE" ]] || die "LICENSE missing from tarball"
cp "$PKG/LICENSE" "$VENDOR_DIR/LICENSE"

# ---------------------------------------------------------------------------
# 8. Fetch provenance shasums and write SOURCE.md
# ---------------------------------------------------------------------------
log "fetching provenance shasums"
# Note: `set -e` does NOT propagate failures inside `$(...)` on the RHS of a
# simple assignment, so each shasum fetch needs an explicit `|| die` plus an
# emptiness check (curl could 200 with empty body, or python3 could parse a
# non-error response that's missing the dist.shasum field).
SHASUM="$(curl -fsSL "$REGISTRY/@huggingface/transformers/$TRANSFORMERS_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')" \
  || die "failed to fetch transformers shasum"
[[ -n "$SHASUM" ]] || die "empty shasum for transformers — bad registry response?"

ORT_SHASUM="$(curl -fsSL "$REGISTRY/onnxruntime-web/$ORT_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')" \
  || die "failed to fetch onnxruntime-web shasum"
[[ -n "$ORT_SHASUM" ]] || die "empty shasum for onnxruntime-web — bad registry response?"

cat > "$VENDOR_DIR/SOURCE.md" <<EOF
# Vendored @huggingface/transformers — provenance

Vendored by \`vendor/transformers/build.sh\` on $(date -u +"%Y-%m-%dT%H:%M:%SZ").

**Do not hand-edit \`transformers.mjs\` or \`ort/*\` — re-run \`build.sh\`.**
The script is the source of truth. Hand-edits are silently clobbered on
the next re-vendor.

- Upstream:  https://github.com/huggingface/transformers.js
- Version:   $TRANSFORMERS_VERSION
- Tarball:   shasum $SHASUM
- License:   Apache-2.0 (see LICENSE)

ORT runtime:
- Package:   onnxruntime-web@$ORT_VERSION
- Tarball:   shasum $ORT_SHASUM

Layout:
- \`transformers.mjs\`              — single-file ESM bundle. Built by re-bundling
                                     \`dist/transformers.web.js\` from the npm
                                     tarball with esbuild to inline the
                                     externalized onnxruntime-web /
                                     onnxruntime-common imports.
- \`ort/ort-wasm-simd-threaded.{mjs,wasm}\`          — ORT wasm for Safari.
- \`ort/ort-wasm-simd-threaded.asyncify.{mjs,wasm}\` — ORT wasm for all other browsers.

At runtime, \`js/apps/butler/worker.js\` sets
\`env.backends.onnx.wasm.wasmPaths\` to a URL pointing at \`vendor/transformers/ort/\`
so no CDN is contacted for the ORT runtime. (The bundle's default points
\`wasmPaths\` at jsdelivr; the worker overrides this before any inference
call, so jsdelivr is never actually contacted.) Model weights still come
from huggingface.co on first launch (cached in the browser thereafter).

ORT version is auto-detected from transformers' own \`package.json\` dependencies —
bump \`TRANSFORMERS_VERSION\` and re-run to stay in sync.

Reproduce:
\`\`\`
vendor/transformers/build.sh
TRANSFORMERS_VERSION=$TRANSFORMERS_VERSION vendor/transformers/build.sh
\`\`\`
EOF

log "done — bundle $(wc -c < "$VENDOR_DIR/transformers.mjs") bytes, ort/ has $(ls "$VENDOR_DIR/ort" | wc -l) files"
