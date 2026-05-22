#!/usr/bin/env bash
# Vendor @tanstack/table-core from npm — the framework-agnostic state
# core that backs <cb-table>. We render the DOM ourselves; this package
# only handles sort / filter / column-sizing / column-order / row-
# selection state machines.
#
# Usage:
#   ./build.sh                       # default version
#   TABLE_VERSION=8.21.3 ./build.sh
#
# We pin a specific 8.x version. Bumping = edit TABLE_VERSION below (or
# pass via env), re-run, commit the diff.

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

TABLE_VERSION="${TABLE_VERSION:-8.21.3}"
REGISTRY="${TABLE_REGISTRY:-https://registry.npmjs.org}"

log() { printf '\033[1;36m[vendor-tanstack-table]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[vendor-tanstack-table]\033[0m %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null || die "curl missing"
command -v tar  >/dev/null || die "tar missing"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/vendor-tanstack-table.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

log "fetching @tanstack/table-core@$TABLE_VERSION"
curl -fsSL "$REGISTRY/@tanstack/table-core/-/table-core-$TABLE_VERSION.tgz" \
  -o "$WORK/table-core.tgz" \
  || die "failed to download tarball"
mkdir -p "$WORK/pkg"
tar -xzf "$WORK/table-core.tgz" -C "$WORK/pkg"
[[ -d "$WORK/pkg/package/build" ]] || die "tarball missing build/ — upstream layout changed"

# table-core ships several module variants under build/. We want the ESM
# build at build/lib/index.mjs which is a single self-contained bundle
# (no internal cross-file imports).
ENTRY="$WORK/pkg/package/build/lib/index.mjs"
[[ -f "$ENTRY" ]] || die "expected entry not found: build/lib/index.mjs"

log "writing vendored files"
rm -rf "$VENDOR_DIR/lib"
mkdir -p "$VENDOR_DIR/lib"
cp "$ENTRY" "$VENDOR_DIR/lib/index.mjs"
cp "$WORK/pkg/package/LICENSE" "$VENDOR_DIR/LICENSE" 2>/dev/null \
  || cp "$WORK/pkg/package/license.md" "$VENDOR_DIR/LICENSE" 2>/dev/null \
  || die "no LICENSE found in tarball"

# Hard-code dev-mode env guards. The dist bundle gates debug warnings
# behind `process.env.NODE_ENV !== 'production'`. In a browser there
# is no `process` global, so those branches would throw ReferenceError
# at runtime — and they also break TS's checked-JS pass on this file.
# Replacing with the literal string lets the dead branches fold out.
if grep -q 'process\.env\.NODE_ENV' "$VENDOR_DIR/lib/index.mjs"; then
  log "stripping process.env.NODE_ENV guards"
  sed -i.bak "s/process\\.env\\.NODE_ENV/'production'/g" "$VENDOR_DIR/lib/index.mjs"
  # The substitution leaves always-false comparisons like
  # `'production' === 'development'` which TS's checked-JS flags as
  # mismatched-literal warnings. Collapse them to plain `false` so
  # typecheck stays clean and the dead branches drop out.
  sed -i.bak "s/'production' === 'development'/false/g" "$VENDOR_DIR/lib/index.mjs"
  sed -i.bak "s/'production' !== 'production'/false/g" "$VENDOR_DIR/lib/index.mjs"
  rm -f "$VENDOR_DIR/lib/index.mjs.bak"
fi
if grep -q 'process\.' "$VENDOR_DIR/lib/index.mjs"; then
  die "stray Node-only \`process\` reference survived patching — inspect lib/index.mjs"
fi

# Sanity-check: no bare-specifier imports should remain. The lib build
# already inlines everything from the source tree, but verify.
if grep -E 'from\s*"[^./]' "$VENDOR_DIR/lib/index.mjs" >/dev/null; then
  log "stray bare-specifier imports detected:"
  grep -nE 'from\s*"[^./]' "$VENDOR_DIR/lib/index.mjs" >&2
  die "vendored bundle is not self-contained"
fi

# Provenance.
log "writing SOURCE.md"
TABLE_SHASUM=$(curl -fsSL "$REGISTRY/@tanstack/table-core/$TABLE_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')

cat > "$VENDOR_DIR/SOURCE.md" <<EOF
# Vendored @tanstack/table-core — provenance

Vendored by \`vendor/tanstack-table/build.sh\` on $(date -u +"%Y-%m-%dT%H:%M:%SZ").

**Do not hand-edit files in this directory — re-run \`build.sh\` instead.**

\`@tanstack/table-core\` is the framework-agnostic state core for
TanStack Table v8. It exposes \`createTable\`, the row-model helpers
(\`getCoreRowModel\`, \`getSortedRowModel\`, \`getFilteredRowModel\`, etc.),
and column / sorting / sizing utilities. It does **not** render — the
\`<cb-table>\` component in \`js/components/cb-table.js\` consumes the
state and renders the DOM itself.

- Upstream: https://github.com/TanStack/table
- Version:  $TABLE_VERSION
- Tarball:  \`@tanstack/table-core@$TABLE_VERSION\` shasum $TABLE_SHASUM
- License:  MIT (see \`LICENSE\`)

Layout:
- \`lib/index.mjs\` — single-file ESM bundle. Imported statically by
  \`js/components/cb-table.js\`.

Reproduce:
\`\`\`
vendor/tanstack-table/build.sh
TABLE_VERSION=$TABLE_VERSION vendor/tanstack-table/build.sh
\`\`\`

Updating: bump \`TABLE_VERSION\` in \`build.sh\` (or pass via env), re-run,
commit the diff. The script bails loudly if upstream restructures
\`build/\`.
EOF

log "vendored:"
( cd "$VENDOR_DIR" && wc -c lib/index.mjs )
log "done"
