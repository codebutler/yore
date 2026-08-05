#!/usr/bin/env bash
# Vendor the HackerNoon Pixel Icon Library from npm. Downloads the published
# tarball, normalizes each SVG (see normalize.py) into brands/, purcats/,
# regular/, solid/, and writes SOURCE.md.
#
# Usage:
#   ./build.sh                          # default version
#   HACKERNOON_ICONS_VERSION=1.1.0 ./build.sh
#
# Re-run after bumping HACKERNOON_ICONS_VERSION, then re-run
# scripts/build-icon-manifest.py so the Glyphs app picks up the new set.

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

HACKERNOON_ICONS_VERSION="${HACKERNOON_ICONS_VERSION:-1.1.0}"
REGISTRY="${HACKERNOON_ICONS_REGISTRY:-https://registry.npmjs.org}"
PKG="@hackernoon/pixel-icon-library"

log() { printf '\033[1;36m[vendor-hackernoon]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[vendor-hackernoon]\033[0m %s\n' "$*" >&2; exit 1; }

command -v curl    >/dev/null || die "curl missing"
command -v tar     >/dev/null || die "tar missing"
command -v python3 >/dev/null || die "python3 missing"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/vendor-hackernoon.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

URL="$REGISTRY/$PKG/-/pixel-icon-library-$HACKERNOON_ICONS_VERSION.tgz"
log "fetching $PKG@$HACKERNOON_ICONS_VERSION"
curl -fsSL "$URL" -o "$WORK/pkg.tgz" || die "failed to download $URL"
tar -xzf "$WORK/pkg.tgz" -C "$WORK"
[[ -d "$WORK/package/icons/SVG" ]] || die "tarball missing package/icons/SVG/"

# Wipe the existing icon groups; keep LICENSE, build.sh, normalize.py, SOURCE.md.
log "clearing existing SVGs"
for group in brands purcats regular solid; do
  rm -rf "${VENDOR_DIR:?}/$group"
done

log "normalizing upstream SVGs"
python3 "$VENDOR_DIR/normalize.py" "$WORK/package/icons/SVG" "$VENDOR_DIR"
# Upstream ships LICENSE with CRLF endings; store it LF like the rest of the tree.
tr -d '\r' < "$WORK/package/LICENSE" > "$VENDOR_DIR/LICENSE"

SVG_COUNT=$(find "$VENDOR_DIR" -name '*.svg' | wc -l | tr -d ' ')
SHASUM=$(curl -fsSL "$REGISTRY/$PKG/$HACKERNOON_ICONS_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')

cat > "$VENDOR_DIR/SOURCE.md" <<EOF
# Vendored HackerNoon Pixel Icon Library — provenance

Vendored by \`img/icons/hackernoon/build.sh\` on $(date -u +"%Y-%m-%dT%H:%M:%SZ").

**Do not hand-edit the \`*.svg\` files — re-run \`build.sh\` instead.** The
script is the source of truth; hand-edits are silently clobbered on the next
re-vendor.

- Upstream: https://github.com/hackernoon/pixel-icon-library
- npm:      https://www.npmjs.com/package/$PKG
- Version:  $HACKERNOON_ICONS_VERSION
- Tarball:  pixel-icon-library-$HACKERNOON_ICONS_VERSION.tgz (shasum $SHASUM)
- License:  MIT (see LICENSE)
- Count:    $SVG_COUNT SVGs across brands/, purcats/, regular/, solid/

Each SVG is normalized on the way in (\`normalize.py\`): upstream mixes
Illustrator and Figma exports, and the Figma ones bake \`fill="black"\` into
every shape, which defeats the CSS-mask recoloring in \`js/base-sheet.ts\`.
Normalizing strips those fills and the background rects, and gives every file
one root shape: \`<svg id="<stem>" xmlns=… viewBox=…>\`.

Reproduce:
\`\`\`
img/icons/hackernoon/build.sh                                          # default version
HACKERNOON_ICONS_VERSION=$HACKERNOON_ICONS_VERSION img/icons/hackernoon/build.sh
\`\`\`

After re-vendoring, re-run \`scripts/build-icon-manifest.py\` so the Glyphs
app picks up additions/removals.
EOF

log "vendored $SVG_COUNT SVGs at version $HACKERNOON_ICONS_VERSION"
log "done — re-run scripts/build-icon-manifest.py to refresh the manifest"
