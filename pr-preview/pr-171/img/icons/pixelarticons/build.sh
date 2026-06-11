#!/usr/bin/env bash
# Vendor pixelarticons from npm. Downloads the published tarball, extracts
# the SVGs into this directory (alongside LICENSE), and writes SOURCE.md.
# Preserves the `v1/` subdirectory of upstream v1.8.2 icons backported into
# our app (see top of dir for which ones).
#
# Usage:
#   ./build.sh                           # default version
#   PIXELARTICONS_VERSION=2.1.1 ./build.sh
#
# Re-run after bumping PIXELARTICONS_VERSION, then re-run
# scripts/build-icon-manifest.py so the Glyphs app picks up the new set.

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

PIXELARTICONS_VERSION="${PIXELARTICONS_VERSION:-2.1.1}"
REGISTRY="${PIXELARTICONS_REGISTRY:-https://registry.npmjs.org}"

log() { printf '\033[1;36m[vendor-pixelarticons]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[vendor-pixelarticons]\033[0m %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null || die "curl missing"
command -v tar  >/dev/null || die "tar missing"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/vendor-pixelarticons.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

URL="$REGISTRY/pixelarticons/-/pixelarticons-$PIXELARTICONS_VERSION.tgz"
log "fetching pixelarticons@$PIXELARTICONS_VERSION"
curl -fsSL "$URL" -o "$WORK/pkg.tgz" || die "failed to download $URL"
tar -xzf "$WORK/pkg.tgz" -C "$WORK"
[[ -d "$WORK/package/svg" ]] || die "tarball missing package/svg/"

# Wipe existing top-level SVGs; keep LICENSE, build.sh, SOURCE.md, and
# the v1/ subdirectory (backported icons that upstream dropped).
log "clearing existing top-level SVGs"
find "$VENDOR_DIR" -maxdepth 1 -name '*.svg' -delete

log "copying $(ls "$WORK/package/svg/" | wc -l | tr -d ' ') SVGs"
cp "$WORK/package/svg/"*.svg "$VENDOR_DIR/"
cp "$WORK/package/LICENSE" "$VENDOR_DIR/LICENSE"

# Provenance file.
SVG_COUNT=$(find "$VENDOR_DIR" -maxdepth 1 -name '*.svg' | wc -l | tr -d ' ')
SHASUM=$(curl -fsSL "$REGISTRY/pixelarticons/$PIXELARTICONS_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')

cat > "$VENDOR_DIR/SOURCE.md" <<EOF
# Vendored pixelarticons — provenance

Vendored by \`img/icons/pixelarticons/build.sh\` on $(date -u +"%Y-%m-%dT%H:%M:%SZ").

**Do not hand-edit the top-level \`*.svg\` files — re-run \`build.sh\` instead.**
The script is the source of truth. Hand-edits are silently clobbered on
the next re-vendor.

- Upstream: https://github.com/halfmage/pixelarticons
- npm:      https://www.npmjs.com/package/pixelarticons
- Version:  $PIXELARTICONS_VERSION
- Tarball:  pixelarticons-$PIXELARTICONS_VERSION.tgz (shasum $SHASUM)
- License:  MIT (see LICENSE)
- Count:    $SVG_COUNT SVGs at the top level

Layout:
- \`*.svg\`  — the upstream icon set from \`package/svg/\` in the npm tarball.
- \`v1/\`    — four icons backported from v1.8.2 (pause, prev, next,
  volume-x) that upstream dropped in v2. Not managed by this script; edit
  by hand if v1 is ever re-vendored.

Reproduce:
\`\`\`
img/icons/pixelarticons/build.sh                              # default version
PIXELARTICONS_VERSION=$PIXELARTICONS_VERSION img/icons/pixelarticons/build.sh
\`\`\`

After re-vendoring, re-run \`scripts/build-icon-manifest.py\` so the Glyphs
app picks up additions/removals.
EOF

log "vendored $SVG_COUNT SVGs at version $PIXELARTICONS_VERSION"
log "done — re-run scripts/build-icon-manifest.py to refresh the manifest"
